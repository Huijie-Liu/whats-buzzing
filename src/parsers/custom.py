"""Custom (non-feed) source fetchers: HN, Zhihu, CLS, Hupu."""

import json
import re
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone

from src.config import (
    SOURCES, USER_AGENT,
    _CURL_CFFI_AVAILABLE,
)
from src.fetch import fetch_url, _curl_fetch
from src.parsers import (
    iso_now, text, clean_html, make_item, source_payload,
)
from src.security import _SAFE_OPENER


# =========================================================================
# HN
# =========================================================================

def fetch_hn(source_key):
    meta = SOURCES[source_key]
    target = meta.get("story_limit", 20)
    ids = json.loads(
        fetch_url(
            "https://hacker-news.firebaseio.com/v0/topstories.json",
            "application/json",
        ).decode("utf-8")
    )

    id_rank = {str(item_id): idx + 1 for idx, item_id in enumerate(ids)}

    def fetch_item(item_id):
        raw = fetch_url(
            f"https://hacker-news.firebaseio.com/v0/item/{item_id}.json",
            "application/json",
        )
        item = json.loads(raw.decode("utf-8"))
        if item.get("type") != "story" or item.get("dead") or item.get("deleted"):
            return None
        discussion_url = f"https://news.ycombinator.com/item?id={item_id}"
        return make_item(
            source_key,
            meta,
            title=item.get("title", ""),
            url=item.get("url") or discussion_url,
            published_at=datetime.fromtimestamp(item.get("time", 0), timezone.utc).isoformat(),
            item_id=str(item_id),
            score=item.get("score"),
            comments=item.get("descendants"),
            discussion_url=discussion_url,
            rank=id_rank.get(str(item_id)),
            author=item.get("by", ""),
        )

    items = []
    batch_size = max(25, target + 25)
    for start in range(0, len(ids), batch_size):
        if len(items) >= target:
            break
        batch = ids[start:start + batch_size]
        with ThreadPoolExecutor(max_workers=16) as pool:
            jobs = [pool.submit(fetch_item, item_id) for item_id in batch]
            for job in as_completed(jobs):
                item = job.result()
                if item:
                    items.append(item)
        if len(items) >= target:
            break
    items.sort(key=lambda item: id_rank.get(item["id"].split(":")[-1], 999999))
    return source_payload(source_key, items, iso_now())


# =========================================================================
# Zhihu
# =========================================================================

def zhihu_item_url(api_url):
    m = re.search(r'/questions/(\d+)', api_url or "")
    if m:
        return f"https://www.zhihu.com/question/{m.group(1)}"
    return api_url or ""


def zhihu_score(detail_text):
    """Parse a Zhihu ``detail_text`` like "5234 万热度" or "12345 热度"
    into an int heat value, preserving the 万 multiplier so the UI can
    format consistently. Returns None when no number is found."""
    if not detail_text:
        return None
    text_val = str(detail_text)
    m = re.search(r"([\d,]+)\s*(万)?", text_val)
    if not m:
        return None
    num = int(m.group(1).replace(",", "")) if m.group(1) else 0
    if m.group(2):
        num *= 10000
    return num or None


def fetch_zhihu(source_key):
    meta = SOURCES[source_key]
    raw = fetch_url("https://api.zhihu.com/topstory/hot-list?limit=50", "application/json")
    data = json.loads(raw.decode("utf-8"))
    items = []

    for entry in (data.get("data") or []):
        target = entry.get("target") or {}
        title = text(target.get("title") or target.get("title_area", {}).get("text", ""))
        api_url = text(target.get("url", ""))
        url = zhihu_item_url(api_url)
        if not title or not url:
            continue

        thumb = ""
        children = entry.get("children") or []
        if children:
            thumb = text(children[0].get("thumbnail", ""))

        author = text((target.get("author") or {}).get("name", ""))
        if author == "用户":
            author = ""

        items.append(make_item(
            source_key, meta,
            title=title,
            url=url,
            summary=text(target.get("excerpt", "")),
            image=thumb,
            published_at="",
            item_id=str(target.get("id", "")),
            score=zhihu_score(entry.get("detail_text", "")),
            author=author,
            answers=target.get("answer_count"),
        ))

    target = meta.get("story_limit", 20)
    return source_payload(source_key, items[:target], iso_now())


# =========================================================================
# 财联社电报
# =========================================================================

