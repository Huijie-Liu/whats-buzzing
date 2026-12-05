"""AI translation and summary generation via DeepSeek."""

import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from src.cache import RateLimiter, TTLLRU
from src.config import SOURCES, NON_TRANSLATABLE_SOURCES, SUMMARY_TRANSLATABLE_SOURCES

# ── DeepSeek configuration ─────────────────────────────────────────────

try:
    import openai
except ImportError:
    openai = None

# Every AI call defaults to flash.  If an environment/config value points at
# a "pro" model, it is deliberately ignored so the app never bills/uses pro.
FLASH_MODEL = "deepseek-flash"


def read_json_file(path):
    try:
        return json.loads(path.read_text("utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def _usable_model(value, fallback=FLASH_MODEL):
    """Never let a ``*pro*`` model slip in; default everything to flash."""
    v = value.strip() if isinstance(value, str) else ""
    if not v or "pro" in v.lower():
        return fallback
    return v


def claude_deepseek_config():
    def clean(value):
        return " ".join(value.split()) if isinstance(value, str) else ""

    paths = [
        Path.home() / ".claude" / "settings.local.json",
        Path.home() / ".claude" / "settings.json",
        Path.home() / ".claude.json",
    ]
    for path in paths:
        data = read_json_file(path)
        if not isinstance(data, dict):
            continue
        env = data.get("env")
        if not isinstance(env, dict):
            continue
        base_url = clean(env.get("ANTHROPIC_BASE_URL", ""))
        token = clean(env.get("ANTHROPIC_AUTH_TOKEN", ""))
        if not token or "deepseek" not in base_url.lower():
            continue
        model = _usable_model(
            clean(env.get("ANTHROPIC_MODEL", ""))
            or clean(env.get("ANTHROPIC_DEFAULT_SONNET_MODEL", ""))
        )
        return {
            "base_url": base_url.rstrip("/"),
            "model": model,
            "token": token,
            "path": str(path),
        }
    base_url = clean(os.environ.get("ANTHROPIC_BASE_URL", ""))
    token = clean(os.environ.get("ANTHROPIC_AUTH_TOKEN", ""))
    if token and "deepseek" in base_url.lower():
        model = _usable_model(
            clean(os.environ.get("ANTHROPIC_MODEL", ""))
            or clean(os.environ.get("ANTHROPIC_DEFAULT_SONNET_MODEL", ""))
        )
        return {
            "base_url": base_url.rstrip("/"),
            "model": model,
            "token": token,
            "path": "env",
        }
    return {}


CLAUDE_DEEPSEEK = claude_deepseek_config()
DEEPSEEK_KEY = os.environ.get("DEEPSEEK_API_KEY", "")
DEEPSEEK_BASE_URL = os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com/v1").rstrip("/")
AI_MODEL = _usable_model(
    os.environ.get("DEEPSEEK_MODEL")
    or (CLAUDE_DEEPSEEK.get("model") if not DEEPSEEK_KEY else "")
)
# Translation and summary both default to flash; pro is never used.
SUMMARY_MODEL = _usable_model(
    os.environ.get("DEEPSEEK_SUMMARY_MODEL") or FLASH_MODEL
)
SUMMARY_MAX_TOKENS = 16384
_deepseek_client = openai.OpenAI(
    api_key=DEEPSEEK_KEY, base_url=DEEPSEEK_BASE_URL
) if DEEPSEEK_KEY and openai else None


def ai_translation_available():
    """True when at least one DeepSeek backend is configured."""
    return _deepseek_client is not None or bool(CLAUDE_DEEPSEEK.get("token"))


def should_translate_source(source_key):
    return ai_translation_available() and source_key not in NON_TRANSLATABLE_SOURCES


def should_translate_summary(source_key):
    return source_key in SUMMARY_TRANSLATABLE_SOURCES


# ── Rate limiters ──────────────────────────────────────────────────────

SUMMARY_LIMITER = RateLimiter(max_calls=5, period=60)
SUMMARY_MAX_ITEMS = 650
# Keep the model's input focused: at most a handful of stories per
# source section, then the newest overall.  This cuts latency and makes
# the brief read like an edit rather than a dump.
SUMMARY_ITEMS_LIMIT = 120
SUMMARY_SECTION_LIMIT = 4

# AI 总结只关注：世界大事 / 中国相关 / 科技 / 财经。
# 按来源 category 过滤，体育(hupu)、社会热点(zhihu)不进入总结；
# google_zh 承载中国新闻，HN/NodeSeek 虽是 hot 但内容偏科技，单独放行。
SUMMARY_CATEGORIES = {"general", "business", "tech"}
SUMMARY_EXTRA_SOURCES = {"google_zh", "hn"}


def summary_allowed(item):
    source = (item or {}).get("source", "")
    if source in SUMMARY_EXTRA_SOURCES:
        return True
    return SOURCES.get(source, {}).get("category") in SUMMARY_CATEGORIES


def select_summary_items(items):
    """Trim the feed to a focused, source-balanced set for the prompt.

    Four stories per (source, section) keeps every desk represented while
    preventing one high-volume feed from dominating the brief.
    """
    groups = {}
    for item in items or []:
        if not summary_allowed(item):
            continue
        if not (item.get("title") or "").strip():
            continue
        key = (item.get("source", ""), item.get("section") or "")
        groups.setdefault(key, []).append(item)

    # Round-robin across (source, section) groups so every desk gets a
    # seat before any file gets a second helping.
    queues = []
    for group in groups.values():
        group.sort(key=lambda item: item.get("publishedAt") or "", reverse=True)
        queues.append(group[:SUMMARY_SECTION_LIMIT])

    selected = []
    while len(selected) < SUMMARY_ITEMS_LIMIT:
        progressed = False
        for queue in queues:
            if not queue:
                continue
            selected.append(queue.pop(0))
            progressed = True
            if len(selected) >= SUMMARY_ITEMS_LIMIT:
                break
        if not progressed:
            break

    selected.sort(key=lambda item: item.get("publishedAt") or "", reverse=True)
    return selected


TRANSLATE_LIMITER = RateLimiter(max_calls=30, period=60)
TRANSLATE_MAX_ITEMS = 100

# ── Translation ────────────────────────────────────────────────────────

TRANSLATION_CACHE_TTL = 24 * 3600
TRANSLATION_CACHE = TTLLRU(TRANSLATION_CACHE_TTL, 5000)

TRANSLATION_SYSTEM_PROMPT = "你是一个专业新闻翻译助手，翻译简洁准确。"
SUMMARY_SYSTEM_PROMPT = "你是一位资深新闻编辑，擅长撰写简洁有力的要闻简报。"


def _call_ai_api_stream(prompt, *, system_prompt=TRANSLATION_SYSTEM_PROMPT,
                        max_tokens=4096, model=None):
    """Call the AI API with streaming. Yields text chunks for real-time parsing."""
    if _deepseek_client:
        for chunk in _call_deepseek_sdk(prompt, system_prompt, max_tokens, model):
            yield chunk
        return

    if CLAUDE_DEEPSEEK.get("token"):
        for chunk in _call_deepseek_http(prompt, system_prompt, max_tokens, model):
            yield chunk
        return

    raise RuntimeError("翻译 API 未配置：请设置 DEEPSEEK_API_KEY 或 Claude DeepSeek 配置")


def _call_deepseek_sdk(prompt, system_prompt, max_tokens, model=None):
    """Stream via the OpenAI-compatible SDK."""
    stream = _deepseek_client.chat.completions.create(
        model=model or AI_MODEL,
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": prompt},
        ],
        max_tokens=max_tokens,
        temperature=0.1,
        stream=True,
    )
    for chunk in stream:
        content = None
        if chunk.choices:
            delta = getattr(chunk.choices[0], "delta", None)
            if delta is not None:
                content = getattr(delta, "content", "")
        if content:
            yield content


def _call_deepseek_http(prompt, system_prompt, max_tokens, model=None):
    """Stream via Anthropic-format HTTP (Claude Code relay)."""
    base = CLAUDE_DEEPSEEK["base_url"].rstrip("/")
    if base.endswith("/v1"):
        url = base + "/messages"
    else:
        url = base + "/v1/messages"
    headers = {
        "Authorization": f"Bearer {CLAUDE_DEEPSEEK['token']}",
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
    }
    payload = {
        "model": model or AI_MODEL,
        "system": system_prompt,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": 0.1,
        "stream": True,
    }
    data_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data_bytes, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            for raw_line in resp:
                line = raw_line.decode("utf-8", "replace").strip()
                if not line or not line.startswith("data:"):
                    continue
                event_data = line[5:].strip()
                if event_data == "[DONE]":
                    break
                try:
                    event = json.loads(event_data)
                except json.JSONDecodeError:
                    continue
                # Anthropic format
                if event.get("type") == "content_block_delta":
                    text = (event.get("delta") or {}).get("text", "")
                    if text:
                        yield text
                    continue
                # OpenAI-compatible format (fallback)
                choices = event.get("choices") or []
                if choices:
                    delta = choices[0].get("delta") or {}
                    text = delta.get("content", "")
                    if text:
                        yield text
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")
        detail = " ".join(detail.split())[:500]
        raise RuntimeError(f"翻译请求失败 HTTP {exc.code}: {detail}") from exc


# ── Translation helpers ────────────────────────────────────────────────

def _parse_translation_json(text):
    """Extract a dict of {index: translated_text} from the AI response."""
    if not text:
        return {}
    text = text.strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    m = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL)
    if m:
        try:
            return json.loads(m.group(1))
        except json.JSONDecodeError:
            pass
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        try:
            return json.loads(text[start:end + 1])
        except json.JSONDecodeError:
            pass
    return {}


