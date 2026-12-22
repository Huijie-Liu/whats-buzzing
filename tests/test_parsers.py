"""Unit tests for the feed parsers and helpers in server.py.

Run with:  python -m unittest discover -s tests
(uses only the stdlib — no extra dependencies)."""

import json
import os
import unittest

from server import (
    SOURCES,
    parse_rss,
    parse_atom,
    parse_google_rss,
    parse_reuters_sitemap,
    parse_discourse,
    zhihu_item_url,
    zhihu_score,
    normalize_date,
    upscale_image_url,
    extract_snippet,
    is_safe_url,
    dedupe_items,
    make_item,
    RateLimiter,
    TTLLRU,
    client_ip_from_headers,
    debug_enabled,
    read_limited,
    stream_feed,
    should_translate_source,
    should_translate_summary,
    translate_items,
)


class ParseRSSTests(unittest.TestCase):
    def test_basic_rss_item(self):
        meta = SOURCES["economist"]
        raw = b"""<?xml version="1.0"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"
     xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>The Economist</title>
    <lastBuildDate>Mon, 16 Jun 2025 10:00:00 GMT</lastBuildDate>
    <item>
      <title>World news headline</title>
      <link>https://www.economist.com/a-world-article</link>
      <description>Article description text</description>
      <pubDate>Mon, 16 Jun 2025 09:00:00 GMT</pubDate>
      <guid>guid-1</guid>
      <dc:creator>Jane Doe</dc:creator>
      <category>Business</category>
      <category>Markets</category>
      <media:content url="https://example.com/img.png?width=400" />
    </item>
  </channel>
</rss>"""
        items, latest = parse_rss("economist", meta, raw)
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual(item["title"], "World news headline")
        self.assertEqual(item["url"], "https://www.economist.com/a-world-article")
        self.assertEqual(item["summary"], "Article description text")
        self.assertEqual(item["author"], "Jane Doe")
        self.assertEqual(item["categories"], ["Business", "Markets"])
        self.assertIn("img.png", item["image"])
        self.assertTrue(latest)

    def test_section_falls_back_to_url_path(self):
        meta = SOURCES["economist"]
        raw = b"""<?xml version="1.0"?>
<rss version="2.0"><channel>
  <item>
    <title>US politics piece</title>
    <link>https://www.economist.com/united-states/2026/12/05/us-politics-piece</link>
  </item>
</channel></rss>"""
        items, _ = parse_rss("economist", meta, raw)
        self.assertEqual(items[0]["section"], "美国")

    def test_skips_items_without_title_or_link(self):
        meta = SOURCES["economist"]
        raw = b"""<?xml version="1.0"?>
<rss version="2.0"><channel>
  <item><title>No link</title></item>
  <item><link>https://x.com</link></item>
  <item><title>OK</title><link>https://y.com</link></item>
</channel></rss>"""
        items, _ = parse_rss("economist", meta, raw)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["title"], "OK")


class ParseAtomTests(unittest.TestCase):
    def test_basic_atom_entry(self):
        meta = SOURCES["verge"]
        raw = b"""<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <updated>2025-06-16T10:00:00Z</updated>
  <entry>
    <title>Atom headline</title>
    <link href="https://www.theverge.com/atom-article" rel="alternate"/>
    <id>tag:theverge,2025:1</id>
    <published>2025-06-16T09:00:00Z</published>
    <summary>Atom summary</summary>
    <author><name>Brandon Widder</name></author>
    <category term="Deals"/>
    <category term="Gadgets"/>
  </entry>
</feed>"""
        items, latest = parse_atom("verge", meta, raw)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["title"], "Atom headline")
        self.assertEqual(items[0]["url"], "https://www.theverge.com/atom-article")
        self.assertEqual(items[0]["summary"], "Atom summary")
        self.assertEqual(items[0]["author"], "Brandon Widder")
        self.assertEqual(items[0]["categories"], ["Deals", "Gadgets"])
        self.assertTrue(latest)


class ParseGoogleRSSTests(unittest.TestCase):
    def test_strips_publisher_suffix_and_filters_print_edition(self):
        meta = SOURCES["google_zh"]
        raw = b"""<?xml version="1.0"?>
<rss version="2.0"><channel>
  <item>
    <title>Some headline - Reuters</title>
    <link>https://news.google.com/r/articles/1</link>
    <source url="https://www.reuters.com">Reuters</source>
    <pubDate>Mon, 16 Jun 2025 09:00:00 GMT</pubDate>
    <guid>g1</guid>
  </item>
  <item>
    <title>Print Edition - WSJ</title>
    <link>https://news.google.com/r/articles/2</link>
    <source>WSJ</source>
    <guid>g2</guid>
  </item>
</channel></rss>"""
        items, _ = parse_google_rss("google_zh", meta, raw)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["title"], "Some headline")
        self.assertEqual(items[0]["summary"], "Reuters")
        self.assertEqual(items[0]["publisherUrl"], "https://www.reuters.com")


class ParseReutersSitemapTests(unittest.TestCase):
    def test_parses_and_skips_localized(self):
        meta = SOURCES["reuters"]
        raw = b"""<?xml version="1.0"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url>
    <loc>https://www.reuters.com/world/an-article/</loc>
    <news:news>
      <news:title>An article</news:title>
      <news:publication_date>2025-06-16T09:00:00Z</news:publication_date>
    </news:news>
  </url>
  <url>
    <loc>https://www.reuters.com/es/a-spanish-article/</loc>
    <news:news>
      <news:title>Spanish article</news:title>
      <news:publication_date>2025-06-16T09:00:00Z</news:publication_date>
    </news:news>
  </url>
</urlset>"""
        items, latest = parse_reuters_sitemap("reuters", meta, raw)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["title"], "An article")
        self.assertTrue(latest)


class ReutersSourceConfigTests(unittest.TestCase):
    def test_reuters_uses_google_news_rss(self):
        """Reuters' Bing News RSS stopped updating on 2026-12-05; keep the fresh fallback."""
        from src.config import SOURCES
        meta = SOURCES["reuters"]
        self.assertEqual(meta["kind"], "google_rss")
        self.assertTrue(meta.get("skip_google_images"))
        self.assertTrue(meta["feeds"])
        for url in meta["feeds"]:
            self.assertIn("news.google.com/rss/search", url)
            self.assertIn("site%3Areuters.com", url)


