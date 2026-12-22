// Feed, on-demand translation and AI briefing requests.

import { streamNdjson } from './utils.js';
import { SOURCES, state, findItemById } from './core.js';

let feedRequest = null;
// Same editorial scope as summary_allowed() in src/ai.py.
const briefingSources = new Set(SOURCES.filter(({ key, group }) =>
  ["general", "business", "tech"].includes(group) || ["hn", "google_zh", "cls_hot"].includes(key)
).map(({ key }) => key));

function briefingItems() {
  return [...briefingSources]
    .filter((key) => !state.pendingSources.has(key) && !state.sourceErrors.has(key))
    .flatMap((key) => state.sourceUpdates.get(key)?.items || [])
    .filter((item) => (item.titleOriginal || item.title || "").trim());
}

let onFeedStateChange = null;
let onSummaryRefresh = null;

export function setFeedStateHandler(handler) { onFeedStateChange = handler; }
export function setSummaryRefreshHandler(handler) { onSummaryRefresh = handler; }

export async function loadFeed() {
  feedRequest?.abort();
  const request = new AbortController();
  feedRequest = request;
  state.loading = true;
  state.feedError = "";
  state.sourceErrors = new Set();
  state.pendingSources = new Set(SOURCES.map(({ key }) => key));
  resetSummary();
  refreshSummary();
  onFeedStateChange?.("loading");

  let receivedItems = false;
  let finished;
  try {
    const response = await fetch(`/api/feed?source=all&group=${encodeURIComponent(state.activeGroup)}`, {
      cache: "no-store",
      signal: request.signal,
    });
    if (!response.ok) throw new Error("HTTP " + response.status);

    await streamNdjson(response, (event) => {
      if (feedRequest !== request) return false;
      if (event.type === "done") {
        finished = event;
        return false;
      }
      if (event.type === "source") {
        const previous = state.sourceUpdates.get(event.key);
        const unchanged = event.fetchedAt && event.fetchedAt === previous?.fetchedAt;
        const items = unchanged ? previous.items : (event.items || []);
        receivedItems ||= items.length > 0;
        if (!unchanged) {
          for (const item of items) {
            const old = findItemById(item.id);
            if (!old) continue;
            const fields = ["title", "summary"];
            if (old._translated && fields.every((field) =>
              (old[field + "Original"] || old[field] || "") === (item[field] || ""))) {
              item._translated = true;
            }
            for (const field of fields) {
              const original = field + "Original";
              if (old[original] && old[original] === item[field]) {
                item[original] = old[original];
                item[field] = old[field];
              }
            }
          }
          for (const item of previous?.items || []) state.itemsById.delete(item.id);
          for (const item of items) state.itemsById.set(item.id, item);
        }
        state.sourceUpdates.set(event.key, {
          items, count: event.count ?? items.length, fetchedAt: event.fetchedAt, stale: !!event.stale,
          displayItems: unchanged ? previous.displayItems : null,
        });
        state.sourceErrors.delete(event.key);
        state.pendingSources.delete(event.key);
        onFeedStateChange?.("source", { key: event.key, changed: !unchanged });
        if (summaryState.waiting && briefingSources.has(event.key) && items.length) {
          // Include sibling source events already buffered in this stream chunk.
          queueMicrotask(() => {
            if (summaryState.waiting && feedRequest === request) void startSummaryFetch();
          });
        }
      }
    });

    if (feedRequest !== request) return;
    if (!finished) throw new Error("新闻流中断，请重试");

    state.sourceErrors = new Set((finished.errors || []).map((error) => error.source));
    if (receivedItems) {
      const updatedAt = [...state.sourceUpdates.values()]
        .map((source) => source.fetchedAt).filter(Boolean).sort().pop();
      state.lastUpdated = updatedAt || finished.updatedAt || state.lastUpdated;
    }
  } catch (error) {
    if (feedRequest === request) {
      state.feedError = error.message;
      for (const key of state.pendingSources) state.sourceErrors.add(key);
    }
  } finally {
    if (feedRequest === request) {
      state.loading = false;
      state.pendingSources.clear();
      feedRequest = null;
      onFeedStateChange?.("settled");
      if (summaryState.waiting) void startSummaryFetch();
      else if (summaryState.partial && !summaryState.loading) refreshSummary();
    }
  }
}