def _build_translation_prompt(jobs):
    """Build the batch translation prompt for a list of (item, field, original)."""
    numbered = [f"[{i}] {original}" for i, (_, _, original) in enumerate(jobs)]
    return (
        "将以下英文新闻标题和摘要翻译为简体中文，保持简洁准确的新闻风格。"
        "人名、机构名、专有名词保留原文或使用常见中文译名。\n"
        "输出 JSON 对象，key 为编号字符串，value 为译文。\n"
        "不要输出任何多余内容，只输出 JSON。\n\n"
        + "\n".join(numbered)
        + '\n\n输出格式：{"0":"译文","1":"译文",...}'
    )


def _translate_batch(jobs, max_tokens=8192):
    """Translate a list of (item, field, original) jobs in a single AI call."""
    if not jobs:
        return {}
    prompt = _build_translation_prompt(jobs)
    try:
        full_text = "".join(
            _call_ai_api_stream(
                prompt,
                system_prompt=TRANSLATION_SYSTEM_PROMPT,
                max_tokens=max_tokens,
            )
        )
        result = _parse_translation_json(full_text)
        if isinstance(result, dict) and result:
            return result
    except Exception as exc:
        print(f"[translate] AI call failed ({len(jobs)} items): {exc}",
              file=sys.stderr)
    return {}


