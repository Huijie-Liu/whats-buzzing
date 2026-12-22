"""Source configurations, constants, and shared data used across modules."""

import os
from pathlib import Path

# ── Optional dependencies (imported once, shared everywhere) ───────────
try:
    import curl_cffi
    from curl_cffi import CurlFollow
    _CURL_CFFI_AVAILABLE = True
except ImportError:
    curl_cffi = None
    CurlFollow = None
    _CURL_CFFI_AVAILABLE = False

ROOT = Path(__file__).resolve().parent.parent
PUBLIC_DIR = ROOT / "public"
HOST = "127.0.0.1"
PORT = int(os.environ.get("PORT", "8765"))
CACHE_SECONDS = 180

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

REQUEST_HEADERS = {
    "User-Agent": USER_AGENT,
    "Accept-Language": "en-US,en;q=0.9",
}

# XML namespaces used by feed parsers
NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "dc": "http://purl.org/dc/elements/1.1/",
    "discourse": "http://www.discourse.org/",
    "image": "http://www.google.com/schemas/sitemap-image/1.1",
    "media": "http://search.yahoo.com/mrss/",
    "news": "http://www.google.com/schemas/sitemap-news/0.9",
    "sm": "http://www.sitemaps.org/schemas/sitemap/0.9",
}

# ---------------------------------------------------------------------------
# Source definitions
# ---------------------------------------------------------------------------