class ParseDiscourseTests(unittest.TestCase):
    def test_parses_discourse_rss_with_image_and_strips_noise(self):
        meta = {
            "label": "LINUX DO",
            "short": "LINUX DO",
            "accent": "#0088cc",
            "home": "https://linux.do/new",
        }
        raw = b"""<?xml version="1.0"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:discourse="http://www.discourse.org/">
  <channel>
    <title>LINUX DO</title>
    <lastBuildDate>Mon, 22 Jun 2026 00:23:16 +0000</lastBuildDate>
    <item>
      <title>Pinned announcement</title>
      <link>https://linux.do/t/topic/100</link>
      <discourse:topicPinned>Yes</discourse:topicPinned>
      <pubDate>Mon, 22 Jun 2026 00:00:00 +0000</pubDate>
      <guid>linux.do-topic-100</guid>
    </item>
    <item>
      <title>Test topic</title>
      <link>https://linux.do/t/topic/2445150</link>
      <dc:creator><![CDATA[someone]]></dc:creator>
      <discourse:topicPinned>No</discourse:topicPinned>
      <description><![CDATA[<p>Hello world</p><div class="lightbox-wrapper"><a class="lightbox" href="https://cdn3.ldstatic.com/original/4X/a.jpeg"><img src="https://cdn3.ldstatic.com/optimized/4X/a_2_689x435.jpeg" alt="image"></a></div><p><small>1 \xe4\xb8\xaa\xe5\xb8\x96\xe5\xad\x90 - 1 \xe4\xbd\x8d\xe5\x8f\x82\xe4\xb8\x8e\xe8\x80\x85</small></p><p><a href="https://linux.do/t/topic/2445150">\xe9\x98\x85\xe8\xaf\xbb\xe5\xae\x8c\xe6\x95\xb4\xe8\xaf\x9d\xe9\xa2\x98</a></p>]]></description>
      <pubDate>Mon, 22 Jun 2026 00:23:16 +0000</pubDate>
      <guid>linux.do-topic-2445150</guid>
    </item>
    <item>
      <title>No description</title>
      <link>https://linux.do/t/topic/999</link>
      <pubDate>Mon, 22 Jun 2026 00:00:00 +0000</pubDate>
      <guid>linux.do-topic-999</guid>
    </item>
    <item>
      <title>English noise</title>
      <link>https://linux.do/t/topic/888</link>
      <description><![CDATA[<p>Some content</p><p><small>3 posts - 3 participants</small></p><p><a href="https://linux.do/t/topic/888">Read full topic</a></p>]]></description>
      <pubDate>Mon, 22 Jun 2026 00:00:00 +0000</pubDate>
      <guid>linux.do-topic-888</guid>
    </item>
  </channel>
</rss>"""
        items, latest = parse_discourse("linux_do", meta, raw)
        self.assertEqual(len(items), 3)
        self.assertTrue(latest)

        first = items[0]
        self.assertEqual(first["title"], "Test topic")
        self.assertEqual(first["url"], "https://linux.do/t/topic/2445150")
        self.assertIn("optimized/4X/a_2_689x435.jpeg", first["image"])
        self.assertIn("Hello world", first["summary"])
        self.assertNotIn("\u9605\u8bfb\u5b8c\u6574\u8bdd\u9898", first["summary"])
        self.assertNotIn("\u4e2a\u5e16\u5b50", first["summary"])

        second = items[1]
        self.assertEqual(second["title"], "No description")
        self.assertEqual(second["image"], "")

        third = items[2]
        self.assertEqual(third["title"], "English noise")
        self.assertIn("Some content", third["summary"])
        self.assertNotIn("Read full topic", third["summary"])
        self.assertNotIn("participants", third["summary"])

        titles = [it["title"] for it in items]
        self.assertNotIn("Pinned announcement", titles)


class ZhihuHelperTests(unittest.TestCase):
    def test_zhihu_item_url_extracts_question_id(self):
        self.assertEqual(
            zhihu_item_url("https://api.zhihu.com/questions/123456/answers"),
            "https://www.zhihu.com/question/123456",
        )
        self.assertEqual(zhihu_item_url("not a url"), "not a url")


class ZhihuScoreTests(unittest.TestCase):
    def test_wan_multiplier(self):
        self.assertEqual(zhihu_score("5234 万热度"), 52340000)

    def test_wan_without_space(self):
        self.assertEqual(zhihu_score("5234万热度"), 52340000)

    def test_plain_number(self):
        self.assertEqual(zhihu_score("12345 热度"), 12345)

    def test_comma_thousands(self):
        self.assertEqual(zhihu_score("1,234 万热度"), 12340000)

    def test_none_for_missing(self):
        self.assertIsNone(zhihu_score(""))
        self.assertIsNone(zhihu_score(None))
        self.assertIsNone(zhihu_score("无热度"))

    def test_zero_returns_none(self):
        self.assertIsNone(zhihu_score("0 热度"))


class UtilityTests(unittest.TestCase):
    def test_normalize_date_iso_and_rfc822(self):
        self.assertEqual(normalize_date("2025-06-16T09:00:00Z"), "2025-06-16T09:00:00Z")
        self.assertTrue(normalize_date("Mon, 16 Jun 2025 09:00:00 GMT").startswith("2025-06-16T09:00:00"))

    def test_upscale_image_url_bbc_and_google(self):
        bbc = upscale_image_url("https://ichef.bbci.co.uk/news/240/x.jpg")
        self.assertIn("/news/976/", bbc)
        google = upscale_image_url("https://lh3.googleusercontent.com/w200/p.jpg")
        self.assertIn("w800", google)

    def test_extract_snippet_from_meta_description(self):
        html = '<html><head><meta name="description" content="A short description"></head></html>'
        self.assertEqual(extract_snippet(html), "A short description")

    def test_external_hn_url_does_not_invent_section(self):
        item = make_item("hn", SOURCES["hn"], title="External story",
                         url="https://example.com/news/external-story")
        self.assertEqual(item["section"], "")

    def test_dedupe_items_by_url(self):
        meta = SOURCES["economist"]
        a = make_item("economist", meta, title="A", url="https://x.com/a")
        b = make_item("economist", meta, title="B", url="https://x.com/a")
        c = make_item("economist", meta, title="C", url="https://x.com/c")
        self.assertEqual(len(dedupe_items([a, b, c])), 2)

    def test_read_limited_caps_remote_response(self):
        class FakeResponse:
            def __init__(self):
                self.requested = None

            def read(self, size=-1):
                self.requested = size
                return b"x" * size

        resp = FakeResponse()
        data = read_limited(resp, limit=12)
        self.assertEqual(data, b"x" * 12)
        self.assertEqual(resp.requested, 12)


