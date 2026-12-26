"""E2E frontend tests for What's Buzzing — Playwright (Python).

These tests start the Flask dev server in a background thread and use
Playwright's route interception to mock API responses so external HTTP
calls are never made.

Run with::

    python -m pytest tests/test_frontend.py -v

Or with unittest::

    python -m unittest tests/test_frontend.py -v
"""

import json
import os
import sys
import threading
import time
import unittest

# Ensure the project root is on sys.path so server.py can be imported.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Prevent the Flask app from importing real API keys during tests.
os.environ.setdefault("DEEPSEEK_API_KEY", "")
os.environ.setdefault("DEEPSEEK_BASE_URL", "")

import server  # noqa: E402  — Flask app factory

# ---------------------------------------------------------------------------
# Mock feed data (one source worth of cards)
# ---------------------------------------------------------------------------

MOCK_SOURCE_EVENT = {
    "type": "source",
    "key": "hn",
    "label": "Hacker News",
    "short": "HN",
    "accent": "#f0652f",
    "count": 3,
    "items": [
        {
            "id": "hn-1",
            "title": "Show HN: A New JavaScript Framework",
            "summary": "",
            "url": "https://example.com/hn1",
            "discussionUrl": "https://news.ycombinator.com/item?id=1",
            "publishedAt": "2026-07-01T10:00:00Z",
            "source": "hn",
            "author": "tptacek",
            "section": "科技",
            "score": 42,
            "comments": 15,
        },
        {
            "id": "hn-2",
            "title": "The Future of WebAssembly",
            "summary": "",
            "url": "https://example.com/hn2",
            "discussionUrl": "https://news.ycombinator.com/item?id=2",
            "publishedAt": "2026-07-01T09:00:00Z",
            "source": "hn",
            "author": "patio11",
            "score": 128,
            "comments": 67,
        },
        {
            "id": "hn-3",
            "title": "Rust in the Linux Kernel",
            "summary": "",
            "url": "https://example.com/hn3",
            "discussionUrl": "https://news.ycombinator.com/item?id=3",
            "publishedAt": "2026-07-01T08:00:00Z",
            "source": "hn",
            "author": "jrockway",
            "score": 256,
            "comments": 89,
        },
    ],
}

MOCK_DONE_EVENT = {
    "type": "done",
    "updatedAt": "2026-07-01T10:30:00Z",
    "errors": [],
}

MOCK_TRANSLATE_EVENT = {
    "type": "translate",
    "itemId": "hn-1",
    "field": "title",
    "translated": "展示 HN：一个新的 JavaScript 框架",
}


def _make_ndjson(*events):
    """Serialize events as NDJSON (one JSON object per line)."""
    return "\n".join(json.dumps(e, ensure_ascii=False) for e in events) + "\n"


def _mock_api_routes(page, sources, preview_image=None):
    """Intercept API calls so no real HTTP requests leave the test."""

    def handle_feed(route):
        body = _make_ndjson(*sources, MOCK_DONE_EVENT)
        route.fulfill(
            status=200,
            content_type="application/x-ndjson; charset=utf-8",
            body=body,
        )

    def handle_translate(route):
        body = _make_ndjson(MOCK_TRANSLATE_EVENT, {"type": "done"})
        route.fulfill(
            status=200,
            content_type="application/x-ndjson; charset=utf-8",
            body=body,
        )

    def handle_summary(route):
        meta = {
            "generatedAt": "2026-07-01T10:30:00Z",
            "itemCount": 3,
            "sourceCount": 1,
            "model": "deepseek-flash",
        }
        text = (
            "**今日概览**\n科技与财经的主线正在交织。[0]\n\n"
            "**深度分析**\n- 新技术发布背后的产业变化值得关注。[0]\n"
        )
        body = _make_ndjson(
            {"type": "start", "meta": meta},
            {"type": "chunk", "text": text},
            {"type": "done", "text": text, "sources": {}, "meta": meta},
        )
        route.fulfill(
            status=200,
            content_type="application/x-ndjson; charset=utf-8",
            body=body,
        )

    def handle_preview(route):
        route.fulfill(status=200, json={"text": "Mock preview"})

    def handle_preview_image(route):
        route.fulfill(status=200, json={"image": preview_image})

    page.route("**/api/feed**", handle_feed)
    page.route("**/api/translate**", handle_translate)
    page.route("**/api/summary**", handle_summary)
    page.route("**/api/preview**", handle_preview)
    page.route("**/api/preview-image**", handle_preview_image)


# ---------------------------------------------------------------------------
# Test server management
# ---------------------------------------------------------------------------

_server_thread = None
_server_port = 18765  # non-standard port to avoid clashes