SOURCES = {
    "hn": {
        "label": "Hacker News",
        "short": "HN",
        "kind": "hn",
        "home": "https://news.ycombinator.com/",
        "accent": "#f0652f",
        "category": "hot",
        "story_limit": 20,
    },
    "economist": {
        "label": "经济学人",
        "short": "Economist",
        "kind": "rss",
        "home": "https://www.economist.com/latest",
        "accent": "#d71920",
        "category": "business",
        "story_limit": 20,
        "feeds": ["https://www.economist.com/latest/rss.xml"],
    },
    # Reuters 官方 sitemap/文章页对服务器 IP 一律 401（Cloudflare）。
    # Reuters 的 Bing News RSS 从 2026-12-05 起停止更新（查询结果一直停在 12/5），
    # 因此改回 Google News 的站内搜索 RSS；它的 site: 查询仍只返回 Reuters 稿件。
    # 注意：Google News 的链接是跳转链接，且 RSS 不带缩略图；先保证更新。
    "reuters": {
        "label": "路透社",
        "short": "Reuters",
        "kind": "google_rss",
        "home": "https://www.reuters.com/",
        "accent": "#ff8000",
        "category": "general",
        "story_limit": 20,
        "skip_google_images": True,
        "feeds": [
            "https://news.google.com/rss/search?q=site%3Areuters.com%2Fworld&hl=en-US&gl=US&ceid=US%3Aen",
            "https://news.google.com/rss/search?q=site%3Areuters.com%2Fbusiness&hl=en-US&gl=US&ceid=US%3Aen",
            "https://news.google.com/rss/search?q=site%3Areuters.com%2Ftechnology&hl=en-US&gl=US&ceid=US%3Aen",
            "https://news.google.com/rss/search?q=site%3Areuters.com%2Flegal&hl=en-US&gl=US&ceid=US%3Aen",
            "https://news.google.com/rss/search?q=site%3Areuters.com%2Fmarkets&hl=en-US&gl=US&ceid=US%3Aen",
        ],
        "feed_sections": {
            "https://news.google.com/rss/search?q=site%3Areuters.com%2Fworld&hl=en-US&gl=US&ceid=US%3Aen": "国际",
            "https://news.google.com/rss/search?q=site%3Areuters.com%2Fbusiness&hl=en-US&gl=US&ceid=US%3Aen": "商业",
            "https://news.google.com/rss/search?q=site%3Areuters.com%2Ftechnology&hl=en-US&gl=US&ceid=US%3Aen": "科技",
            "https://news.google.com/rss/search?q=site%3Areuters.com%2Flegal&hl=en-US&gl=US&ceid=US%3Aen": "法律",
            "https://news.google.com/rss/search?q=site%3Areuters.com%2Fmarkets&hl=en-US&gl=US&ceid=US%3Aen": "市场",
        },
    },
    "bloomberg": {
        "label": "彭博社",
        "short": "Bloomberg",
        "kind": "rss",
        "home": "https://www.bloomberg.com/",
        "accent": "#0068ff",
        "category": "business",
        "story_limit": 20,
        "feeds": [
            "https://feeds.bloomberg.com/markets/news.rss",
            "https://feeds.bloomberg.com/economics/news.rss",
            "https://feeds.bloomberg.com/technology/news.rss",
            "https://feeds.bloomberg.com/politics/news.rss",
            "https://feeds.bloomberg.com/industries/news.rss",
            "https://feeds.bloomberg.com/wealth/news.rss",
            "https://feeds.bloomberg.com/green/news.rss",
            "https://feeds.bloomberg.com/businessweek/news.rss",
            "https://feeds.bloomberg.com/pursuits/news.rss",
        ],
        "feed_sections": {
            "https://feeds.bloomberg.com/markets/news.rss": "市场",
            "https://feeds.bloomberg.com/economics/news.rss": "经济",
            "https://feeds.bloomberg.com/technology/news.rss": "科技",
            "https://feeds.bloomberg.com/politics/news.rss": "政治",
            "https://feeds.bloomberg.com/industries/news.rss": "产业",
            "https://feeds.bloomberg.com/wealth/news.rss": "财富",
            "https://feeds.bloomberg.com/green/news.rss": "绿色",
            "https://feeds.bloomberg.com/businessweek/news.rss": "商业周刊",
            "https://feeds.bloomberg.com/pursuits/news.rss": "生活",
        },
    },
    "cls": {
        "label": "财联社",
        "short": "财联社",
        "kind": "cls",
        "home": "https://www.cls.cn/telegraph",
        "accent": "#d92c38",
        "category": "business",
        "story_limit": 20,
    },
    "cls_hot": {
        "label": "财联社热榜",
        "short": "财联社热榜",
        "kind": "cls_hot",
        "home": "https://www.cls.cn/",
        "accent": "#d92c38",
        "category": "hot",
        "story_limit": 20,
    },
    "guardian": {
        "label": "卫报",
        "short": "Guardian",
        "kind": "rss",
        "home": "https://www.theguardian.com/",
        "accent": "#052962",
        "category": "general",
        "story_limit": 20,
        "feeds": [
            "https://www.theguardian.com/world/rss",
            "https://www.theguardian.com/us-news/rss",
            "https://www.theguardian.com/uk-news/rss",
            "https://www.theguardian.com/business/rss",
            "https://www.theguardian.com/technology/rss",
            "https://www.theguardian.com/politics/rss",
        ],
        "feed_sections": {
            "https://www.theguardian.com/world/rss": "国际",
            "https://www.theguardian.com/us-news/rss": "美国",
            "https://www.theguardian.com/uk-news/rss": "英国",
            "https://www.theguardian.com/business/rss": "商业",
            "https://www.theguardian.com/technology/rss": "科技",
            "https://www.theguardian.com/politics/rss": "政治",
        },
    },
    "bbc": {
        "label": "BBC",
        "short": "BBC",
        "kind": "rss",
        "home": "https://www.bbc.com/news",
        "accent": "#b80000",
        "category": "general",
        "story_limit": 20,
        "feeds": [
            "https://feeds.bbci.co.uk/news/world/rss.xml",
            "https://feeds.bbci.co.uk/news/uk/rss.xml",
            "https://feeds.bbci.co.uk/news/business/rss.xml",
            "https://feeds.bbci.co.uk/news/technology/rss.xml",
            "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml",
            "https://feeds.bbci.co.uk/news/politics/rss.xml",
        ],
        "feed_sections": {
            "https://feeds.bbci.co.uk/news/world/rss.xml": "国际",
            "https://feeds.bbci.co.uk/news/uk/rss.xml": "英国",
            "https://feeds.bbci.co.uk/news/business/rss.xml": "商业",
            "https://feeds.bbci.co.uk/news/technology/rss.xml": "科技",
            "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml": "科学",
            "https://feeds.bbci.co.uk/news/politics/rss.xml": "政治",
        },
    },
    "verge": {
        "label": "The Verge",
        "short": "Verge",
        "kind": "atom",
        "home": "https://www.theverge.com/",
        "accent": "#e2127a",
        "category": "tech",
        "story_limit": 20,
        "feeds": ["https://www.theverge.com/rss/index.xml"],
    },
    "google_zh": {
        "label": "Google News 中国",
        "short": "Google 中国",
        "kind": "google_rss",
        "home": "https://news.google.com/topstories?hl=zh-CN&gl=CN&ceid=CN:zh-Hans",
        "accent": "#34a853",
        "category": "hot",
        "story_limit": 20,
        "feeds": [
            "https://news.google.com/rss?hl=zh-CN&gl=CN&ceid=CN:zh-Hans",
            "https://news.google.com/rss/headlines/section/topic/WORLD?hl=zh-CN&gl=CN&ceid=CN:zh-Hans",
            "https://news.google.com/rss/headlines/section/topic/NATION?hl=zh-CN&gl=CN&ceid=CN:zh-Hans",
            "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=zh-CN&gl=CN&ceid=CN:zh-Hans",
            "https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=zh-CN&gl=CN&ceid=CN:zh-Hans",
            "https://news.google.com/rss/headlines/section/topic/SCIENCE?hl=zh-CN&gl=CN&ceid=CN:zh-Hans",
            "https://news.google.com/rss/headlines/section/topic/HEALTH?hl=zh-CN&gl=CN&ceid=CN:zh-Hans",
        ],
        "feed_sections": {
            "https://news.google.com/rss?hl=zh-CN&gl=CN&ceid=CN:zh-Hans": "头条",
            "https://news.google.com/rss/headlines/section/topic/WORLD?hl=zh-CN&gl=CN&ceid=CN:zh-Hans": "国际",
            "https://news.google.com/rss/headlines/section/topic/NATION?hl=zh-CN&gl=CN&ceid=CN:zh-Hans": "中国",
            "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=zh-CN&gl=CN&ceid=CN:zh-Hans": "商业",
            "https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=zh-CN&gl=CN&ceid=CN:zh-Hans": "科技",
            "https://news.google.com/rss/headlines/section/topic/SCIENCE?hl=zh-CN&gl=CN&ceid=CN:zh-Hans": "科学",
            "https://news.google.com/rss/headlines/section/topic/HEALTH?hl=zh-CN&gl=CN&ceid=CN:zh-Hans": "健康",
        },
    },
    "atlantic": {
        "label": "大西洋周刊",
        "short": "Atlantic",
        "kind": "atom",
        "home": "https://www.theatlantic.com/",
        "accent": "#111111",
        "category": "general",
        "story_limit": 20,
        "feeds": ["https://www.theatlantic.com/feed/all/"],
    },
    "newyorker": {
        "label": "纽约客",
        "short": "NewYorker",
        "kind": "rss",
        "home": "https://www.newyorker.com/",
        "accent": "#e60000",
        "category": "general",
        "story_limit": 20,
        "feeds": ["https://www.newyorker.com/feed/everything"],
    },
    "mit_tech": {
        "label": "MIT 科技评论",
        "short": "MIT Tech",
        "kind": "rss",
        "home": "https://www.technologyreview.com/",
        "accent": "#ff5a00",
        "category": "tech",
        "story_limit": 20,
        "feeds": ["https://www.technologyreview.com/feed/"],
    },
    "zhihu": {
        "label": "知乎热榜",
        "short": "知乎",
        "kind": "zhihu",
        "home": "https://www.zhihu.com/hot",
        "accent": "#0066ff",
        "category": "hot",
        "story_limit": 20,
    },
    # 官方 RSS 已死；Google News 源没有配图，改用 Bing News RSS：
    # 每条都带 Bing CDN 缩略图，链接里能还原出 WaPo 原文地址。
    "washingtonpost": {
        "label": "华盛顿邮报",
        "short": "WaPo",
        "kind": "bing_news",
        "bing_source": "washington post",
        "bing_image_fallback": True,
        "home": "https://www.washingtonpost.com/",
        "accent": "#1a1a1a",
        "category": "general",
        "story_limit": 20,
        "feeds": [
            "https://www.bing.com/news/search?q=site%3Awashingtonpost.com%2Fworld&format=rss&count=20",
            "https://www.bing.com/news/search?q=site%3Awashingtonpost.com%2Fnational&format=rss&count=20",
            "https://www.bing.com/news/search?q=site%3Awashingtonpost.com%2Fbusiness&format=rss&count=20",
            "https://www.bing.com/news/search?q=site%3Awashingtonpost.com%2Fpolitics&format=rss&count=20",
            "https://www.bing.com/news/search?q=site%3Awashingtonpost.com%2Ftechnology&format=rss&count=20",
        ],
        "feed_sections": {
            "https://www.bing.com/news/search?q=site%3Awashingtonpost.com%2Fworld&format=rss&count=20": "国际",
            "https://www.bing.com/news/search?q=site%3Awashingtonpost.com%2Fnational&format=rss&count=20": "美国",
            "https://www.bing.com/news/search?q=site%3Awashingtonpost.com%2Fbusiness&format=rss&count=20": "商业",
            "https://www.bing.com/news/search?q=site%3Awashingtonpost.com%2Fpolitics&format=rss&count=20": "政治",
            "https://www.bing.com/news/search?q=site%3Awashingtonpost.com%2Ftechnology&format=rss&count=20": "科技",
        },
    },
    # linux.do 官方 RSS 被 Cloudflare 拦截，改用社区维护的 RSS 镜像。
    "linux_do": {
        "label": "LINUX DO",
        "short": "LINUX DO",
        "kind": "rss",
        "home": "https://linux.do/new",
        "accent": "#0088cc",
        "category": "tech",
        "story_limit": 20,
        "feeds": ["https://linuxdorss.longpink.com/latest.xml"],
    },
    "linux_do_top": {
        "label": "LINUX DO 热榜",
        "short": "LINUX DO 热榜",
        "kind": "rss",
        "home": "https://linux.do/top",
        "accent": "#0a8ed6",
        "category": "hot",
        "story_limit": 20,
        "feeds": ["https://linuxdorss.longpink.com/top.xml"],
    },
    # 虎扑全站有阿里云滑块验证，直连基本被拦；Google 翻译代理
    # (bbs-hupu-com.translate.goog) 能拿到已经过 WAF 的页面。
    "hupu_nba": {
        "label": "虎扑-篮球",
        "short": "虎扑NBA",
        "kind": "hupu_sub",
        "home": "https://bbs.hupu.com/all-nba",
        "proxy_home": "https://bbs-hupu-com.translate.goog/all-nba?_x_tr_sl=auto&_x_tr_tl=zh-CN&_x_tr_hl=zh-CN",
        "accent": "#c41230",
        "category": "sports",
        "story_limit": 20,
    },
    "hupu_soccer": {
        "label": "虎扑-足球",
        "short": "虎扑足球",
        "kind": "hupu_sub",
        "home": "https://bbs.hupu.com/all-soccer",
        "proxy_home": "https://bbs-hupu-com.translate.goog/all-soccer?_x_tr_sl=auto&_x_tr_tl=zh-CN&_x_tr_hl=zh-CN",
        "accent": "#019f4b",
        "category": "sports",
        "story_limit": 20,
    },
    "hupu_lol": {
        "label": "虎扑-LOL",
        "short": "虎扑LOL",
        "kind": "hupu_sub",
        "home": "https://bbs.hupu.com/lol",
        "proxy_home": "https://bbs-hupu-com.translate.goog/lol?_x_tr_sl=auto&_x_tr_tl=zh-CN&_x_tr_hl=zh-CN",
        "accent": "#6b3fa0",
        "category": "sports",
        "story_limit": 20,
    },
}

# ---------------------------------------------------------------------------
# Translation configuration
# ---------------------------------------------------------------------------

# Sources whose content is already Chinese — skip translation entirely.
NON_TRANSLATABLE_SOURCES = {
    "zhihu", "google_zh", "linux_do", "linux_do_top", "cls", "cls_hot",
    "hupu_nba", "hupu_soccer", "hupu_lol",
}

# Sources whose summary field carries meaningful prose worth translating.
# HN (author name), Reuters (no summary), Google (publisher name) are excluded.
SUMMARY_TRANSLATABLE_SOURCES = {
    "economist", "bloomberg", "guardian", "bbc", "verge",
    "atlantic", "newyorker", "mit_tech", "washingtonpost", "reuters",
}