class SafeUrlTests(unittest.TestCase):
    def test_rejects_non_http_schemes(self):
        self.assertFalse(is_safe_url("file:///etc/passwd"))
        self.assertFalse(is_safe_url("javascript:alert(1)"))

    def test_rejects_loopback(self):
        self.assertFalse(is_safe_url("http://127.0.0.1/admin"))
        self.assertFalse(is_safe_url("http://localhost/admin"))

    def test_rejects_link_local_metadata_endpoint(self):
        self.assertFalse(is_safe_url("http://169.254.169.254/latest/meta-data/"))

    def test_rejects_private_ranges(self):
        self.assertFalse(is_safe_url("http://10.0.0.1/"))
        self.assertFalse(is_safe_url("http://192.168.1.1/"))

    def test_allows_public_ip_literal(self):
        # 93.184.216.34 is a public address; using a literal avoids any DNS
        # lookup so the test stays offline and deterministic.
        self.assertTrue(is_safe_url("http://93.184.216.34/"))


class RateLimiterTests(unittest.TestCase):
    def test_allows_until_limit_then_blocks(self):
        lim = RateLimiter(max_calls=3, period=60)
        self.assertTrue(lim.allow("ip1", now=100.0))
        self.assertTrue(lim.allow("ip1", now=101.0))
        self.assertTrue(lim.allow("ip1", now=102.0))
        self.assertFalse(lim.allow("ip1", now=103.0))  # 4th blocked
        self.assertTrue(lim.allow("ip2", now=103.0))   # different key unaffected

    def test_window_slides(self):
        lim = RateLimiter(max_calls=2, period=10)
        self.assertTrue(lim.allow("ip1", now=100.0))
        self.assertTrue(lim.allow("ip1", now=105.0))
        self.assertFalse(lim.allow("ip1", now=109.0))  # still inside window
        self.assertTrue(lim.allow("ip1", now=111.0))   # window slid past t=100

    def test_prunes_stale_keys(self):
        lim = RateLimiter(max_calls=5, period=10)
        for i in range(1000):
            lim.allow(f"ip{i}", now=0.0)
        # After a sweep (triggered once per period), all stale keys at t=0
        # must be gone once we advance past the period.
        lim.allow("fresh", now=100.0)
        # Re-allowing an old key must behave as a fresh start, not a block.
        self.assertTrue(lim.allow("ip0", now=100.0))


class TTLLRUTests(unittest.TestCase):
    def test_miss_returns_none(self):
        c = TTLLRU(ttl=10, maxsize=4)
        self.assertIsNone(c.get("x", now=0))

    def test_set_then_get(self):
        c = TTLLRU(ttl=10, maxsize=4)
        c.set("a", "v", now=0)
        self.assertEqual(c.get("a", now=1), "v")

    def test_expires_after_ttl(self):
        c = TTLLRU(ttl=10, maxsize=4)
        c.set("a", "v", now=0)
        self.assertIsNone(c.get("a", now=11))

    def test_lru_eviction_evicts_oldest_unused(self):
        c = TTLLRU(ttl=100, maxsize=2)
        c.set("a", 1, now=0)
        c.set("b", 2, now=0)
        c.get("a", now=1)  # touch a -> b becomes oldest
        c.set("c", 3, now=2)  # over capacity -> evict b
        self.assertEqual(c.get("a", now=3), 1)
        self.assertIsNone(c.get("b", now=3))
        self.assertEqual(c.get("c", now=3), 3)

    def test_stores_empty_string(self):
        c = TTLLRU(ttl=10, maxsize=4)
        c.set("a", "", now=0)
        self.assertEqual(c.get("a", now=1), "")


class ClientIpTests(unittest.TestCase):
    def test_xff_rightmost_hop(self):
        # Spoofed left hop + proxy-appended real IP -> take the rightmost.
        h = {"X-Forwarded-For": "1.2.3.4, 5.6.7.8"}
        self.assertEqual(client_ip_from_headers(h, "peer"), "5.6.7.8")

    def test_xff_single_hop(self):
        h = {"X-Forwarded-For": "1.2.3.4"}
        self.assertEqual(client_ip_from_headers(h, "peer"), "1.2.3.4")

    def test_prefers_vercel_header(self):
        h = {"x-vercel-forwarded-for": "9.9.9.9", "X-Forwarded-For": "1.2.3.4"}
        self.assertEqual(client_ip_from_headers(h, "peer"), "9.9.9.9")

    def test_prefers_real_ip_over_xff(self):
        h = {"x-real-ip": "8.8.8.8", "X-Forwarded-For": "1.2.3.4"}
        self.assertEqual(client_ip_from_headers(h, "peer"), "8.8.8.8")

    def test_fallback_when_no_headers(self):
        self.assertEqual(client_ip_from_headers({}, "peer"), "peer")

    def test_fallback_when_none(self):
        self.assertEqual(client_ip_from_headers(None, "peer"), "peer")


class DebugEnabledTests(unittest.TestCase):
    def setUp(self):
        self._saved_env = dict(os.environ)
        os.environ.pop("ENABLE_DEBUG", None)
        os.environ.pop("VERCEL_ENV", None)

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self._saved_env)

    def test_default_enabled(self):
        self.assertTrue(debug_enabled())

    def test_disabled_in_production(self):
        os.environ["VERCEL_ENV"] = "production"
        self.assertFalse(debug_enabled())

    def test_enable_debug_zero_does_not_enable_in_production(self):
        os.environ["VERCEL_ENV"] = "production"
        os.environ["ENABLE_DEBUG"] = "0"
        self.assertFalse(debug_enabled())

    def test_enable_debug_one_enables_in_production(self):
        os.environ["VERCEL_ENV"] = "production"
        os.environ["ENABLE_DEBUG"] = "1"
        self.assertTrue(debug_enabled())