def _start_server():
    """Start the Flask app in a background thread."""
    global _server_thread
    server.app.config["TESTING"] = True
    _server_thread = threading.Thread(
        target=server.app.run,
        kwargs={"host": "127.0.0.1", "port": _server_port, "debug": False, "use_reloader": False},
        daemon=True,
    )
    _server_thread.start()
    # Give the server a moment to bind.
    time.sleep(1.5)


# ---------------------------------------------------------------------------
# Test cases
# ---------------------------------------------------------------------------

class FrontendTests(unittest.TestCase):
    """Playwright E2E tests for the What's Buzzing frontend."""

    @classmethod
    def setUpClass(cls):
        """Start the test server once for all tests."""
        _start_server()

    def setUp(self):
        """Create a new browser context for each test."""
        # Import here so the module is importable even without playwright.
        from playwright.sync_api import sync_playwright

        self._pw = sync_playwright().start()
        self._browser = self._pw.chromium.launch(headless=True)
        self._context = self._browser.new_context(service_workers="block")
        self._page = self._context.new_page()

    def tearDown(self):
        self._context.close()
        self._browser.close()
        self._pw.stop()

    # -- helpers -----------------------------------------------------------

    def _go(self, *sources, preview_image=None):
        """Navigate to the app and mock API routes."""
        _mock_api_routes(self._page, sources or (MOCK_SOURCE_EVENT,), preview_image)
        self._page.goto(f"http://127.0.0.1:{_server_port}/", wait_until="networkidle")
        # Wait for feed skeleton to appear and then be replaced.
        self._page.wait_for_selector(".story", timeout=10000)

    # -- tests -------------------------------------------------------------

    def test_page_title(self):
        """Page title includes the app name."""
        self._go()
        title = self._page.title()
        self.assertIn("What's Buzzing", title)

    def test_blocked_storage_keeps_feed_interactive(self):
        page = self._page
        errors = []
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.add_init_script("""
            Storage.prototype.getItem = () => { throw new DOMException('Denied', 'SecurityError') };
            Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError') };
        """)
        self._go()
        for key in ("t", "a", "2", "1"):
            page.keyboard.press(key)
        self.assertTrue(page.locator("body.theme-dark.reading-large").count())
        self.assertEqual(page.locator(".story-hn").count(), 3)
        page.locator(".story-hn .title").first.evaluate(
            "link => {link.addEventListener('click', e => e.preventDefault()); link.click()}"
        )
        self.assertEqual(page.locator(".story-hn.read").count(), 1)
        self.assertFalse(errors)

    def test_reader_settings_prepaint_system_and_override(self):
        page = self._page
        page.set_viewport_size({"width": 320, "height": 720})
        page.emulate_media(color_scheme="dark", reduced_motion="reduce")
        # Inspect the boot theme with the entry module held back.
        _mock_api_routes(page, [MOCK_SOURCE_EVENT])
        entry = []
        page.route("**/js/app.js", lambda route: entry.append(route))
        page.goto(f"http://127.0.0.1:{_server_port}/", wait_until="commit")
        page.wait_for_selector("body.theme-dark", state="attached", timeout=3000)
        self.assertEqual(page.locator('meta[name="theme-color"]').get_attribute("content"), "#050911")
        page.unroute("**/js/app.js")
        for route in entry:
            route.continue_()
        page.wait_for_selector(".story-hn", state="attached", timeout=5000)
        page.emulate_media(color_scheme="light")
        page.wait_for_selector("body:not(.theme-dark)", state="attached")
        self.assertEqual(page.locator("#readerButton").count(), 0)
        self.assertEqual(page.locator("#readerSettings").count(), 0)
        page.keyboard.press("t")
        page.keyboard.press("a")
        self.assertTrue(page.locator("body.theme-dark.reading-large").count())
        page.reload()
        page.wait_for_selector(".story-hn", state="attached", timeout=5000)
        self.assertEqual(page.locator("body.theme-dark.reading-large").count(), 1)

    def test_translation_backoff_refresh_and_dedup(self):
        page = self._page
        source = dict(MOCK_SOURCE_EVENT, items=MOCK_SOURCE_EVENT["items"][:1],
                      fetchedAt=MOCK_DONE_EVENT["updatedAt"])
        _mock_api_routes(page, [source])
        calls = []

        def translate(route):
            calls.append(time.monotonic())
            if len(calls) == 1:
                route.fulfill(status=429, headers={"Retry-After": "1"}, json={})
            else:
                route.fulfill(body=_make_ndjson(MOCK_TRANSLATE_EVENT, {"type": "done"}))

        page.route("**/api/translate", translate)
        with page.expect_response("**/api/translate"):
            page.goto(f"http://127.0.0.1:{_server_port}/")
        page.keyboard.press("r")
        page.wait_for_selector('.story-hn .title[title]', state="attached", timeout=5000)
        self.assertGreaterEqual(calls[1] - calls[0], 0.95)
        source["fetchedAt"] = "2026-07-01T10:35:00Z"
        with page.expect_response("**/api/feed**"):
            page.keyboard.press("r")
        page.wait_for_timeout(750)
        self.assertEqual(len(calls), 2)
        self.assertEqual(page.locator(".story-hn .title").text_content(), MOCK_TRANSLATE_EVENT["translated"])

    def test_preview_concurrency_and_layout_stability(self):
        page = self._page
        page.set_viewport_size({"width": 393, "height": 850})
        items = [{"source": "zhihu", "id": str(i), "title": f"热点话题 {i}",
                  "url": f"https://example.com/{i}"} for i in range(10)]
        _mock_api_routes(page, [{"type": "source", "key": "zhihu", "items": items}])
        held = []
        def hold_preview(route):
            held.append(route)

        page.route("**/api/preview-image**", hold_preview)
        page.goto(f"http://127.0.0.1:{_server_port}/")
        page.wait_for_selector(".story-zhihu")
        page.wait_for_timeout(600)
        self.assertEqual(len(held), 4)
        page.unroute("**/api/preview-image**", hold_preview)
        for route in held:
            route.fulfill(json={"image": f"http://127.0.0.1:{_server_port}/favicon.svg"})
        page.wait_for_function("document.querySelectorAll('.story img.is-loaded').length === 4",
                               timeout=4000)
        page.wait_for_timeout(450)
        self.assertEqual(page.locator(".media.preview").count(), 0)
        for i in range(4):
            card = page.locator(".story-zhihu").nth(i)
            story = card.bounding_box()
            media = card.locator(".media").bounding_box()
            title = card.locator(".title").bounding_box()
            self.assertAlmostEqual(media["width"], story["width"] - 2, delta=3)
            self.assertLess(media["y"], title["y"])
            self.assertGreaterEqual(title["y"], media["y"] + media["height"] - 1)
            self.assertAlmostEqual(media["height"] / media["width"], 9 / 16, delta=0.04)

    def test_scroll_batches_visible_translations(self):
        page = self._page
        page.emulate_media(reduced_motion="reduce")
        page.set_viewport_size({"width": 1440, "height": 600})
        items = [{"source": "hn", "id": f"row-{i}", "title": f"Story number {i}",
                  "url": f"https://news.google.com/{i}"} for i in range(20)]
        batches = []

        def record(request):
            if request.url.endswith("/api/translate"):
                batches.append([row["id"] for row in request.post_data_json["items"]])

        page.on("request", record)
        self._go(dict(MOCK_SOURCE_EVENT, items=items, count=len(items)))
        self.assertEqual(len(batches), 1)
        column = page.locator("#source-hn .column-list")
        for _ in range(4):
            column.evaluate("el => el.scrollTop += 100")
            page.wait_for_timeout(50)
        page.wait_for_timeout(650)
        self.assertEqual(len(batches), 2)
        self.assertGreater(len(batches[1]), 1)
        self.assertFalse(set(batches[0]) & set(batches[1]))

    def test_summary_uses_first_eligible_source_and_isolates_keys(self):
        page = self._page
        page.emulate_media(reduced_motion="reduce")
        page.add_init_script("""
            const original = window.fetch;
            window.fetch = (url, opts) => {
                if (!url.startsWith('/api/feed')) return original(url, opts);
                return Promise.resolve(new Response(new ReadableStream({start(c) {
                    window.emit = obj => c.enqueue(new TextEncoder().encode(JSON.stringify(obj) + '\\n'));
                }})));
            };
        """)
        _mock_api_routes(page, [])
        page.goto(f"http://127.0.0.1:{_server_port}/")
        page.evaluate("s => window.emit(s)", {"type": "source", "key": "zhihu", "items": [
            {"source": "zhihu", "id": "z", "title": "热榜", "url": "https://example.com/z"}
        ]})
        page.wait_for_selector(".story-zhihu")
        page.keyboard.press("j")
        page.keyboard.press("s")
        page.wait_for_selector(".summary-overlay", timeout=3000)
        page.keyboard.press("Escape")
        # Hiding the preview leaves the background request queued for the first eligible news.
        self.assertEqual(page.locator("#summaryButton").get_attribute("aria-busy"), "true")
        with page.expect_request("**/api/summary", timeout=3000) as req:
            page.evaluate("s => window.emit(s)", MOCK_SOURCE_EVENT)
        self.assertEqual({i["source"] for i in req.value.post_data_json["items"]}, {"hn"})
        page.keyboard.press("s")
        page.wait_for_selector(".summary-overview")
        self.assertEqual(page.locator("#feed").get_attribute("aria-busy"), "true")
        self.assertTrue(page.locator("main").evaluate("el => el.inert"))
        page.evaluate("""() => {
            window.clicks = 0;
            document.querySelector('.story.selected .title').onclick = e => { e.preventDefault(); clicks++; };
        }""")
        for key in ("Enter", "j", "4", "Tab", "Tab"):
            page.keyboard.press(key)
        self.assertEqual(page.evaluate("clicks"), 0)
        self.assertEqual(page.locator(".story.selected").get_attribute("data-item-id"), "z")
        self.assertTrue(page.evaluate("!!document.activeElement.closest('.summary-overlay')"))
        page.evaluate("s => window.emit(s)", {"type": "source", "key": "bbc", "items": [
            {"source": "bbc", "id": "b", "title": "New story"}
        ]})
        page.evaluate("s => window.emit(s)", MOCK_DONE_EVENT)
        with page.expect_request("**/api/summary", timeout=3000) as update:
            page.locator(".update-brief").click(timeout=3000)
        self.assertEqual(len(update.value.post_data_json["items"]), 4)
        page.keyboard.press("Escape")
        self.assertFalse(page.locator("main").evaluate("el => el.inert"))

    def test_resize_remeasures_summaries_and_selection_clears_dock(self):
        page = self._page
        page.emulate_media(reduced_motion="reduce")
        page.set_viewport_size({"width": 520, "height": 820})
        items = [{"source": "zhihu", "id": str(i), "title": f"热榜第 {i} 条"} for i in range(20)]
        items[0]["summary"] = "这是一段用于测试的新闻摘要内容，" * 4
        self._go({"type": "source", "key": "zhihu", "items": items})
        toggle = page.locator(".story-zhihu .expand-toggle")
        self.assertEqual(toggle.count(), 0)
        page.set_viewport_size({"width": 320, "height": 820})
        toggle.wait_for(state="visible", timeout=3000)
        for _ in range(16):
            page.keyboard.press("j")
            rect = page.locator(".story.selected").bounding_box()
            self.assertLessEqual(rect["y"] + rect["height"], page.locator("#categoryTabs").bounding_box()["y"])
        page.set_viewport_size({"width": 520, "height": 820})
        page.keyboard.press("g")
        page.keyboard.press("g")
        toggle.wait_for(state="detached", timeout=3000)

    def test_category_tabs_rendered(self):
        """All 5 category tabs are present."""
        self._go()
        tabs = self._page.locator(".category-tab")
        self.assertGreaterEqual(tabs.count(), 5)

    def test_feed_columns_after_loading(self):
        """Cards appear after the mocked feed loads."""
        self._go()
        cards = self._page.locator(".story")
        self.assertGreaterEqual(cards.count(), 1)

    def test_fast_feed_initializes_translation_and_expand(self):
        """Source and done in the same chunk must observe cards, not skeletons."""
        item = {
            "id": "zhihu-1", "source": "zhihu", "title": "长摘要",
            "summary": "这个摘要需要超过两行才能显示展开按钮。" * 12,
        }
        self._go(MOCK_SOURCE_EVENT, {"type": "source", "key": "zhihu", "items": [item]})
        page = self._page
        title = page.locator('.story[data-item-id="hn-1"] .title')
        page.wait_for_selector('.story-hn .title[title]', timeout=3000)
        self.assertEqual(title.text_content(), MOCK_TRANSLATE_EVENT["translated"])
        self.assertEqual(title.get_attribute("title"), MOCK_SOURCE_EVENT["items"][0]["title"])
        toggle = page.locator(".story-zhihu .expand-toggle")
        toggle.click(timeout=3000)
        self.assertEqual(toggle.get_attribute("aria-expanded"), "true")
        toggle.click()
        self.assertEqual(toggle.get_attribute("aria-expanded"), "false")
        page.keyboard.press("/")
        for query in ("新的", "Show HN"):
            page.locator("#searchInput").fill(query)
            self.assertTrue(title.is_visible())
            self.assertEqual(page.locator("#searchCount").text_content(), "1 / 4 篇")
        page.keyboard.press("Escape")
        self.assertEqual(page.locator(".story.hidden-by-search").count(), 0)

    def test_unchanged_refresh_preserves_card_and_briefing_original(self):
        """Reuse a cached source while keeping the briefing in original feed order."""
        source = dict(MOCK_SOURCE_EVENT, fetchedAt=MOCK_DONE_EVENT["updatedAt"])
        page = self._page
        self._go(source)
        first = page.wait_for_selector('.story-hn .title[title]', timeout=3000)
        with page.expect_response("**/api/feed**"):
            page.keyboard.press("r")
        page.wait_for_selector('#feed[aria-busy="false"]')
        self.assertTrue(first.evaluate("node => node.isConnected"))
        self.assertEqual(first.text_content(), MOCK_TRANSLATE_EVENT["translated"])
        with page.expect_request("**/api/summary") as summary:
            page.locator("#summaryButton").click()
        titles = [item["title"] for item in summary.value.post_data_json["items"]]
        self.assertEqual(titles, [item["title"] for item in source["items"]])

    def test_shared_lazy_preview(self):
        """Duplicate URLs in visible columns share one preview and both reveal it."""
        requests = []
        self._page.on("request", lambda req: requests.append(req.url))
        url = "https://example.com/shared"
        sources = [
            {"type": "source", "key": key, "items": [
                {"source": key, "id": key + "-1", "title": "共享预览", "url": url}
            ]}
            for key in ("zhihu", "linux_do_top")
        ]
        self._go(*sources, preview_image=f"http://127.0.0.1:{_server_port}/favicon.svg")
        self._page.wait_for_function(
            """() => {
                const images = [...document.querySelectorAll('.story img.is-loaded')];
                return images.length === 2 && images.every(img =>
                    img.clientHeight > 0 && img.parentElement.clientHeight === img.clientHeight
                );
            }""", timeout=5000,
        )
        self.assertEqual(sum("/api/preview-image?" in req for req in requests), 1)

    def test_column_masthead_identity(self):
        """Each column shows its brand mark, tagline and persona."""
        self._go()
        column = self._page.locator('.column[data-source="hn"]')
        self.assertEqual(column.get_attribute("data-persona"), "tech")
        self.assertEqual(column.locator(".column-mark").text_content(), "Y")
        self.assertEqual(column.locator(".column-tagline").text_content(), "技术圈的风向标")
        self.assertEqual(column.locator(".column-count").count(), 0)

    def test_card_kicker_byline(self):
        """Cards surface real feed metadata (byline) instead of rank numerals."""
        self._go()
        kickers = self._page.locator('.column[data-source="hn"] .story .card-kicker')
        self.assertEqual(kickers.count(), 3)
        self.assertEqual(kickers.first.locator(".kicker-section").text_content(), "科技")
        self.assertEqual(kickers.first.locator(".kicker-author").text_content(), "tptacek")
        self.assertEqual(self._page.locator(".rank-badge").count(), 0)

    def test_category_switch(self):
        """Clicking a different tab changes active state."""
        self._go()
        # 综合 tab should not be active initially (热点 is)
        general_tab = self._page.locator(".category-tab").nth(1)
        self.assertFalse("active" in (general_tab.get_attribute("class") or ""))
        general_tab.click()
        self._page.wait_for_timeout(300)
        self.assertTrue("active" in (general_tab.get_attribute("class") or ""))

    def test_keyboard_navigation_j_k(self):
        """j/k keys move selection between cards."""
        self._go()
        # Wait a bit for layout to settle
        self._page.wait_for_timeout(500)
        # Verify column bounding rects are reasonable
        col_info = self._page.evaluate("""() => {
            const cols = [...document.querySelectorAll('.column')];
            return cols.map(c => ({
                source: c.dataset.source,
                rect: c.getBoundingClientRect()
            }));
        }""")
        # Dispatch j keydown via Playwright (should trigger handleVimKey)
        self._page.keyboard.press("j")
        self._page.wait_for_timeout(500)
        selected = self._page.locator(".story.selected")
        self.assertEqual(selected.count(), 1, f"j key failed. Columns: {col_info}")

    def test_keyboard_number_keys_switch_groups(self):
        """Pressing 2 switches to the 综合 group."""
        self._go()
        self._page.keyboard.press("2")
        self._page.wait_for_timeout(300)
        active_tab = self._page.locator(".category-tab.active")
        self.assertIn("综合", active_tab.text_content() or "")

    def test_theme_toggle(self):
        """The T shortcut toggles the theme."""
        self._go()
        body = self._page.locator("body")
        self.assertFalse("theme-dark" in (body.get_attribute("class") or ""))
        self._page.keyboard.press("t")
        self._page.wait_for_timeout(200)
        self.assertTrue("theme-dark" in (body.get_attribute("class") or ""))
        self._page.keyboard.press("t")
        self._page.wait_for_timeout(200)
        self.assertNotIn("theme-dark", body.get_attribute("class") or "")

    def test_help_modal(self):
        """Pressing ? shows the keyboard help overlay."""
        self._go()
        self._page.keyboard.press("?")
        self._page.wait_for_timeout(300)
        help_modal = self._page.locator(".kbd-help")
        self.assertTrue(help_modal.is_visible())

    def test_dock_nav_and_responsive_layout(self):
        """The header is gone; a floating dock carries navigation at all sizes."""
        self._go()
        self.assertEqual(self._page.locator(".topbar").count(), 0)
        self.assertTrue(self._page.locator(".summary-fab").is_visible())
        self.assertTrue(self._page.locator(".category-glider").count())

        tabs = self._page.locator("#categoryTabs")
        for width in (320, 393, 768, 900, 901, 1440, 1920):
            with self.subTest(width=width):
                self._page.set_viewport_size({"width": width, "height": 800})
                self._page.wait_for_timeout(120)
                tb = tabs.bounding_box()
                self.assertIsNotNone(tb)
                self.assertLessEqual(tb["x"] + tb["width"], width + 1)
                self.assertGreater(tb["y"], 800 - 180)
                if width <= 600:
                    self.assertGreaterEqual(tb["width"], width - 30)

    def test_dock_drag_switch(self):
        """Dragging the glass dock horizontally switches categories on release."""
        self._go()
        tabs = self._page.locator(".category-tab")
        first = tabs.nth(0).bounding_box()
        target = tabs.nth(3).bounding_box()
        self.assertIsNotNone(first)
        self.assertIsNotNone(target)
        y = first["y"] + first["height"] / 2
        self._page.mouse.move(first["x"] + first["width"] / 2, y)
        self._page.mouse.down()
        self._page.mouse.move(target["x"] + target["width"] / 2, y, steps=16)
        self._page.mouse.up()
        self._page.wait_for_timeout(600)
        active = self._page.locator(".category-tab.active").text_content() or ""
        self.assertIn("科技", active)

    def test_dock_alignment_and_glass_fallbacks(self):
        """The lens follows the selected grid cell without a resize animation."""
        page = self._page
        page.emulate_media(reduced_motion="reduce", contrast="more")
        self._go()
        for selector in (".story", ".column", ".category-track", "#searchButton", "#summaryButton"):
            blur = page.locator(selector).first.evaluate("el => getComputedStyle(el).backdropFilter")
            self.assertEqual(blur, "none")
        page.keyboard.press("5")
        glider = page.locator(".category-glider")
        self.assertEqual(glider.evaluate("el => getComputedStyle(el).transitionDuration"), "0s")
        for width in (320, 393, 600, 601, 1200):
            with self.subTest(width=width):
                page.set_viewport_size({"width": width, "height": 800})
                target = page.locator('.category-tab[data-group="sports"]').bounding_box()
                box = glider.bounding_box()
                for prop in ("x", "y", "width", "height"):
                    self.assertAlmostEqual(box[prop], target[prop], delta=1)
                brief = page.locator("#summaryButton").bounding_box()
                self.assertGreater(brief["x"], target["x"] + target["width"])
                if width <= 600:
                    self.assertAlmostEqual(brief["y"], target["y"], delta=2)

    def test_glass_lens_shared_context_and_cleanup(self):
        """Holding a choice opens a lens. Reopening panels reuses the renderer."""
        page = self._page
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script("""
            window.glContexts = new Set();
            const context = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function(type, ...rest) {
                const ctx = context.call(this, type, ...rest);
                if (type === 'webgl2') window.glContexts.add(ctx);
                return ctx;
            };
        """)
        self._go()
        page.wait_for_function("glContexts.size > 0", timeout=5000)
        if page.evaluate("glContexts.has(null)"):
            self.skipTest("WebGL2 unavailable in this browser")
        page.wait_for_selector("#searchButton[data-glass-ready]", timeout=5000)
        page.wait_for_selector(".category-track[data-glass-ready] > canvas", timeout=5000)
        # Switching input devices should only replace the outer glass layer.
        cdp = self._context.new_cdp_session(page)
        cdp.send("Emulation.setTouchEmulationEnabled", {"enabled": True})
        track = page.locator(".category-track")
        page.wait_for_selector(".category-track > canvas", state="detached", timeout=5000)
        self.assertIn("blur(18px)", track.evaluate("e => getComputedStyle(e).backdropFilter"))
        self.assertEqual(page.locator(".category-options > canvas").count(), 1)
        cdp.send("Emulation.setTouchEmulationEnabled", {"enabled": False})
        page.wait_for_selector(".category-track[data-glass-ready] > canvas", timeout=5000)
        self.assertEqual(page.locator(".category-track > canvas").count(), 1)
        tabs = page.locator(".category-tab")
        first = tabs.first.bounding_box()
        page.mouse.move(first["x"] + first["width"] / 2, first["y"] + first["height"] / 2)
        page.mouse.down()
        page.wait_for_selector(".category-options[data-glass-moving] > canvas", timeout=5000)
        self.assertEqual(page.locator(".category-glider").evaluate("e => getComputedStyle(e).opacity"), "0")
        page.mouse.move(first["x"] + first["width"] * 2, first["y"] + first["height"] / 2)
        page.evaluate("window.dispatchEvent(new Event('blur'))")
        page.wait_for_selector(".category-options:not(.is-dragging):not([data-glass-moving])", timeout=5000)
        page.mouse.up()
        self.assertEqual(tabs.first.get_attribute("aria-checked"), "true")
        count = page.locator("canvas").count()
        for key in ("s", "Escape", "s", "Escape", "?"):
            page.keyboard.press(key)
        page.wait_for_selector(".kbd-card[data-glass-ready]", timeout=5000)
        page.keyboard.press("Escape")
        page.wait_for_selector("[role=dialog]", state="detached", timeout=5000)
        self.assertEqual(page.locator("canvas").count(), count)
        self.assertEqual(page.evaluate("glContexts.size"), 1)
        page.emulate_media(contrast="more")
        page.wait_for_selector("[data-glass-host]", state="detached", timeout=3000)
        self.assertEqual(page.locator("canvas").count(), 0)
        page.emulate_media(contrast="no-preference")
        page.wait_for_selector("#searchButton[data-glass-ready]", timeout=5000)
        self.assertEqual(page.evaluate("glContexts.size"), 1)
        self.assertFalse(errors)

    def test_glass_fallback_without_webgl(self):
        """An unavailable GPU leaves keyboard, drag and dialog behaviour intact."""
        page = self._page
        page.add_init_script("""
            const context = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function(type, ...rest) {
                return type === 'webgl2' ? null : context.call(this, type, ...rest);
            };
        """)
        self._go()
        self.assertEqual(page.locator("canvas").count(), 0)
        tabs = page.locator(".category-tab")
        self.assertEqual(page.locator('.category-tab[tabindex="0"]').count(), 1)
        tabs.first.focus()
        for key, expected in (("ArrowLeft", "sports"), ("ArrowRight", "hot"), ("End", "sports"), ("Home", "hot")):
            page.keyboard.press(key)
            active = page.locator('.category-tab:focus[aria-checked="true"]')
            self.assertEqual(active.get_attribute("data-group"), expected)
        tabs.first.drag_to(tabs.nth(2))
        self.assertEqual(page.locator(".category-tab.active").get_attribute("data-group"), "business")
        page.locator("#summaryButton").click()
        page.wait_for_selector("#summaryButton.summary-done", timeout=5000)
        page.locator("#summaryButton").click()
        page.wait_for_selector(".summary-card")
        page.keyboard.press("Escape")
        page.wait_for_selector(".summary-overlay", state="detached")
        self.assertEqual(page.evaluate("document.activeElement.id"), "summaryButton")

    def test_search_droplet_and_mobile_layout(self):
        """The clear action keeps the input focused and leaves cancel separate."""
        page = self._page
        page.set_viewport_size({"width": 320, "height": 720})
        self._go()
        page.locator("#searchButton").click()
        field = page.locator("#searchInput")
        reset = page.locator("#searchReset")
        self.assertTrue(reset.is_hidden())
        field.fill("WebAssembly")
        self.assertTrue(reset.is_visible())
        self.assertEqual(page.locator(".story:not(.hidden-by-search)").count(), 1)
        self.assertLess(reset.bounding_box()["x"] + reset.bounding_box()["width"],
                        page.locator("#searchClose").bounding_box()["x"])
        reset.click()
        self.assertEqual(field.input_value(), "")
        self.assertEqual(page.evaluate("document.activeElement.id"), "searchInput")
        reset.wait_for(state="hidden")
        self.assertEqual(page.locator(".story:not(.hidden-by-search)").count(), 3)
        page.locator("#searchClose").click()
        self.assertTrue(field.is_hidden())
        self.assertEqual(page.locator("#searchButton").get_attribute("aria-expanded"), "false")

    def test_search_filter(self):
        """Search filters cards by title."""
        self._go()
        # Open search with / key
        self._page.keyboard.press("/")
        self._page.wait_for_timeout(200)
        # Type a query
        search_input = self._page.locator("#searchInput")
        search_input.fill("WebAssembly")
        self._page.wait_for_timeout(300)
        # Only matching cards should be visible
        visible_cards = self._page.locator(".story:not(.hidden-by-search)")
        count = visible_cards.count()
        # At least one card should match (the WebAssembly one)
        self.assertGreaterEqual(count, 1)
        # Check search count is shown
        search_count = self._page.locator("#searchCount")
        self.assertFalse(search_count.is_hidden())
        self._page.keyboard.press("Escape")
        self.assertTrue(search_input.is_hidden())

    def test_last_updated_display(self):
        """After feed loads, the timestamp is populated for assistive tech."""
        self._go()
        self._page.wait_for_function(
            "() => (document.querySelector('#lastUpdated')?.textContent || '').includes('更新于')",
            timeout=10000,
        )
        text = self._page.locator("#lastUpdated").text_content() or ""
        self.assertIn("更新于", text)

    def test_summary_stream_updates_ring_before_opening(self):
        """A second click joins the background stream and shares its progress."""
        page = self._page
        page.add_init_script("""
            const original = window.fetch.bind(window);
            window.briefRequests = 0;
            window.fetch = (url, opts) => {
                if (url !== "/api/summary") return original(url, opts);
                window.briefRequests++;
                return Promise.resolve(new Response(new ReadableStream({start(c) {
                    window.emitBrief = obj => c.enqueue(new TextEncoder().encode(JSON.stringify(obj) + '\\n'));
                }})));
            };
        """)
        self._go()
        button = page.locator("#summaryButton")
        progress_js = "Number(document.querySelector('#summaryButton').style.getPropertyValue('--summary-progress'))"
        self.assertEqual(page.evaluate(progress_js), 0)
        button.click()
        page.evaluate("emitBrief({type:'chunk', text:'**深度分析**'})")
        page.wait_for_function(f"() => {progress_js} > 8", timeout=3000)
        self.assertFalse(page.locator("main").evaluate("el => el.inert"))
        self.assertEqual(page.locator(".summary-overlay").count(), 0)
        button.click()
        progress = page.locator(".summary-progress").get_attribute("aria-valuenow")
        self.assertEqual(int(progress), page.evaluate(progress_js))
        page.keyboard.press("Escape")
        page.evaluate("emitBrief({type:'done', text:'**深度分析**\\n内容'})")
        page.wait_for_selector("#summaryButton.summary-done", timeout=3000)
        self.assertEqual(page.evaluate("briefRequests"), 1)
        self.assertEqual(page.evaluate(progress_js), 100)
        self.assertFalse(page.locator(".summary-ring").evaluate("e => Number(getComputedStyle(e).opacity)"))

    def test_summary_first_click_quiet_then_opens_card(self):
        """The first click only starts generation with a ring; the card opens once the brief is ready."""
        self._page.add_init_script("""
            const originalFetch = window.fetch.bind(window);
            const waitForSummary = new Promise((resolve) => { window.releaseSummary = resolve; });
            window.fetch = async (url, options) => {
                if (url === "/api/summary") await waitForSummary;
                return originalFetch(url, options);
            };
        """)
        self._go()
        self._page.locator("#summaryButton").click()
        self._page.wait_for_selector("#summaryButton.summary-loading", timeout=5000)
        self.assertEqual(self._page.locator(".summary-overlay").count(), 0)
        self.assertEqual(self._page.locator("#summaryButton").get_attribute("aria-expanded"), "false")
        self.assertEqual(self._page.locator(".summary-button-label").text_content(), "生成中…")
        ring = self._page.locator(".summary-ring")
        self.assertEqual(ring.evaluate("el => getComputedStyle(el).opacity"), "1")
        self._page.evaluate("window.releaseSummary()")
        self._page.wait_for_selector("#summaryButton.summary-done", timeout=10000)
        self.assertEqual(self._page.locator(".summary-overlay").count(), 0)
        self._page.locator("#summaryButton").click()
        self._page.wait_for_selector(".summary-overview", timeout=5000)
        self.assertEqual(self._page.locator("#summaryButton").get_attribute("aria-expanded"), "true")
        self.assertTrue(self._page.locator(".summary-deep").is_visible())
        meta = self._page.locator(".summary-meta").first.text_content() or ""
        self.assertIn("基于 3 条新闻", meta)
        self.assertIn("1 个来源", meta)
        self.assertEqual(self._page.locator(".summary-card-body nav").count(), 0)
        self.assertEqual(
            self._page.locator(".summary-section h3").all_text_contents(),
            ["今日概览", "深度分析"],
        )
        # Centered floating window, not fullscreen: margins on every side.
        card = self._page.locator(".summary-card").bounding_box()
        viewport = self._page.viewport_size
        self.assertLess(card["width"], viewport["width"] - 16)
        self.assertLess(card["height"], viewport["height"] - 16)
        self.assertGreater(card["x"], 0)
        self.assertGreater(card["y"], 0)
        # The header only carries the centered title, no action buttons.
        self.assertEqual(self._page.locator(".summary-card-header button").count(), 0)
        self.assertEqual(
            self._page.locator(".summary-title").text_content(), "AI 要闻简报"
        )
        # Escape closes with an exit animation, then the overlay is removed.
        self._page.keyboard.press("Escape")
        self._page.wait_for_selector(".summary-overlay", state="detached", timeout=3000)
        self.assertEqual(self._page.locator("#summaryButton").get_attribute("aria-expanded"), "false")


if __name__ == "__main__":
    unittest.main()