export async function translateVisible(sourceKey, items, includeSummary) {
  const requested = new Map(items.map((item) => [item.id, item]));
  const payload = {
    source: sourceKey,
    items: items.map((item) => ({
      id: item.id,
      title: item.titleOriginal ? "" : item.title || "",
      summary: includeSummary && !item.summaryOriginal ? item.summary || "" : "",
    })),
  };

  try {
    const response = await fetch("/api/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout?.(50000),
    });
    if (!response.ok) return response;

    await streamNdjson(response, (event) => {
      if (event.type === "done") {
        const missing = new Set(event.missing || []);
        for (const item of items) {
          if (!missing.has(item.id)) item._translated = true;
        }
        return false;
      }
      if (event.type === "error") return false;
      if (event.type !== "translate") return;
      const item = requested.get(event.itemId);
      const field = event.field;
      if (!item || findItemById(item.id) !== item || !["title", "summary"].includes(field)) return;
      const original = field + "Original";
      item[original] ||= item[field];
      item[field] = event.translated;
      onFeedStateChange?.("translate", { item, field });
    });
  } catch {
    // The queue retries incomplete items while their cards remain visible.
  }
}

export const summaryState = {
  text: null,
  draft: "",
  loading: false,
  waiting: false,
  partial: false,
  snapshotCount: 0,
  error: "",
  sources: {},
  meta: null,
  modal: null,
};

let summaryRequest = null;

function refreshSummary() {
  onSummaryRefresh?.("button");
  onSummaryRefresh?.("modal");
}

function resetSummary() {
  summaryRequest?.abort();
  summaryRequest = null;
  Object.assign(summaryState, {
    text: null, draft: "", loading: false, error: "", sources: {}, meta: null, partial: false, snapshotCount: 0,
  });
}

export function moreBriefingItems() {
  return summaryState.partial && briefingItems().length > summaryState.snapshotCount;
}

export async function startSummaryFetch({ refresh = false } = {}) {
  if (summaryState.loading) return;
  // Freeze a snapshot only on request. A slow unrelated source must not
  // delay the brief or discard already received articles on a stream error.
  const summarySnapshot = briefingItems();
  if (!summarySnapshot.length && state.loading && [...briefingSources].some((key) => state.pendingSources.has(key))) {
    summaryState.waiting = true;
    refreshSummary();
    return;
  }

  summaryState.waiting = false;
  resetSummary();
  if (!summarySnapshot.length) {
    summaryState.error = state.feedError
      ? "新闻尚未完整加载，刷新后再试。"
      : "当前没有可总结的新闻。";
    refreshSummary();
    return;
  }

  const request = new AbortController();
  summaryState.partial = [...briefingSources].some((key) => state.pendingSources.has(key) || state.sourceErrors.has(key));
  summaryState.snapshotCount = summarySnapshot.length;
  summaryRequest = request;
  summaryState.loading = true;
  refreshSummary();
  let completed;
  try {
    // Truncate and serialize originals only when a briefing is requested.
    const items = summarySnapshot.map((item) => ({
      source: item.source,
      title: item.titleOriginal || item.title || "",
      summary: Array.from(item.summaryOriginal || item.summary || "").slice(0, 100).join(""),
      url: item.url || "",
      discussionUrl: item.discussionUrl || "",
      section: item.section || "",
      publishedAt: item.publishedAt || "",
    }));
    const response = await fetch("/api/summary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items, refresh }),
      signal: request.signal,
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail?.error || ("HTTP " + response.status));
    }

    await streamNdjson(response, (event) => {
      if (summaryRequest !== request) return false;
      if (event.type === "start") summaryState.meta = event.meta || null;
      if (event.type === "chunk") summaryState.draft += event.text;
      if (event.type === "done") {
        completed = event;
        return false;
      }
      if (event.type === "error") throw new Error(event.message);
      onSummaryRefresh?.("stream");
    });

    if (summaryRequest !== request) return;
    if (!completed) throw new Error("连接中断，简报未完整生成。");
    const text = completed.text || summaryState.draft;
    if (!text.trim()) throw new Error("简报内容为空，请重试。");
    summaryState.text = text;
    summaryState.sources = completed.sources || {};
    summaryState.meta = completed.meta || summaryState.meta;
  } catch (error) {
    if (summaryRequest === request) summaryState.error = error.message;
  } finally {
    if (summaryRequest === request) {
      summaryRequest = null;
      summaryState.loading = false;
      summaryState.draft = "";
      refreshSummary();
    }
  }
}