class StreamFeedTests(unittest.TestCase):
    def test_stream_feed_emits_done_after_all_sources_complete(self):
        from unittest.mock import patch

        def fake_fetch_source(key):
            meta = SOURCES[key]
            return {
                "key": key,
                "label": meta["label"],
                "short": meta["short"],
                "accent": meta["accent"],
                "home": meta["home"],
                "latestBuildTime": "",
                "items": [],
            }

        with patch("src.app.fetch_source", side_effect=fake_fetch_source) as fetch_source:
            lines = list(stream_feed({"source": ["hn"]}))
        fetch_source.assert_called_once_with("hn")
        events = [json.loads(line) for line in lines]
        self.assertEqual([event["type"] for event in events], ["source", "done"])
        self.assertEqual(events[0]["key"], "hn")
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual(events[-1]["errors"], [])


class ParseHupuTranslateTests(unittest.TestCase):
    def test_parses_translated_listing(self):
        from src.parsers.custom import _parse_hupu_translate
        meta = {"label": "虎扑-篮球", "short": "虎扑NBA", "accent": "#c41230"}
        html = (
            '<a href="https://bbs-hupu-com.translate.goog/644427895.html?_x_tr_sl=auto&amp;_x_tr_tl=zh-CN" '
            'target="_blank" class=" hot"><span class="t-title">标题一</span></a>'
            '<span class="t-lights">50亮</span><span class="t-replies">557回复</span>'
        )
        items = _parse_hupu_translate("hupu_nba", meta, html)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["title"], "标题一")
        self.assertEqual(items[0]["url"], "https://bbs.hupu.com/644427895.html")
        self.assertEqual(items[0]["score"], 50)
        self.assertEqual(items[0]["comments"], 557)


class ParseBingNewsTests(unittest.TestCase):
    def test_parses_wapo_items_and_filters_other_sources(self):
        from src.parsers.feed_parsers import parse_bing_news
        from src.config import SOURCES
        raw = b"""<?xml version="1.0"?>
<rss version="2.0" xmlns:News="https://www.bing.com/news/search?q=x">
<channel><lastBuildDate>Sat, 05 Dec 2026 16:00:00 GMT</lastBuildDate>
<item>
  <title>WaPo story</title>
  <link>http://www.bing.com/news/apiclick.aspx?url=https%3a%2f%2fwww.washingtonpost.com%2fworld%2fa%2f&amp;c=1</link>
  <description>&lt;p&gt;A short summary&lt;/p&gt;</description>
  <pubDate>Sat, 05 Dec 2026 13:30:00 GMT</pubDate>
  <News:Source>The Washington Post</News:Source>
  <News:Image>http://www.bing.com/th?id=abc&amp;pid=News</News:Image>
</item>
<item>
  <title>Other story</title>
  <link>http://www.bing.com/news/apiclick.aspx?url=https%3a%2f%2fexample.com%2fb</link>
  <News:Source>CNN</News:Source>
</item>
</channel></rss>"""
        items, latest = parse_bing_news("washingtonpost", SOURCES["washingtonpost"], raw)
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual(item["title"], "WaPo story")
        self.assertEqual(item["url"], "https://www.washingtonpost.com/world/a/")
        self.assertEqual(item["image"], "https://www.bing.com/th?id=abc&pid=News&w=900&h=600&c=14")
        self.assertIn("A short summary", item["summary"])
        self.assertTrue(latest)


class WaPoImageTests(unittest.TestCase):
    def test_noise_image_filter(self):
        from src.parsers.feed_parsers import _is_noise_image
        for url in (
            "https://www.washingtonpost.com/touch-icon-iphone.png",
            "https://example.com/favicon.ico",
            "https://example.com/assets/logo.png",
            "https://example.com/1x1.gif",
        ):
            self.assertTrue(_is_noise_image(url), url)
        self.assertFalse(_is_noise_image(
            "https://www.washingtonpost.com/wp-apps/imrs.php?src=https://arc-anglerfish.jpg"
        ))

    def test_wapo_image_host_allowlist(self):
        from src.fetch import is_wapo_image_url
        self.assertTrue(is_wapo_image_url(
            "https://www.washingtonpost.com/wp-apps/imrs.php?src=https://x.jpeg"
        ))
        self.assertTrue(is_wapo_image_url(
            "https://arc-anglerfish-washpost-prod-washpost.s3.amazonaws.com/public/a.jpg"
        ))
        self.assertFalse(is_wapo_image_url("https://example.com/a.jpg"))
        self.assertFalse(is_wapo_image_url("https://evil-washingtonpost.com/a.jpg"))

    def test_sniff_image_type(self):
        from src.fetch import _sniff_image_type
        self.assertEqual(_sniff_image_type(b"\xff\xd8\xff\xe0rest"), "image/jpeg")
        self.assertEqual(_sniff_image_type(b"\x89PNG\r\n\x1a\nrest"), "image/png")
        self.assertEqual(_sniff_image_type(b"RIFF0000WEBPrest"), "image/webp")
        self.assertEqual(_sniff_image_type(b"\x00\x00\x00\x1cftypavifrest"), "image/avif")
        self.assertEqual(_sniff_image_type(b"not an image"), "")


class ModelSelectionTests(unittest.TestCase):
    def test_never_uses_pro(self):
        from src.ai import _usable_model
        self.assertEqual(_usable_model("deepseek-v4-pro"), "deepseek-flash")
        self.assertEqual(_usable_model("deepseek-pro"), "deepseek-flash")
        self.assertEqual(_usable_model("deepseek-flash[1m]"), "deepseek-flash[1m]")
        self.assertEqual(_usable_model(""), "deepseek-flash")


