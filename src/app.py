"""Flask application factory, routes, and feed streaming."""

import json
import os
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from flask import (
    Flask, Response, abort, redirect, request,
    send_from_directory, stream_with_context,
)

from src.cache import RateLimiter
from src.config import PUBLIC_DIR, HOST, PORT, SOURCES
from src.parsers import iso_now, fetch_source
from src.security import client_ip_from_headers, debug_enabled
from src.fetch import preview_payload, preview_image_payload, proxy_wapo_image
from src.ai import (
    CLAUDE_DEEPSEEK, DEEPSEEK_KEY, DEEPSEEK_BASE_URL, AI_MODEL, SUMMARY_MODEL, _deepseek_client,
    ai_translation_available,
    SUMMARY_MAX_ITEMS, TRANSLATE_MAX_ITEMS, allow_ai_request, AIServiceError,
    translate_events, summary_events,
)

PREVIEW_LIMITER = RateLimiter(max_calls=30, period=60)
FEED_TIMEOUT_SECONDS = 50


# ── HTTP helpers ───────────────────────────────────────────────────────

def api_headers(*, stream=False):
    headers = {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-cache, no-transform" if stream else "no-store",
    }
    if stream:
        headers["X-Accel-Buffering"] = "no"
    return headers


def cors_preflight_response():
    return Response(
        status=204,
        headers={
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
        },
    )


def json_response(data, status=200):
    return Response(
        json.dumps(data, ensure_ascii=False),
        status=status,
        content_type="application/json; charset=utf-8",
        headers=api_headers(),
    )


def parse_flask_query():
    return {key: request.args.getlist(key) for key in request.args.keys()}


def request_ip():
    peer = request.remote_addr or ""
    if os.environ.get("VERCEL") == "1":
        return client_ip_from_headers({
            "x-vercel-forwarded-for": request.headers.get("x-vercel-forwarded-for", ""),
        }, peer)
    return peer


def read_ai_items(max_bytes, max_items):
    request.max_content_length = max_bytes
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return None, None
    items = payload.get("items")
    if not isinstance(items, list) or len(items) > max_items:
        return payload, None
    return payload, items


def rate_limited():
    response = json_response({"error": "请求过于频繁，请稍后再试"}, status=429)
    response.headers["Retry-After"] = "60"
    return response


def ai_limit_response(endpoint):
    try:
        if allow_ai_request(endpoint, request_ip()):
            return None
    except AIServiceError as exc:
        return json_response({"error": str(exc)}, status=503)
    return rate_limited()


# ── Feed streaming ─────────────────────────────────────────────────────

FEED_WORKERS = 10


def stream_feed(query):
    requested = query.get("source", ["all"])[0]
    keys = list(SOURCES.keys()) if requested == "all" else [requested]
    keys = [key for key in keys if key in SOURCES]

    # Fetch the active category first so its columns paint before the rest of
    # the stream finishes.  (The full list still streams for the AI brief.)
    group = query.get("group", [""])[0]
    if group:
        keys.sort(key=lambda key: 0 if SOURCES[key].get("category") == group else 1)

    if not keys:
        yield json.dumps({"type": "done", "updatedAt": iso_now(), "errors": []}, ensure_ascii=False)
        return

    errors = []
    pending = set(keys)
    pool = ThreadPoolExecutor(max_workers=min(FEED_WORKERS, len(keys)))
    try:
        jobs = {pool.submit(fetch_source, key): key for key in keys}
        for job in as_completed(jobs, timeout=FEED_TIMEOUT_SECONDS):
            key = jobs[job]
            pending.remove(key)
            try:
                payload = job.result()
            except Exception as exc:
                errors.append({"source": key, "message": str(exc)})
                continue
            yield json.dumps({
                "type": "source",
                "key": payload["key"],
                "label": payload["label"],
                "short": payload["short"],
                "accent": payload["accent"],
                "count": len(payload["items"]),
                "items": payload["items"],
                "fetchedAt": payload.get("fetchedAt"),
                "stale": payload.get("stale", False),
            }, ensure_ascii=False)
    except TimeoutError:
        errors.extend({"source": key, "message": "来源更新超时"} for key in keys if key in pending)
    finally:
        pool.shutdown(wait=False, cancel_futures=True)

    yield json.dumps({
        "type": "done",
        "updatedAt": iso_now(),
        "errors": errors,
    }, ensure_ascii=False)


# ── Flask app factory ──────────────────────────────────────────────────

