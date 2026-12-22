"""Feed parser registry, shared utilities, and source fetching.

Adding a new source kind:
1. Write the parser/fetcher function in ``feed_parsers.py`` or ``custom.py``.
2. Add a ``kind`` → callable entry to ``PARSER_REGISTRY`` below.
3. Add the source config to ``SOURCES`` in ``src/config.py``.
"""

import html as _html
import json
import logging
import re
import threading
import time
import urllib.error
import urllib.parse
import xml.etree.ElementTree as ET
from concurrent.futures import Future, ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

from src.config import SOURCES, NS, CACHE_SECONDS
from src.fetch import fetch_url, upscale_image_url

# ── Shared regex & module-level state ──────────────────────────────────

TAG_RE = re.compile(r"<[^>]+>")
URL_IN_TEXT_RE = re.compile(r"https?://\S+")

# Fallback section labels for sources whose feeds carry no <category>.
URL_SECTIONS = {
    "world": "国际",
    "international": "国际",
    "us-news": "美国",
    "united-states": "美国",
    "national": "美国",
    "uk-news": "英国",
    "uk": "英国",
    "europe": "欧洲",
    "asia": "亚洲",
    "china": "中国",
    "middle-east-and-africa": "中东非洲",
    "business": "商业",
    "businessweek": "商业周刊",
    "finance-and-economics": "财经",
    "markets": "市场",
    "economics": "经济",
    "technology": "科技",
    "science-and-technology": "科技",
    "science": "科学",
    "health": "健康",
    "politics": "政治",
    "culture": "文化",
    "ideas": "观念",
    "books": "书评",
    "humor": "幽默",
    "podcasts": "播客",
    "leaders": "社论",
    "briefing": "简报",
    "graphic-detail": "图表",
    "family": "家庭",
    "education": "教育",
    "news": "新闻",
}

_cache = {}
_cache_lock = threading.Lock()
_inflight = {}
_STALE_RETRY_SECONDS = 30
_MAX_STALE_SECONDS = 24 * 3600
_logger = logging.getLogger(__name__)


# ── Text / XML helpers ─────────────────────────────────────────────────

def iso_now():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def text(value):
    if isinstance(value, str):
        return " ".join(value.split())
    return ""


def clean_html(value):
    return text(_html.unescape(TAG_RE.sub(" ", value or "")))


def clean_author(value):
    """Normalise bylines: strip tags/URLs, a leading "By", and extra spaces."""
    value = clean_html(value or "")
    value = URL_IN_TEXT_RE.sub(" ", value)
    value = re.sub(r"^(?:by|By|BY)\s+", "", value)
    return " ".join(value.split())


def clean_categories(values, limit=3):
    output = []
    for value in values or []:
        label = clean_html(value or "")
        if label and label not in output:
            output.append(label)
        if len(output) >= limit:
            break
    return output


def section_from_url(url):
    """Infer a section from a known article URL path segment."""
    try:
        parts = [part for part in urllib.parse.urlparse(url or "").path.split("/") if part]
    except ValueError:
        return ""
    for part in parts[:3]:
        label = URL_SECTIONS.get(part.lower())
        if label:
            return label
    return ""


def child_text(node, path, namespaces=None):
    if node is None:
        return ""
    child = node.find(path, namespaces or {})
    if child is None:
        return ""
    return clean_html("".join(child.itertext()))


def normalize_date(value):
    value = text(value)
    if not value:
        return ""
    try:
        if value.endswith("Z"):
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        else:
            parsed = datetime.fromisoformat(value)
    except ValueError:
        try:
            parsed = parsedate_to_datetime(value)
        except (TypeError, ValueError):
            return value
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


# ── Item construction ──────────────────────────────────────────────────

def make_item(
    source_key,
    meta,
    *,
    title,
    url,
    summary="",
    image="",
    published_at="",
    item_id="",
    score=None,
    comments=None,
    discussion_url="",
    rank=None,
    author="",
    categories=None,
    section="",
    publisher_url="",
    answers=None,
):
    stable_id = item_id or url or title
    cleaned_categories = clean_categories(categories)
    section_text = text(section)
    if not section_text and not cleaned_categories:
        # Only infer from the URL when the link belongs to the source's own
        # site (HN, for example, points at arbitrary external articles).
        home_host = urllib.parse.urlparse(meta.get("home", "")).netloc.lower()
        item_host = urllib.parse.urlparse(url or "").netloc.lower()
        home_host = home_host.removeprefix("www.")
        item_host = item_host.removeprefix("www.")
        if home_host and (item_host == home_host or item_host.endswith("." + home_host)):
            section_text = section_from_url(url)
    return {
        "id": f"{source_key}:{stable_id}",
        "source": source_key,
        "sourceLabel": meta["label"],
        "sourceShort": meta["short"],
        "accent": meta["accent"],
        "title": text(title),
        "summary": clean_html(summary),
        "url": text(url),
        "discussionUrl": text(discussion_url),
        "image": text(upscale_image_url(image)),
        "publishedAt": normalize_date(published_at),
        "score": score,
        "comments": comments,
        "rank": rank,
        "author": clean_author(author),
        "categories": cleaned_categories,
        "section": section_text,
        "publisherUrl": text(publisher_url),
        "answers": answers,
    }


def dedupe_items(items):
    seen = set()
    output = []
    for item in items:
        key = item.get("url") or item.get("id")
        if not key or key in seen:
            continue
        seen.add(key)
        output.append(item)
    return output