class SummaryFilterTests(unittest.TestCase):
    def test_includes_world_china_tech_finance(self):
        from src.ai import summary_allowed
        for key in (
            "bbc", "reuters", "guardian", "washingtonpost", "atlantic",
            "economist", "bloomberg", "verge", "mit_tech",
            "google_zh", "hn", "linux_do", "cls_hot",
        ):
            self.assertTrue(summary_allowed({"source": key}), key)

    def test_excludes_sports_and_social_hot(self):
        from src.ai import summary_allowed
        for key in ("zhihu", "hupu_nba", "hupu_soccer", "hupu_lol"):
            self.assertFalse(summary_allowed({"source": key}), key)

    def test_prompt_has_overview_and_analysis(self):
        from src.ai import _build_summary_data
        prompt, _ = _build_summary_data([
            {"source": "bbc", "title": "某条新闻", "summary": "摘要", "url": "https://x"}
        ])
        self.assertIn("今日概览", prompt)
        self.assertIn("1500字以内", prompt)
        self.assertIn("深度分析", prompt)
        self.assertIn("默认 5 条", prompt)
        self.assertIn("不要用「观点：」「预测：」", prompt)

    def test_select_summary_items_balances_sections(self):
        from src.ai import select_summary_items
        items = []
        for i in range(10):
            items.append({"source": "bbc", "section": "国际", "title": f"W{i}",
                          "publishedAt": f"2026-12-05T{i:02d}:00:00Z"})
            items.append({"source": "bbc", "section": "科技", "title": f"T{i}",
                          "publishedAt": f"2026-12-05T{i:02d}:00:00Z"})
        items.append({"source": "hupu_nba", "title": "体育新闻",
                      "publishedAt": "2026-12-05T10:00:00Z"})
        selected = select_summary_items(items)
        self.assertEqual(len(selected), 8)
        self.assertEqual({item["section"] for item in selected}, {"国际", "科技"})
        self.assertNotIn("体育新闻", [item["title"] for item in selected])

    def test_summary_uses_flash_model(self):
        import src.ai as ai

        captured = {}

        def fake_stream(prompt, *, system_prompt=None, max_tokens=0, model=None):
            captured["model"] = model
            captured["max_tokens"] = max_tokens
            yield "**今日概览**\n测试"

        original = ai._call_ai_api_stream
        ai._call_ai_api_stream = fake_stream
        try:
            events = list(ai.summary_events([
                {"source": "bbc", "title": "某条新闻", "url": "https://x"}
            ]))
        finally:
            ai._call_ai_api_stream = original

        self.assertEqual(captured["model"], ai.SUMMARY_MODEL)
        self.assertEqual(ai.SUMMARY_MODEL, ai.FLASH_MODEL)
        self.assertGreaterEqual(captured["max_tokens"], 8192)
        self.assertEqual(events[0]["type"], "start")
        self.assertEqual(events[0]["meta"]["itemCount"], 1)
        done = [event for event in events if event["type"] == "done"][0]
        self.assertEqual(done["meta"]["model"], ai.SUMMARY_MODEL)

    def test_models_never_use_pro(self):
        import src.ai as ai
        self.assertNotIn("pro", ai.AI_MODEL.lower())
        self.assertNotIn("pro", ai.SUMMARY_MODEL.lower())


class CLSTests(unittest.TestCase):
    def test_titled_and_untitled_telegraphs(self):
        from unittest.mock import patch
        from src.parsers.custom import fetch_cls

        payload = {"errno": 0, "data": {"roll_data": [
            {"id": 101, "type": -1, "ctime": 1700000000, "title": "",
             "brief": "财联社11月15日电，现货黄金上涨。"},
            {"id": 102, "type": -1, "ctime": 1700000100, "title": "市场动态",
             "brief": "【市场动态】财联社11月15日电，交易活跃。",
             "images": ["https://image.cls.cn/news.jpg"],
             "subjects": [{"subject_name": "环球市场情报"}]},
            {"id": 103, "type": 20023, "ctime": 1700000200, "title": "推广"},
        ]}}
        with patch("src.parsers.custom.fetch_url", return_value=json.dumps(payload).encode()):
            result = fetch_cls("cls")
        items = result["items"]
        self.assertEqual([item["id"] for item in items], ["cls:102", "cls:101"])
        self.assertEqual(items[0]["summary"], "交易活跃。")
        self.assertEqual(items[0]["image"], "https://image.cls.cn/news.jpg")
        self.assertEqual(items[0]["section"], "环球市场情报")
        self.assertEqual(items[0]["url"], "https://www.cls.cn/detail/102")
        self.assertEqual(items[1]["title"], "现货黄金上涨")
        self.assertEqual(items[1]["summary"], "")
        self.assertEqual(result["latestBuildTime"], items[0]["publishedAt"])

    def test_hot_articles_keep_homepage_ranking(self):
        from unittest.mock import patch
        from src.parsers.custom import fetch_cls_hot

        payload = {"props": {"pageProps": {"hotArticleData": [
            {"id": 101, "title": "榜首文章", "ctime": 1700000000,
             "readNum": 25000, "img": "https://image.cls.cn/article.jpg",
             "author": "财联社记者", "brief": "财经新闻摘要"},
            {"id": 102, "title": "第二篇文章", "ctime": 1700000100, "readNum": 50000},
        ]}}}
        raw = ('<script id="__NEXT_DATA__" type="application/json">' +
               json.dumps(payload) + '</script>').encode()
        with patch("src.parsers.custom.fetch_url", return_value=raw):
            items = fetch_cls_hot("cls_hot")["items"]
        self.assertEqual([item["rank"] for item in items], [1, 2])
        self.assertEqual([item["id"] for item in items], ["cls_hot:101", "cls_hot:102"])
        self.assertEqual(items[0]["score"], 25000)
        self.assertEqual(items[0]["url"], "https://www.cls.cn/detail/101")
        self.assertEqual(items[0]["image"], "https://image.cls.cn/article.jpg")
        self.assertEqual(items[0]["summary"], "财经新闻摘要")


class TranslationSourceTests(unittest.TestCase):
    def setUp(self):
        import src.ai
        self._old_available = src.ai.ai_translation_available
        src.ai.ai_translation_available = lambda: True

    def tearDown(self):
        import src.ai
        src.ai.ai_translation_available = self._old_available

    def test_chinese_sources_not_translatable(self):
        for key in ("zhihu", "google_zh", "linux_do", "linux_do_top", "cls", "cls_hot"):
            self.assertFalse(should_translate_source(key), f"{key} should not translate")

    def test_english_sources_translatable(self):
        for key in ("hn", "economist", "reuters", "bloomberg", "guardian", "bbc"):
            self.assertTrue(should_translate_source(key), f"{key} should translate")

    def test_summary_translatable_only_for_prose_sources(self):
        # Sources with meaningful prose summaries
        for key in ("economist", "bloomberg", "guardian", "bbc", "verge", "washingtonpost", "reuters"):
            self.assertTrue(should_translate_summary(key), f"{key} summary should translate")
        # Sources with no/useless summaries
        for key in ("hn", "google", "google_zh", "zhihu"):
            self.assertFalse(should_translate_summary(key), f"{key} summary should NOT translate")