def create_flask_app():
    flask_app = Flask(__name__, static_folder=None)

    @flask_app.errorhandler(413)
    def request_too_large(_error):
        return json_response({"error": "请求内容过大"}, status=413)

    @flask_app.before_request
    def handle_api_preflight():
        if request.method == "OPTIONS" and request.path.startswith("/api/"):
            return cors_preflight_response()
        return None

    @flask_app.get("/api/debug")
    def flask_debug():
        if not debug_enabled():
            abort(404)
        return json_response({
            "has_deepseek_key": bool(DEEPSEEK_KEY),
            "has_claude_token": bool(CLAUDE_DEEPSEEK.get("token")),
            "claude_base_url": CLAUDE_DEEPSEEK.get("base_url", ""),
            "deepseek_base_url": DEEPSEEK_BASE_URL,
            "model": AI_MODEL,
            "summary_model": SUMMARY_MODEL,
            "has_openai": True,
            "_deepseek_client": bool(_deepseek_client),
            "ai_translation_available": ai_translation_available(),
        })

    @flask_app.after_request
    def add_cors_headers(response):
        response.headers.setdefault("Access-Control-Allow-Origin", "*")
        return response

    @flask_app.route("/api/<path:_path>", methods=["OPTIONS"])
    def api_options(_path):
        return cors_preflight_response()

    @flask_app.route("/api/feed", methods=["GET", "HEAD"])
    def flask_feed():
        headers = api_headers(stream=True)
        if request.method == "HEAD":
            return Response(
                status=200,
                content_type="application/x-ndjson; charset=utf-8",
                headers=headers,
            )

        def generate():
            yield from (line + "\n" for line in stream_feed(parse_flask_query()))

        return Response(
            stream_with_context(generate()),
            content_type="application/x-ndjson; charset=utf-8",
            headers=headers,
        )

    @flask_app.get("/api/preview")
    def flask_preview():
        if not PREVIEW_LIMITER.allow(request_ip()):
            return rate_limited()
        payload, status = preview_payload(request.args.get("url", ""))
        return json_response(payload, status=status)

    @flask_app.get("/api/preview-image")
    def flask_preview_image():
        if not PREVIEW_LIMITER.allow(request_ip()):
            return rate_limited()
        payload, status = preview_image_payload(request.args.get("url", ""))
        return json_response(payload, status=status)

    @flask_app.get("/api/image")
    def flask_image():
        try:
            data, content_type = proxy_wapo_image(request.args.get("url", ""))
        except ValueError as exc:
            return json_response({"error": str(exc)}, status=400)
        except Exception:
            # Last resort: let a public image proxy fetch it from a different IP.
            target = "https://images.weserv.nl/?url=" + urllib.parse.quote(
                request.args.get("url", ""), safe=""
            )
            return redirect(target, code=302)
        return Response(
            data,
            content_type=content_type,
            headers={
                "Cache-Control": "public, max-age=86400, s-maxage=86400",
                "Access-Control-Allow-Origin": "*",
            },
        )

    @flask_app.post("/api/summary")
    def flask_summary():
        payload, items = read_ai_items(2_000_000, SUMMARY_MAX_ITEMS)
        if items is None:
            return json_response({"error": "新闻列表无效或条目过多"}, status=400)
        if (limited := ai_limit_response("summary")) is not None:
            return limited

        refresh = payload.get("refresh") is True

        def generate():
            for event in summary_events(items, refresh=refresh):
                yield json.dumps(event, ensure_ascii=False) + "\n"

        return Response(
            stream_with_context(generate()),
            content_type="application/x-ndjson; charset=utf-8",
            headers=api_headers(stream=True),
        )

    @flask_app.post("/api/translate")
    def flask_translate():
        payload, items = read_ai_items(500_000, TRANSLATE_MAX_ITEMS)
        if items is None:
            return json_response({"error": "新闻列表无效或条目过多"}, status=400)
        source_key = payload.get("source", "")
        if not isinstance(source_key, str) or source_key not in SOURCES:
            return json_response({"error": "unknown source"}, status=400)
        if (limited := ai_limit_response("translate")) is not None:
            return limited

        clean_items = [item for item in items if isinstance(item, dict)]

        def generate():
            yield from (
                line + "\n"
                for line in translate_events(clean_items, source_key)
            )

        return Response(
            stream_with_context(generate()),
            content_type="application/x-ndjson; charset=utf-8",
            headers=api_headers(stream=True),
        )

    @flask_app.get("/")
    def flask_index():
        return serve_public_file("index.html")

    @flask_app.get("/<path:filename>")
    def flask_static(filename):
        return serve_public_file(filename)

    return flask_app


# ── Static file serving ────────────────────────────────────────────────

def serve_public_file(filename):
    safe_path = urllib.parse.unquote(filename).lstrip("/") or "index.html"
    target = (PUBLIC_DIR / safe_path).resolve()
    if PUBLIC_DIR not in target.parents and target != PUBLIC_DIR:
        abort(404)
    if target.is_dir():
        safe_path = str(Path(safe_path) / "index.html")
        target = (PUBLIC_DIR / safe_path).resolve()
    if not target.exists():
        abort(404)

    response = send_from_directory(PUBLIC_DIR, safe_path)
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    return response