def source_payload(source_key, items, latest_build_time=""):
    meta = SOURCES[source_key]
    items = dedupe_items(items)
    limit = meta.get("story_limit", 20)
    if limit and len(items) > limit:
        items = items[:limit]
    return {
        "key": source_key,
        "label": meta["label"],
        "short": meta["short"],
        "accent": meta["accent"],
        "home": meta["home"],
        "latestBuildTime": normalize_date(latest_build_time),
        "items": items,
    }


# ── Feed collection (shared by RSS / Atom / Google / Discourse / Sitemap) ──

def fetch_feed_collection(source_key, parser):
    meta = SOURCES[source_key]
    feeds = meta["feeds"]
    extra_headers = meta.get("headers")
    latest_values = []
    errors = []
    feed_results = []

    with ThreadPoolExecutor(max_workers=min(8, len(feeds))) as pool:
        jobs = {
            pool.submit(
                fetch_url, url,
                "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9",
                extra_headers,
            ): (idx, url)
            for idx, url in enumerate(feeds)
        }
        for job in as_completed(jobs):
            idx, url = jobs[job]
            try:
                parsed_items, latest = parser(source_key, meta, job.result())
                section = (meta.get("feed_sections") or {}).get(url, "")
                if section:
                    for parsed_item in parsed_items:
                        parsed_item["section"] = section
                feed_results.append((idx, parsed_items))
                if latest:
                    latest_values.append(latest)
            except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ET.ParseError) as exc:
                errors.append(f"{url}: {exc}")

    if not feed_results and errors:
        raise RuntimeError("; ".join(errors))
    feed_results.sort(key=lambda x: x[0])
    # Interleave feeds (first item of every feed, then second, ...) so a
    # multi-feed source shows its sections instead of only the first feed.
    items = []
    longest = max((len(feed_items) for _, feed_items in feed_results), default=0)
    for position in range(longest):
        for _, feed_items in feed_results:
            if position < len(feed_items):
                feed_item = feed_items[position]
                feed_item["rank"] = len(items) + 1
                items.append(feed_item)
    if meta.get("bing_image_fallback"):
        from src.parsers.feed_parsers import enrich_bing_images
        items = enrich_bing_images(items)
    latest = max((normalize_date(value) for value in latest_values), default="")
    return source_payload(source_key, items, latest)


# ── Parser registry & dispatcher ───────────────────────────────────────

def _feed_collection(parser):
    """Wrap a parse_* function so PARSER_REGISTRY entries are uniform."""
    return lambda source_key: fetch_feed_collection(source_key, parser)


# Import parser functions lazily to avoid circular imports.
# The registry maps ``kind`` → ``callable(source_key) -> payload``.

def _build_registry():
    from src.parsers.feed_parsers import (
        parse_rss, parse_atom, parse_google_rss, parse_bing_news,
        parse_discourse, parse_reuters_sitemap,
    )
    from src.parsers.custom import fetch_hn, fetch_zhihu, fetch_cls, fetch_cls_hot, fetch_hupu_sub

    return {
        "rss": _feed_collection(parse_rss),
        "atom": _feed_collection(parse_atom),
        "google_rss": _feed_collection(parse_google_rss),
        "bing_news": _feed_collection(parse_bing_news),
        "discourse": _feed_collection(parse_discourse),
        "reuters_sitemap": _feed_collection(parse_reuters_sitemap),
        "zhihu": fetch_zhihu,
        "cls": fetch_cls,
        "cls_hot": fetch_cls_hot,
        "hn": fetch_hn,
        "hupu_sub": fetch_hupu_sub,
    }


PARSER_REGISTRY = None  # populated on first use


def _get_registry():
    global PARSER_REGISTRY
    if PARSER_REGISTRY is None:
        PARSER_REGISTRY = _build_registry()
    return PARSER_REGISTRY


def fetch_source(source_key):
    with _cache_lock:
        now = time.monotonic()
        cached = _cache.get(source_key)
        if cached and now < cached["retry_at"]:
            return cached["payload"]
        refresh = _inflight.get(source_key)
        owner = refresh is None
        if owner:
            refresh = _inflight[source_key] = Future()

    if not owner:
        return refresh.result()

    try:
        kind = SOURCES[source_key]["kind"]
        handler = _get_registry().get(kind)
        if handler is None:
            raise RuntimeError(f"Unknown source kind: {kind}")
        try:
            payload = {**handler(source_key), "fetchedAt": iso_now(), "stale": False}
            fetched_at = time.monotonic()
            retry_at = fetched_at + CACHE_SECONDS
        except (OSError, ET.ParseError, json.JSONDecodeError, RuntimeError) as exc:
            if not cached or time.monotonic() - cached["time"] >= _MAX_STALE_SECONDS:
                raise
            _logger.warning("Using cached feed for %s after %s", source_key, type(exc).__name__)
            payload = {**cached["payload"], "stale": True}
            fetched_at = cached["time"]
            retry_at = min(time.monotonic() + _STALE_RETRY_SECONDS, fetched_at + _MAX_STALE_SECONDS)

        with _cache_lock:
            _cache[source_key] = {"time": fetched_at, "retry_at": retry_at, "payload": payload}
        refresh.set_result(payload)
        return payload
    except BaseException as exc:
        refresh.set_exception(exc)
        raise
    finally:
        with _cache_lock:
            del _inflight[source_key]