class TranslationJsonParseTests(unittest.TestCase):
    def test_parses_plain_json(self):
        from server import _parse_translation_json
        self.assertEqual(_parse_translation_json('{"0":"你好"}'), {"0": "你好"})

    def test_parses_markdown_fenced_json(self):
        from server import _parse_translation_json
        self.assertEqual(
            _parse_translation_json('```json\n{"0":"你好","1":"世界"}\n```'),
            {"0": "你好", "1": "世界"},
        )

    def test_parses_json_with_leading_prose(self):
        from server import _parse_translation_json
        self.assertEqual(
            _parse_translation_json('Here is the result: {"0":"你好"} done.'),
            {"0": "你好"},
        )

    def test_empty_returns_empty_dict(self):
        from server import _parse_translation_json
        self.assertEqual(_parse_translation_json(""), {})
        self.assertEqual(_parse_translation_json("no json here"), {})


class TranslateItemsTests(unittest.TestCase):
    def setUp(self):
        import src.ai
        self._old_available = src.ai.ai_translation_available
        src.ai.ai_translation_available = lambda: True
        self._old_call = src.ai._call_ai_api_stream
        # Clear translation cache so prior tests don't interfere.
        src.ai.TRANSLATION_CACHE._store.clear()

    def tearDown(self):
        import src.ai
        src.ai.ai_translation_available = self._old_available
        src.ai._call_ai_api_stream = self._old_call
        src.ai.TRANSLATION_CACHE._store.clear()

    def _mock_translations(self, mapping):
        """Make _call_ai_api_stream return a JSON string of *mapping*."""
        import src.ai
        src.ai._call_ai_api_stream = lambda prompt, **kw: iter([json.dumps(mapping)])

    def test_translates_title_and_preserves_original(self):
        self._mock_translations({"0": "你好世界", "1": "简短摘要"})
        meta = SOURCES["economist"]
        items = [
            make_item("economist", meta, title="Hello World",
                      url="https://x.com/a", summary="A short summary"),
            make_item("economist", meta, title="Second Story",
                      url="https://x.com/b", summary=""),
        ]
        translate_items(items, "economist")
        self.assertEqual(items[0]["title"], "你好世界")
        self.assertEqual(items[0]["titleOriginal"], "Hello World")
        self.assertEqual(items[0]["summary"], "简短摘要")
        self.assertEqual(items[0]["summaryOriginal"], "A short summary")
        # No summary -> no summaryOriginal
        self.assertNotIn("summaryOriginal", items[1])

    def test_skips_chinese_sources(self):
        import src.ai
        calls = []
        src.ai._call_ai_api_stream = lambda prompt, **kw: calls.append(prompt) or iter(["{}"])
        meta = SOURCES["zhihu"]
        items = [make_item("zhihu", meta, title="知乎热榜标题", url="https://zhihu.com/q/1")]
        translate_items(items, "zhihu")
        self.assertEqual(items[0]["title"], "知乎热榜标题")  # unchanged
        self.assertEqual(calls, [])  # no AI calls

    def test_skips_summary_for_non_prose_sources(self):
        # HN: title translated, summary (author name) NOT translated
        self._mock_translations({"0": "Show HN: 一个项目"})
        meta = SOURCES["hn"]
        items = [make_item("hn", meta, title="Show HN: Foo",
                           url="https://x.com/a", summary="tptacek")]
        translate_items(items, "hn")
        self.assertEqual(items[0]["title"], "Show HN: 一个项目")
        self.assertEqual(items[0]["titleOriginal"], "Show HN: Foo")
        self.assertNotIn("summaryOriginal", items[0])

    def test_skips_already_translated_items(self):
        """Items with titleOriginal are not re-sent to the AI."""
        import src.ai
        calls = []
        src.ai._call_ai_api_stream = lambda prompt, **kw: calls.append(prompt) or iter(["{}"])
        meta = SOURCES["economist"]
        item = make_item("economist", meta, title="Hello", url="https://x.com/a")
        item["titleOriginal"] = "Hello"
        item["title"] = "你好"
        translate_items([item], "economist")
        self.assertEqual(calls, [])  # nothing to translate

    def test_ai_failure_leaves_items_unchanged(self):
        import src.ai
        src.ai._call_ai_api_stream = lambda prompt, **kw: (_ for _ in ()).throw(RuntimeError("boom"))
        meta = SOURCES["economist"]
        items = [make_item("economist", meta, title="Hello", url="https://x.com/a")]
        translate_items(items, "economist")
        self.assertEqual(items[0]["title"], "Hello")  # unchanged

    def test_cache_hit_skips_ai_call(self):
        """Second call with the same texts should not hit the AI again."""
        import src.ai
        calls = []
        self._mock_translations({"0": "你好"})
        meta = SOURCES["economist"]
        items = [make_item("economist", meta, title="Hello", url="https://x.com/a")]

        def counting_call(prompt, **kw):
            calls.append(prompt)
            return iter([json.dumps({"0": "你好"})])

        src.ai._call_ai_api_stream = counting_call
        translate_items(items, "economist")
        self.assertEqual(len(calls), 1)

        # Second call with same text -> should hit cache, no new AI call.
        items2 = [make_item("economist", meta, title="Hello", url="https://x.com/b")]
        translate_items(items2, "economist")
        self.assertEqual(len(calls), 1)  # still 1
        self.assertEqual(items2[0]["title"], "你好")

    def test_batch_fallback_on_truncated_json(self):
        """When the first batch returns unparseable JSON, retry in smaller batches."""
        import src.ai
        call_count = [0]

        def mock_call(prompt, **kw):
            call_count[0] += 1
            # First call (full batch) returns truncated JSON.
            # Subsequent calls (small batches) succeed.
            if call_count[0] == 1:
                return iter(['{"0":"第一条译文","1":"第二'])  # truncated
            return iter(['{"0":"第一条译文"}'])  # small batch succeeds

        src.ai._call_ai_api_stream = mock_call
        meta = SOURCES["economist"]
        # Need >10 jobs to trigger the fallback path.
        items = [
            make_item("economist", meta, title=f"Title {i}", url=f"https://x.com/{i}")
            for i in range(15)
        ]
        translate_items(items, "economist")
        # At least the first item should be translated via the fallback.
        self.assertEqual(items[0]["title"], "第一条译文")
        self.assertEqual(items[0]["titleOriginal"], "Title 0")
        # Multiple calls: 1 initial + at least 1 fallback batch.
        self.assertGreater(call_count[0], 1)