def fetch_cls(source_key):
    meta = SOURCES[source_key]
    raw = fetch_url(
        "https://www.cls.cn/api/cache?name=telegraph", "application/json",
        {"Referer": meta["home"], "Accept-Language": "zh-CN,zh;q=0.9"},
    )
    data = json.loads(raw.decode("utf-8"))
    if data.get("errno") != 0:
        raise RuntimeError("财联社电报接口返回错误")

    items = []
    for entry in (data.get("data") or {}).get("roll_data") or []:
        if entry.get("is_fad") or entry.get("type") != -1:
            continue
        item_id = str(entry.get("id") or "")
        timestamp = entry.get("ctime")
        if not item_id.isdigit() or not isinstance(timestamp, (int, float)) or timestamp <= 0:
            continue

        title = clean_html(entry.get("title") or "")
        summary = clean_html(entry.get("brief") or entry.get("content") or "")
        if title and summary.startswith(f"【{title}】"):
            summary = summary[len(title) + 2:].strip()
        summary = re.sub(r"^财联社\d{1,2}月\d{1,2}日电[，,：:\s]*", "", summary)
        if not title:
            first_sentence = re.split(r"(?<=[。！？])", summary, maxsplit=1)[0]
            title = first_sentence.rstrip("。")
            if len(title) > 90:
                title = title[:90] + "…"
            else:
                summary = summary[len(first_sentence):].strip()
        if not title:
            continue
        if summary.rstrip("。") == title.rstrip("。"):
            summary = ""

        categories = [subject.get("subject_name", "") for subject in entry.get("subjects") or []]
        images = entry.get("images") or []
        items.append(make_item(
            source_key, meta,
            title=title,
            summary=summary,
            url=f"https://www.cls.cn/detail/{item_id}",
            item_id=item_id,
            published_at=datetime.fromtimestamp(timestamp, timezone.utc).isoformat(),
            image=next((image for image in images if isinstance(image, str) and image.startswith("https://")), ""),
            categories=categories,
            section=next((category for category in categories if category), "电报"),
        ))

    if not items:
        raise RuntimeError("财联社电报暂无有效条目")
    items.sort(key=lambda item: item["publishedAt"], reverse=True)
    return source_payload(source_key, items, items[0]["publishedAt"])


def fetch_cls_hot(source_key):
    meta = SOURCES[source_key]
    raw = fetch_url(meta["home"], "text/html", {"Accept-Language": "zh-CN,zh;q=0.9"})
    # The homepage embeds its official popular-article ranking in Next.js data.
    match = re.search(r'<script\b[^>]*\bid="__NEXT_DATA__"[^>]*>(.*?)</script>',
                      raw.decode("utf-8"), re.DOTALL)
    if not match:
        raise RuntimeError("财联社首页榜单数据未找到")
    data = json.loads(match.group(1))
    entries = data.get("props", {}).get("pageProps", {}).get("hotArticleData") or []
    items = []
    for rank, entry in enumerate(entries, 1):
        item_id = str(entry.get("id") or "")
        title = clean_html(entry.get("title") or "")
        if not item_id.isdigit() or not title:
            continue
        timestamp = entry.get("ctime")
        published_at = ""
        if isinstance(timestamp, (int, float)) and timestamp > 0:
            published_at = datetime.fromtimestamp(timestamp, timezone.utc).isoformat()
        items.append(make_item(
            source_key, meta,
            item_id=item_id,
            title=title,
            url=f"https://www.cls.cn/detail/{item_id}",
            summary=entry.get("brief") or "",
            image=entry.get("img") or "",
            author=entry.get("author") or "",
            published_at=published_at,
            score=entry.get("readNum"),
            rank=rank,
        ))
    if not items:
        raise RuntimeError("财联社热榜暂无有效条目")
    return source_payload(source_key, items, iso_now())


# =========================================================================
# Hupu (sub-forum scraping)
# =========================================================================

_HUPU_TITLE_RE = re.compile(
    r'<span class="t-title">(.+?)</span>.*?'
    r'<span class="t-lights">(\d+)亮</span>.*?'
    r'<span class="t-replies">(\d+)回复</span>',
    re.DOTALL,
)
_HUPU_POST_RE = re.compile(
    r'<div class="post-title"><a href="(/\d+\.html)"[^>]*class="p-title"[^>]*>([^<]+)</a></div>\s*'
    r'<div class="post-datum">(\d+)\s*/\s*\d+</div>',
)
_HUPU_LINK_RE = re.compile(r'<a href="(/\d+\.html)"')

# Google 翻译代理后的虎扑列表页：
# <a href="https://bbs-hupu-com.translate.goog/<id>.html?..."><span class="t-title">标题</span></a>
# <span class="t-lights">50亮</span><span class="t-replies">557回复</span>
_HUPU_TR_ITEM_RE = re.compile(
    r'<a[^>]+href="https://bbs-hupu-com\.translate\.goog/(\d+)\.html[^"]*"[^>]*>\s*'
    r'<span class="t-title">(.*?)</span>\s*</a>\s*'
    r'<span class="t-lights">(.*?)</span>\s*<span class="t-replies">(.*?)</span>',
    re.S,
)


