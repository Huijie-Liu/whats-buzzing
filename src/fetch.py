"""URL fetching, preview extraction, and image helpers."""

import html as _html
import re
import time
import urllib.error
import urllib.parse
import urllib.request

from src.cache import TTLLRU
from src.config import REQUEST_HEADERS, USER_AGENT, _CURL_CFFI_AVAILABLE
from src.security import is_safe_url, _SAFE_OPENER

# ── Caches ─────────────────────────────────────────────────────────────

PREVIEW_CACHE_TTL = 600
IMAGE_CACHE_TTL = 3600
PREVIEW_MAX_BYTES = 1_000_000
PREVIEW_CACHE = TTLLRU(PREVIEW_CACHE_TTL, 500)
IMAGE_CACHE = TTLLRU(IMAGE_CACHE_TTL, 500)

# WaPo image proxy: only its own CDN hosts, capped size, cached in memory.
IMAGE_PROXY_TTL = 3600
IMAGE_PROXY_CACHE = TTLLRU(IMAGE_PROXY_TTL, 128)
IMAGE_PROXY_MAX_BYTES = 3_000_000
WAPO_IMAGE_HOSTS = (
    "washingtonpost.com",
    "washpost.com",
    "arc-anglerfish-washpost-prod-washpost.s3.amazonaws.com",
)

# ── Regexes for snippet / OG extraction ────────────────────────────────

META_DESC_RE = re.compile(
    r'<meta[^>]+(?:name|property)=["\'](?:description|og:description)["\'][^>]+content=["\']([^"\']+)["\']'
    r'|<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:name|property)=["\'](?:description|og:description)["\']',
    re.IGNORECASE,
)
OG_IMAGE_RE = re.compile(
    r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']'
    r'|<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image["\']',
    re.IGNORECASE,
)
P_TAG_RE = re.compile(r"<p[^>]*>(.+?)</p>", re.DOTALL | re.IGNORECASE)
TITLE_RE = re.compile(r"<title[^>]*>(.+?)</title>", re.DOTALL | re.IGNORECASE)
# Strip-tags regex (duplicated from parsers to avoid circular import)
_TAG_RE = re.compile(r"<[^>]+>")


# ── Text helpers ───────────────────────────────────────────────────────

def _text(value):
    if isinstance(value, str):
        return " ".join(value.split())
    return ""


def _clean_html(value):
    return _text(_html.unescape(_TAG_RE.sub(" ", value or "")))


# ── Snippet / OG extraction ────────────────────────────────────────────

def extract_snippet(html_text):
    m = META_DESC_RE.search(html_text)
    if m:
        desc = m.group(1) or m.group(2)
        if desc:
            return _clean_html(desc)[:500]

    parts = []
    for p_html in P_TAG_RE.findall(html_text):
        cleaned = _clean_html(p_html)
        if len(cleaned) > 30:
            parts.append(cleaned)
        if len(" ".join(parts)) > 500:
            break
    if parts:
        return " ".join(parts)[:500]

    m = TITLE_RE.search(html_text)
    if m:
        title = _clean_html(m.group(1))
        if len(title) > 10:
            return title[:500]

    return ""


def extract_og_image(html_text):
    m = OG_IMAGE_RE.search(html_text)
    if m:
        url = m.group(1) or m.group(2)
        if url:
            url = _html.unescape(url).strip()
            if url.startswith("http"):
                return url
    return ""


def upscale_image_url(url):
    """Rewrite known low-res image URLs to request larger / higher-quality versions."""
    if "ichef.bbci.co.uk" in url or "ichef.bbc.co.uk" in url:
        url = re.sub(r"/news/\d+/", "/news/976/", url)
        url = re.sub(r"/standard/\d+/", "/standard/976/", url)
        return url
    if "googleusercontent.com" in url:
        url = re.sub(r"w\d+", "w800", url)
        return url
    return url


# ── HTTP fetching ──────────────────────────────────────────────────────

def _curl_fetch(url, headers, timeout=18, *, max_bytes=None):
    """Fetch with curl_cffi, stopping body transfer at the requested byte limit."""
    import curl_cffi
    from curl_cffi import CurlECode, CurlFollow
    from curl_cffi.curl import CURL_WRITEFUNC_ERROR

    body = bytearray()

    def collect(chunk):
        remaining = max_bytes - len(body)
        body.extend(chunk[:remaining])
        return CURL_WRITEFUNC_ERROR if len(body) == max_bytes else len(chunk)

    try:
        resp = curl_cffi.requests.get(
            url,
            headers=headers,
            timeout=timeout,
            impersonate="chrome131",
            allow_redirects=CurlFollow.SAFE,
            content_callback=collect if max_bytes is not None else None,
        )
        resp.raise_for_status()
        return resp.content if max_bytes is None else bytes(body)
    except curl_cffi.requests.exceptions.Timeout as e:
        raise TimeoutError(str(e)) from e
    except curl_cffi.requests.exceptions.HTTPError as e:
        raise urllib.error.URLError(f"HTTP error: {e}") from e
    except curl_cffi.requests.exceptions.RequestException as e:
        if (max_bytes is not None and len(body) == max_bytes
                and e.code == CurlECode.WRITE_ERROR and e.response is not None
                and 200 <= e.response.status_code < 300):
            return bytes(body)
        raise urllib.error.URLError(str(e)) from e