class RunTranslationJobsTests(unittest.TestCase):
    """Cover the shared _run_translation_jobs helper used by both
    translate_items and translate_events."""

    def setUp(self):
        import src.ai
        self._old_available = src.ai.ai_translation_available
        src.ai.ai_translation_available = lambda: True
        self._old_call = src.ai._call_ai_api_stream
        src.ai.TRANSLATION_CACHE._store.clear()

    def tearDown(self):
        import src.ai
        src.ai.ai_translation_available = self._old_available
        src.ai._call_ai_api_stream = self._old_call
        src.ai.TRANSLATION_CACHE._store.clear()

    def test_empty_jobs_returns_empty(self):
        from src.ai import _run_translation_jobs
        self.assertEqual(_run_translation_jobs([]), {})

    def test_content_cache_handles_overlapping_batches_and_duplicates(self):
        from src import ai
        calls = []

        def mock_call(prompt, **kw):
            calls.append(prompt)
            return iter(['{"0":"甲","1":"乙"}'] if len(calls) == 1 else ['{"0":"丙"}'])

        ai._call_ai_api_stream = mock_call
        a, b, c = [({"id": text}, "title", text) for text in ("Alpha", "Bravo", "Charlie")]
        self.assertEqual(ai._run_translation_jobs([a, a, b]), {"0": "甲", "1": "甲", "2": "乙"})
        self.assertEqual(ai._run_translation_jobs([b, c, a]), {"0": "乙", "1": "丙", "2": "甲"})
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0].count("Alpha"), 1)
        self.assertNotIn("Bravo", calls[1])
        self.assertNotIn("Alpha", calls[1])

    def test_partial_translation_results_only_retry_missing_fields(self):
        from src import ai
        calls = []
        ai._call_ai_api_stream = lambda prompt, **kw: calls.append(prompt) or iter(['{"0":"结果"}'])
        batch = [{"id": "a", "title": "Headline", "summary": "Missing paragraph"}]
        events = [json.loads(line) for line in ai.translate_events(batch, "bbc")]
        self.assertEqual(events[-1], {"type": "done", "missing": ["a"]})
        events = [json.loads(line) for line in ai.translate_events(batch, "bbc")]
        self.assertEqual(events[-1]["missing"], [])
        self.assertNotIn("Headline", calls[1])
        self.assertIn("Missing paragraph", calls[1])

    def test_cache_hit_skips_ai_call(self):
        import src.ai
        from src.ai import _run_translation_jobs
        calls = []
        src.ai._call_ai_api_stream = lambda prompt, **kw: calls.append(prompt) or iter(
            [json.dumps({"0": "你好"})]
        )
        jobs = [({"id": "a"}, "title", "Hello")]
        self.assertEqual(_run_translation_jobs(jobs), {"0": "你好"})
        self.assertEqual(len(calls), 1)
        # Second call with same texts -> cache hit, no new AI call.
        self.assertEqual(_run_translation_jobs(jobs), {"0": "你好"})
        self.assertEqual(len(calls), 1)

    def test_batch_fallback_on_truncated_json(self):
        import src.ai
        from src.ai import _run_translation_jobs
        call_count = [0]

        def mock_call(prompt, **kw):
            call_count[0] += 1
            if call_count[0] == 1:
                return iter(['{"0":"译文0","1":"截断'])  # truncated
            return iter(['{"0":"译文0"}'])

        src.ai._call_ai_api_stream = mock_call
        jobs = [({"id": str(i)}, "title", f"Title {i}") for i in range(15)]
        result = _run_translation_jobs(jobs)
        self.assertEqual(result.get("0"), "译文0")
        self.assertGreater(call_count[0], 1)

    def test_batch_fallback_ignores_non_numeric_keys(self):
        import src.ai
        from src.ai import _run_translation_jobs
        call_count = [0]

        def mock_call(prompt, **kw):
            call_count[0] += 1
            if call_count[0] == 1:
                return iter(["not json"])
            return iter([json.dumps({"0": "译文0", "note": "ignore me"})])

        src.ai._call_ai_api_stream = mock_call
        jobs = [({"id": str(i)}, "title", f"Title {i}") for i in range(15)]
        result = _run_translation_jobs(jobs)
        self.assertEqual(result.get("0"), "译文0")
        self.assertNotIn("note", result)


class RequestLimitTests(unittest.TestCase):
    def test_clients_receive_retry_after(self):
        from unittest.mock import patch
        import server

        client = server.app.test_client()
        with patch("src.app.allow_ai_request", return_value=False):
            resp = client.post("/api/translate", json={"source": "hn", "items": [{"id": "a"}]})
            self.assertEqual(resp.status_code, 429)
            self.assertEqual(resp.headers.get("Retry-After"), "60")
        with patch("src.app.PREVIEW_LIMITER.allow", return_value=False):
            resp = client.get("/api/preview-image?url=https://example.com")
            self.assertEqual(resp.status_code, 429)
            self.assertEqual(resp.headers.get("Retry-After"), "60")


class NonTranslatableSourcesSyncTests(unittest.TestCase):
    """Ensure the frontend config in index.html matches server.py's
    NON_TRANSLATABLE_SOURCES so the two never silently drift."""

    def test_index_html_matches_server(self):
        import re
        from pathlib import Path
        from server import NON_TRANSLATABLE_SOURCES
        root = Path(__file__).resolve().parent.parent
        html = (root / "public" / "index.html").read_text("utf-8")
        m = re.search(
            r"nonTranslatableSources\s*:\s*\[([^\]]*)\]",
            html,
        )
        self.assertIsNotNone(m, "nonTranslatableSources not found in index.html")
        ids = [s.strip().strip('"').strip("'") for s in m.group(1).split(",") if s.strip()]
        self.assertEqual(set(ids), NON_TRANSLATABLE_SOURCES)