def _parse_hupu_translate(source_key, meta, html_text):
    """Parse a Google-translated Hupu listing into items."""
    items = []
    seen = set()
    for match in _HUPU_TR_ITEM_RE.finditer(html_text):
        topic_id, raw_title, raw_lights, raw_replies = match.groups()
        title = clean_html(raw_title)
        if not title:
            continue
        url = f"https://bbs.hupu.com/{topic_id}.html"
        if url in seen:
            continue
        seen.add(url)
        lights = re.sub(r"\D", "", raw_lights) or "0"
        replies = re.sub(r"\D", "", raw_replies) or "0"
        items.append(make_item(
            source_key, meta,
            title=title,
            url=url,
            summary=f"{lights}亮 · {replies}回复",
            published_at="",
            item_id=topic_id,
            score=int(lights) if lights.isdigit() else 0,
            comments=int(replies) if replies.isdigit() else 0,
        ))
    return items


HUPU_CHALLENGE_MARKERS = ("aliyun_waf", "aliyunCaptcha", "nc-container")


def _fetch_hupu_html(url):
    """Fetch a Hupu page, retrying past the Aliyun WAF challenge when possible.

    Hupu sits behind an Aliyun slider captcha.  Some requests slip through;
    the rest return a ~16 KB challenge page with ``aliyun_waf`` meta tags.
    Treat that as a failure (instead of an empty post list) so the UI can
    show a real source error.
    """
    headers = {
        "User-Agent": USER_AGENT,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    }
    last_error = None
    for attempt in range(3):
        try:
            raw = None
            if _CURL_CFFI_AVAILABLE:
                try:
                    raw = _curl_fetch(url, headers)
                except (urllib.error.URLError, TimeoutError):
                    raw = None
            if raw is None:
                req = urllib.request.Request(url, headers=headers)
                with _SAFE_OPENER.open(req, timeout=18) as resp:
                    raw = resp.read()
            html_text = raw.decode("utf-8", errors="replace")
            if not any(marker in html_text for marker in HUPU_CHALLENGE_MARKERS):
                return html_text
            last_error = RuntimeError("虎扑触发阿里云人机验证")
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_error = exc
        if attempt < 2:
            time.sleep(0.5 * (attempt + 1))
    raise RuntimeError(f"虎扑抓取失败: {last_error}")


def fetch_hupu_sub(source_key):
    meta = SOURCES[source_key]

    # 优先走 Google 翻译代理：它能执行 WAF 的 JS，拿到真实列表页。
    proxy_url = meta.get("proxy_home")
    if proxy_url:
        try:
            proxy_html = _fetch_hupu_html(proxy_url)
            proxy_items = _parse_hupu_translate(source_key, meta, proxy_html)
            if proxy_items:
                target = meta.get("story_limit", 20)
                return source_payload(source_key, proxy_items[:target], iso_now())
        except RuntimeError:
            pass

    html_text = _fetch_hupu_html(meta["home"])

    items = []
    seen_urls = set()

    t_matches = len(_HUPU_TITLE_RE.findall(html_text))
    p_matches = len(_HUPU_POST_RE.findall(html_text))
    use_post_format = p_matches > t_matches
    if use_post_format:
        for m in _HUPU_POST_RE.finditer(html_text):
            post_url = "https://bbs.hupu.com" + m.group(1)
            title = m.group(2).strip()
            replies = m.group(3)
            if not title or post_url in seen_urls:
                continue
            seen_urls.add(post_url)
            item_id = m.group(1).lstrip("/").replace(".html", "")
            items.append(make_item(
                source_key, meta,
                title=title,
                url=post_url,
                summary=f"{replies}回复",
                published_at="",
                item_id=item_id,
                comments=int(replies) if replies.isdigit() else 0,
            ))
    else:
        for m in _HUPU_TITLE_RE.finditer(html_text):
            title = m.group(1).strip()
            lights = m.group(2)
            replies = m.group(3)
            if not title:
                continue
            start = max(0, m.start() - 200)
            fragment = html_text[start:m.end() + 200]
            link_m = _HUPU_LINK_RE.search(fragment)
            if not link_m:
                continue
            post_url = "https://bbs.hupu.com" + link_m.group(1)
            if post_url in seen_urls:
                continue
            seen_urls.add(post_url)
            item_id = link_m.group(1).lstrip("/").replace(".html", "")
            items.append(make_item(
                source_key, meta,
                title=title,
                url=post_url,
                summary=f"{lights}亮 · {replies}回复",
                published_at="",
                item_id=item_id,
                score=int(lights) if lights.isdigit() else 0,
                comments=int(replies) if replies.isdigit() else 0,
            ))

    if not items:
        raise RuntimeError("虎扑页面没有解析到帖子（可能触发了人机验证）")

    target = meta.get("story_limit", 20)
    return source_payload(source_key, items[:target], iso_now())