def _apply_translations(jobs, translations, source_key, event_q=None):
    """Apply a ``{str(index): text}`` dict to *jobs* in place."""
    for i, (item, field, original) in enumerate(jobs):
        translated = translations.get(str(i), "")
        if not isinstance(translated, str):
            translated = str(translated)
        translated = translated.strip()
        if translated and translated != original:
            item[f"{field}Original"] = item[field]
            item[field] = translated
            if event_q is not None:
                event_q.put(("translate", source_key, item["id"], field, translated))


def _run_translation_jobs(jobs):
    """Resolve translations for a list of (item, field, original) jobs.

    Checks the translation cache first; on a miss performs a single batch
    AI call, and if that returns nothing (truncated JSON) retries in
    smaller chunks.  Returns ``{str(index): translated_text}`` or ``{}``
    on failure.  Caches successful results."""
    if not jobs:
        return {}

    cache_key = hashlib.sha256(
        "\x00".join(original for _, _, original in jobs).encode("utf-8")
    ).hexdigest()
    now = time.time()
    cached = TRANSLATION_CACHE.get(cache_key, now)
    if cached is not None:
        return cached

    translations = _translate_batch(jobs, max_tokens=8192)

    if not translations and len(jobs) > 10:
        batch_size = 10
        translations = {}
        for start in range(0, len(jobs), batch_size):
            batch = jobs[start:start + batch_size]
            batch_result = _translate_batch(batch, max_tokens=8192)
            for local_i, text in batch_result.items():
                try:
                    absolute_i = start + int(local_i)
                except (TypeError, ValueError):
                    continue
                if 0 <= absolute_i < len(jobs):
                    translations[str(absolute_i)] = text

    if translations:
        TRANSLATION_CACHE.set(cache_key, translations, now)
    return translations


def translate_items(items, source_key, event_q=None):
    """Translate titles (and summaries where meaningful) for non-Chinese
    sources using DeepSeek batch translation."""
    if not should_translate_source(source_key) or not items:
        return items

    do_summary = should_translate_summary(source_key)

    jobs = []
    for item in items:
        if not item.get("titleOriginal"):
            title = item.get("title") or ""
            if title:
                jobs.append((item, "title", title))
        if do_summary and not item.get("summaryOriginal"):
            summary = item.get("summary") or ""
            if summary:
                jobs.append((item, "summary", summary))

    if not jobs:
        return items

    translations = _run_translation_jobs(jobs)
    if translations:
        _apply_translations(jobs, translations, source_key, event_q)
    return items