class CurlFetchTests(unittest.TestCase):
    """Tests for the curl_cffi fetch helper and its integration with fetch_url.

    Uses ``patch.object`` on ``curl_cffi.requests.get`` so the real curl_cffi
    module stays in place — this is critical because ``_curl_fetch`` references
    ``curl_cffi.requests.exceptions.*`` in its ``except`` clauses, and those
    must resolve to real exception classes."""

    def setUp(self):
        import src.config
        self._orig_available = src.config._CURL_CFFI_AVAILABLE

    def tearDown(self):
        import src.config
        src.config._CURL_CFFI_AVAILABLE = self._orig_available

    # ------------------------------------------------------------------
    # _curl_fetch — success path
    # ------------------------------------------------------------------

    def test_curl_fetch_returns_bytes_on_success(self):
        """_curl_fetch returns response.content when the request succeeds."""
        from unittest.mock import MagicMock, patch
        import server

        mock_resp = MagicMock()
        mock_resp.content = b"<xml>feed content</xml>"
        mock_resp.raise_for_status = MagicMock()

        with patch.object(
            server.curl_cffi.requests, "get", return_value=mock_resp
        ) as mock_get:
            result = server._curl_fetch(
                "https://example.com/rss", {"Accept": "text/xml"}
            )
            self.assertEqual(result, b"<xml>feed content</xml>")
            mock_get.assert_called_once()

    # ------------------------------------------------------------------
    # _curl_fetch — exception conversion
    # ------------------------------------------------------------------

    def test_curl_fetch_converts_timeout_to_TimeoutError(self):
        """Timeout from curl_cffi becomes builtin TimeoutError."""
        from unittest.mock import patch
        import server
        from curl_cffi.requests.exceptions import Timeout as CurlTimeout

        with patch.object(
            server.curl_cffi.requests, "get", side_effect=CurlTimeout("timed out")
        ):
            with self.assertRaises(TimeoutError):
                server._curl_fetch("https://example.com/rss", {})

    def test_curl_fetch_converts_HTTPError_to_URLError(self):
        """HTTP errors (e.g. 403) become urllib.error.URLError."""
        from unittest.mock import patch
        import server
        import urllib.error
        from curl_cffi.requests.exceptions import HTTPError as CurlHTTPError

        with patch.object(
            server.curl_cffi.requests, "get",
            side_effect=CurlHTTPError("403 Forbidden"),
        ):
            with self.assertRaises(urllib.error.URLError):
                server._curl_fetch("https://example.com/rss", {})

    def test_curl_fetch_converts_ConnectionError_to_URLError(self):
        """Connection errors become urllib.error.URLError."""
        from unittest.mock import patch
        import server
        import urllib.error
        from curl_cffi.requests.exceptions import ConnectionError as CurlConnError

        with patch.object(
            server.curl_cffi.requests, "get",
            side_effect=CurlConnError("refused"),
        ):
            with self.assertRaises(urllib.error.URLError):
                server._curl_fetch("https://example.com/rss", {})

    def test_curl_fetch_converts_TooManyRedirects_to_URLError(self):
        """TooManyRedirects becomes urllib.error.URLError."""
        from unittest.mock import patch
        import server
        import urllib.error
        from curl_cffi.requests.exceptions import TooManyRedirects

        with patch.object(
            server.curl_cffi.requests, "get",
            side_effect=TooManyRedirects("too many redirects"),
        ):
            with self.assertRaises(urllib.error.URLError):
                server._curl_fetch("https://example.com/rss", {})

    def test_curl_fetch_converts_generic_RequestException_to_URLError(self):
        """Any other curl_cffi RequestException becomes urllib.error.URLError."""
        from unittest.mock import patch
        import server
        import urllib.error
        from curl_cffi.requests.exceptions import RequestException

        with patch.object(
            server.curl_cffi.requests, "get",
            side_effect=RequestException("something else"),
        ):
            with self.assertRaises(urllib.error.URLError):
                server._curl_fetch("https://example.com/rss", {})

    # ------------------------------------------------------------------
    # fetch_url — routing
    # ------------------------------------------------------------------

    def test_fetch_url_rejects_unsafe_url_with_curl_cffi(self):
        """fetch_url raises URLError for internal URLs even with curl_cffi."""
        import server
        import src.config
        import urllib.error

        src.config._CURL_CFFI_AVAILABLE = True

        with self.assertRaises(urllib.error.URLError):
            server.fetch_url(
                "http://127.0.0.1/secret",
                "application/rss+xml",
            )

    def test_fetch_url_uses_urllib_when_curl_cffi_unavailable(self):
        """fetch_url falls back to urllib when _CURL_CFFI_AVAILABLE is False."""
        from unittest.mock import MagicMock, patch
        import src.config
        import src.fetch
        import server

        src.fetch._CURL_CFFI_AVAILABLE = False

        with patch.object(src.fetch._SAFE_OPENER, "open") as mock_open:
            mock_resp = MagicMock()
            mock_resp.read.return_value = b"urllib response"
            mock_open.return_value.__enter__.return_value = mock_resp

            result = server.fetch_url(
                "https://example.com/rss",
                "application/rss+xml",
            )
            self.assertEqual(result, b"urllib response")
            mock_open.assert_called_once()

    def test_fetch_url_uses_curl_cffi_when_available(self):
        """fetch_url uses _curl_fetch when _CURL_CFFI_AVAILABLE is True."""
        from unittest.mock import patch
        import src.config
        import server

        src.config._CURL_CFFI_AVAILABLE = True

        with patch("src.fetch._curl_fetch", return_value=b"curl_cffi response") as mock_cf:
            result = server.fetch_url(
                "https://example.com/rss",
                "application/rss+xml",
            )
            self.assertEqual(result, b"curl_cffi response")
            mock_cf.assert_called_once()

    def test_fetch_url_passes_extra_headers(self):
        """fetch_url merges extra_headers and passes them to _curl_fetch."""
        from unittest.mock import patch
        import src.config
        import server

        src.config._CURL_CFFI_AVAILABLE = True

        with patch("src.fetch._curl_fetch", return_value=b"ok") as mock_cf:
            server.fetch_url(
                "https://example.com/rss",
                "application/rss+xml",
                extra_headers={"X-Custom": "value"},
            )
            called_headers = mock_cf.call_args[0][1]
            self.assertIn("X-Custom", called_headers)
            self.assertEqual(called_headers["X-Custom"], "value")
            self.assertEqual(called_headers["Accept"], "application/rss+xml")


if __name__ == "__main__":
    unittest.main()