def fetch_url(url, accept, extra_headers=None):
    headers = dict(REQUEST_HEADERS)
    if extra_headers:
        headers.update(extra_headers)
    headers["Accept"] = accept
    if _CURL_CFFI_AVAILABLE:
        if not is_safe_url(url):
            raise urllib.error.URLError(f"unsafe url: {url}")
        return _curl_fetch(url, headers)
    req = urllib.request.Request(url, headers=headers)
    with _SAFE_OPENER.open(req, timeout=18) as response:
        return response.read()


def read_limited(response, limit=PREVIEW_MAX_BYTES):
    """Read at most *limit* bytes from a remote response."""
    return response.read(limit)


def fetch_preview_url(url):
    parsed = urllib.parse.urlparse(url)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml;q=0.9,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
        "Referer": origin + "/",
        "DNT": "1",
        "Upgrade-Insecure-Requests": "1",
    }
    if _CURL_CFFI_AVAILABLE:
        try:
            raw = _curl_fetch(url, headers, timeout=12, max_bytes=PREVIEW_MAX_BYTES)
            return raw.decode("utf-8", errors="replace")
        except (urllib.error.URLError, TimeoutError):
            pass
    request = urllib.request.Request(url, headers=headers)
    request.add_header("DNT", "1")
    with _SAFE_OPENER.open(request, timeout=12) as response:
        raw = read_limited(response)
        charset = response.headers.get_content_charset() or "utf-8"
        return raw.decode(charset, errors="replace")


def fetch_preview_image(url):
    """Fetch og:image from the given URL.  Returns "" on failure.  Cached."""
    parsed = urllib.parse.urlparse(url)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml;q=0.9,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
        "Referer": origin + "/",
    }
    if _CURL_CFFI_AVAILABLE:
        try:
            raw = _curl_fetch(url, headers, timeout=12, max_bytes=PREVIEW_MAX_BYTES)
            html_text = raw.decode("utf-8", errors="replace")
            image = extract_og_image(html_text)
            return upscale_image_url(image)
        except (urllib.error.URLError, TimeoutError):
            pass
    request = urllib.request.Request(url, headers=headers)
    request.add_header("DNT", "1")
    with _SAFE_OPENER.open(request, timeout=10) as response:
        raw = read_limited(response)
        charset = response.headers.get_content_charset() or "utf-8"
        image = extract_og_image(raw.decode(charset, errors="replace"))
        return upscale_image_url(image)


# ── Preview payload helpers (used by Flask routes) ─────────────────────

def preview_payload(url):
    if not url or not url.startswith(("http://", "https://")):
        return {"error": "invalid url"}, 400
    if not is_safe_url(url):
        return {"error": "url not allowed"}, 403

    now = time.time()
    cached = PREVIEW_CACHE.get(url, now)
    if cached is not None:
        return {"snippet": cached}, 200

    try:
        raw = fetch_preview_url(url)
        snippet = extract_snippet(raw)
    except Exception as exc:
        return {"snippet": f"[预览不可用] {exc}"}, 200

    PREVIEW_CACHE.set(url, snippet, now)
    return {"snippet": snippet}, 200


def preview_image_payload(url):
    if not url or not url.startswith(("http://", "https://")):
        return {"error": "invalid url"}, 400
    if not is_safe_url(url):
        return {"error": "url not allowed"}, 403

    now = time.time()
    cached = IMAGE_CACHE.get(url, now)
    if cached is not None:
        return {"image": cached}, 200

    try:
        image = fetch_preview_image(url)
    except Exception:
        image = ""
    IMAGE_CACHE.set(url, image, now)
    return {"image": image}, 200


def is_wapo_image_url(url):
    try:
        host = (urllib.parse.urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    return any(host == h or host.endswith("." + h) for h in WAPO_IMAGE_HOSTS)


def _sniff_image_type(raw):
    if raw[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    if raw[4:12] in (b"ftypavif", b"ftypavis"):
        return "image/avif"
    if raw[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return ""


def proxy_wapo_image(url):
    """Fetch a WaPo image server-side. Returns ``(bytes, content_type)``."""
    if not url or not is_wapo_image_url(url):
        raise ValueError("unsupported image host")
    if not is_safe_url(url):
        raise ValueError("unsafe url")

    now = time.time()
    cached = IMAGE_PROXY_CACHE.get(url, now)
    if cached is not None:
        return cached

    raw = fetch_url(
        url,
        "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        {"Referer": "https://www.washingtonpost.com/"},
    )
    if len(raw) > IMAGE_PROXY_MAX_BYTES:
        raise ValueError("image too large")
    content_type = _sniff_image_type(raw)
    if not content_type:
        raise ValueError("not an image")
    IMAGE_PROXY_CACHE.set(url, (raw, content_type), now)
    return raw, content_type