def translate_events(items_data, source_key):
    """Stream translation events for a batch of items requested by the client."""
    if not should_translate_source(source_key) or not items_data:
        yield json.dumps({"type": "done"}, ensure_ascii=False)
        return

    do_summary = should_translate_summary(source_key)

    jobs = []
    for item_data in items_data:
        item_id = item_data.get("id", "")
        title = (item_data.get("title") or "").strip()
        if title:
            jobs.append(({"id": item_id}, "title", title))
        if do_summary:
            summary = (item_data.get("summary") or "").strip()
            if summary:
                jobs.append(({"id": item_id}, "summary", summary))

    if not jobs:
        yield json.dumps({"type": "done"}, ensure_ascii=False)
        return

    translations = _run_translation_jobs(jobs)

    for i, (item, field, original) in enumerate(jobs):
        translated = translations.get(str(i), "")
        if not isinstance(translated, str):
            translated = str(translated)
        translated = translated.strip()
        if translated and translated != original:
            yield json.dumps({
                "type": "translate",
                "itemId": item["id"],
                "field": field,
                "translated": translated,
            }, ensure_ascii=False)

    yield json.dumps({"type": "done"}, ensure_ascii=False)


# ── Summary generation ─────────────────────────────────────────────────

def _build_summary_data(items):
    """Number every item and build the prompt + a source lookup map."""
    numbered_lines = []
    sources = {}
    idx = 0

    for item in items:
        title = (item.get("title") or "").strip()
        if not title:
            continue
        source = item.get("source", "unknown")
        meta = SOURCES.get(source, {})
        label = meta.get("label", source)
        summary = (item.get("summary") or "").strip()
        section = (item.get("section") or "").strip()
        if not section and item.get("categories"):
            section = str(item["categories"][0]).split("/")[-1].strip()
        label_part = f"{label}·{section}" if section else label

        line = f"[{idx}] 【{label_part}】{title}"
        if summary:
            line += f" — {summary[:100]}"
        elif source == "hn":
            score = item.get("score")
            comments = item.get("comments")
            if score is not None or comments is not None:
                line += f" — {score or 0} 分，{comments or 0} 条讨论"
        numbered_lines.append(line)

        sources[str(idx)] = {
            "url": item.get("url") or item.get("discussionUrl") or "",
            "label": label,
            "short": meta.get("short", source),
            "accent": meta.get("accent", "#191b1f"),
        }
        idx += 1

    if not numbered_lines:
        return "", {}

    today_str = datetime.now(timezone.utc).strftime("%Y年%m月%d日")
    prompt = (
        f"你是一位资深国际新闻编辑。以下是{today_str}前后的全球新闻汇总，每条新闻有唯一编号。\n\n"
        + "\n".join(numbered_lines)
        + "\n\n"
        "请用中文撰写一份结构化的每日要闻简报（1500字以内），只关注：世界大事、中国相关、科技、财经。"
        "体育、娱乐、明星、社会趣闻和纯地方新闻一律忽略，不要为它们设置板块。\n\n"
        "编辑原则：\n"
        "- 先合并同一事件在不同来源的报道，不要逐条罗列；优先选择影响范围大、有后续进展、"
        "被多家来源报道的新闻\n"
        "- 每个新闻板块最多 5 条，宁缺毋滥；没有足够重要的新闻就少写\n"
        "- 只使用上面给出的新闻，不要补充未出现的事实、数字或时间；所有要点必须带引用编号 [n]\n"
        "- 不同来源对同一事件有分歧时，用一句话点出分歧\n"
        "- 与中国相关的条目（含港澳台）统一放进「中国」，不要重复放进科技或财经\n"
        "- 语言克制、具体，避免「引发关注」「意义重大」这类空泛表述\n\n"
        "格式要求：\n"
        "- 每个板块名用 **板块名** 独占一行\n"
        "- 新闻要点以 \"- \" 开头分行列出，末尾标注引用编号，如 [0]、[2][5]\n"
        "- 没有相关新闻的板块直接跳过，不要输出空板块\n"
        "- 全文只输出以下六个板块，严格按顺序\n\n"
        "板块：\n"
        "1. **今日概览** — 2-3 句话讲清今天的主线：最重要的 2-3 件事如何相互关联、"
        "为什么值得关注；引用 1-3 个编号。写成一整段，不要分点\n"
        "2. **世界大事** — 全球政治、冲突、外交、选举、地缘政治\n"
        "3. **中国** — 与中国相关的政治、经济、社会、科技、外交\n"
        "4. **科技** — AI、互联网、半导体、航天、生物医药、能源技术\n"
        "5. **财经** — 市场、央行、宏观经济、企业、贸易、投融资\n"
        "6. **深度分析** — 从本期新闻里挑 5 件最重要的事，直接写分析：\n"
        "   - 默认 5 条；新闻明显不足时可以少写，并说明原因\n"
        "   - 每条 2–3 句：事件是什么 → 为什么会这样（原因或证据，带引用编号）"
        "→ 后续影响与观察点\n"
        "   - 带上具体公司、国家、数字或时间；不要空泛形容词\n"
        "   - 不要用「观点：」「预测：」这类标签，直接叙述\n"
        "   - 预测要落到具体方向和时间，但不要堆概率、观察信号这类格式\n"
        "   - 不要复述新闻，不要写成长篇报告\n\n"
        "输出示例：\n"
        "**今日概览**\n"
        "美国国会与白宫在预算和 AI 芯片管制上同时出现摩擦，谈判窗口正在收窄 [0][5]；"
        "与此同时，中国稳增长政策转向需求端，市场开始重新定价信贷投放节奏 [12]。\n\n"
        "**世界大事**\n"
        "- 中东停火谈判进入关键阶段，多方仍未达成一致 [3][7]\n\n"
        "**中国**\n"
        "- 中国出台新一轮稳增长政策，市场关注信贷投放 [12]\n\n"
        "**科技**\n"
        "- 多家公司发布新一代 AI 芯片，算力竞争升温 [0][9]\n\n"
        "**财经**\n"
        "- 美联储维持利率不变，通胀压力仍在 [5]\n\n"
        "**深度分析**\n"
        "- 美国对华芯片管制正从硬件延伸到云算力：推理需求让算力变成可跨境服务，"
        "而现行规则只盯芯片本身；后续更可能看到针对云租用和模型出口的许可制，"
        "亚洲云厂商的合规成本会先上升 [0][9]\n"
        "- 美联储按兵不动但通胀粘性仍在，关键变量是工资增速；若核心 PCE 连续两个月高于 3%，"
        "降息预期会被推迟到 2027 年上半年 [5]\n"
        "- 中国稳增长转向需求端，信贷投放和地产放松是主要抓手；若 2027 年一季度社融增速仍低于 8%，"
        "政策还会再加码 [12]\n"
        "- 中东停火谈判的瓶颈在安全担保而非停火条款；即使达成阶段性协议，"
        "航运保险费率短期内也难回到 2025 年前水平 [3]\n"
        "- 欧洲 AI 监管进入执行期，合规成本会加速中小模型公司向美国云厂商迁移，"
        "欧洲本土模型份额可能进一步下降 [7]\n\n"
        "【重要】只输出上述六个板块，严格按顺序；今日概览写成一整段；"
        "前五个板块的每条要点必须带编号引用；最后的深度分析默认 5 条，"
        "每条都要有证据或原因，以及对后续影响的具体判断，不要使用「观点/预测」标签；"
        "语言克制、简洁、有判断力，像《经济学人》的电讯与简报。"
    )
    return prompt, sources


def summary_events(items):
    """Stream AI-generated daily news summary for the given items."""
    items = select_summary_items(items)
    if not items:
        yield {"type": "error", "message": "没有可总结的内容"}
        return

    prompt, sources = _build_summary_data(items)
    if not prompt:
        yield {"type": "error", "message": "没有可总结的内容"}
        return

    meta = {
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "itemCount": len(items),
        "sourceCount": len({item.get("source", "") for item in items}),
        "model": SUMMARY_MODEL,
    }

    yield {"type": "start", "meta": meta}

    try:
        buffer = ""
        for chunk in _call_ai_api_stream(
            prompt,
            system_prompt=SUMMARY_SYSTEM_PROMPT,
            max_tokens=SUMMARY_MAX_TOKENS,
            model=SUMMARY_MODEL,
        ):
            buffer += chunk
            yield {"type": "chunk", "text": chunk}

        if not buffer.strip():
            yield {"type": "error", "message": "模型没有返回内容，请稍后重试"}
            return

        yield {"type": "done", "text": buffer, "sources": sources, "meta": meta}
    except Exception as exc:
        yield {"type": "error", "message": str(exc)}
