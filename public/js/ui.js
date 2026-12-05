// =========================================================================
// ui.js — DOM rendering, keyboard navigation, modals & interaction
// =========================================================================

import { $, $$, toText, formatRelativeTime, isLiveTitle, escapeHtml } from './utils.js';
import {
  state, SOURCES, SOURCE_GROUPS,
  activeGroupSources, sourceCount, setActiveGroup,
  findItemById, markRead,
  groupColumns, displayedItems,
  shouldTranslateSource,
  groupScrollState,
} from './core.js';

import {
  loadFeed,
  setFeedStateHandler,
  summaryState,
  startSummaryFetch,
  regenerateSummary,
  setSummaryRefreshHandler,
  translateVisible,
} from './api.js';

// =========================================================================
// DOM references (lazy — resolved after DOM ready)
// =========================================================================

let els = {};
function cacheElements() {
  els = {
    categoryTabs:  $("#categoryTabs"),
    feed:           $("#feed"),
    error:          $("#errorBox"),
    theme:          $("#themeButton"),
    helpButton:     $("#helpButton"),
    template:       $("#articleTemplate"),
    summaryButton:  $("#summaryButton"),
    lastUpdated:    $("#lastUpdated"),
    searchButton:   $("#searchButton"),
    searchBar:      $("#searchBar"),
    searchInput:    $("#searchInput"),
    searchCount:    $("#searchCount"),
    searchClose:    $("#searchClose"),
  };
}

// =========================================================================
// Shared SVG icons (size in px)
// =========================================================================

function sunIcon(size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>`;
}

function moonIcon(size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/></svg>`;
}

function closeIcon(size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>`;
}

function refreshIcon(size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>`;
}

function copyIcon(size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
}

// =========================================================================
// Theme
// =========================================================================

export function setTheme(theme) {
  state.theme = theme === "dark" ? "dark" : "light";
  localStorage.setItem("themeMode", state.theme);
  document.body.classList.toggle("theme-dark", state.theme === "dark");
  syncThemeButton(els.theme);
}

/** Update a theme toggle button's icon/label to reflect the current theme. */
function syncThemeButton(btn) {
  if (!btn) return;
  // Swap SVG icon: sun for dark mode (click to light), moon for light mode (click to dark)
  const isDark = state.theme === "dark";
  const label = isDark ? "切换日间模式" : "切换夜间模式";
  btn.setAttribute("aria-label", label);
  btn.title = label;
  btn.innerHTML = isDark ? sunIcon() : moonIcon();
}

// =========================================================================
// Rendering: Category tabs
// =========================================================================

function renderCategoryTabs() {
  els.categoryTabs.replaceChildren();
  SOURCE_GROUPS.forEach((group) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "category-tab";
    btn.classList.toggle("active", state.activeGroup === group.key);
    btn.innerHTML = `<span>${group.label}</span>`;
    btn.addEventListener("click", () => {
      if (state.activeGroup === group.key) return;
      switchGroupWithState(group.key);
    });
    els.categoryTabs.append(btn);
  });
}

// =========================================================================
// Rendering: Article cards
// =========================================================================

function renderArticle(item) {
  const node   = els.template.content.firstElementChild.cloneNode(true);
  const mainUrl   = item.url || item.discussionUrl || "#";
  const hasImage  = state.withImages && Boolean(item.image);
  const sourceKey = item.source || "";

  node.dataset.itemId = item.id || "";
  if (sourceKey) node.classList.add(`story-${sourceKey}`);
  node.classList.toggle("has-image",  hasImage);
  node.classList.toggle("read",       state.readIds.has(item.id));
  node.style.setProperty("--source-color", item.accent || "#191b1f");

  // --- Media (image) ---
  const media = node.querySelector(".media");
  const img   = node.querySelector("img");
  if (hasImage) {
    media.href = mainUrl;
    media.addEventListener("click", () => tryMarkRead(item, node));
    img.src = item.image;
    img.onerror = () => {
      media.remove();
      node.classList.remove("has-image");
    };
  } else {
    media.remove();
    // Lazy-load og:image for items without a feed image but with a real article URL.
    if (item.url && item.url.startsWith("http") && !item.url.includes("news.google.com")) {
      scheduleLazyImage(node, item.url);
    }
  }

  // --- Time (rendered in the links row) ---
  const time = node.querySelector("time");
  time.textContent = formatRelativeTime(item.publishedAt);
  if (item.publishedAt) time.dateTime = item.publishedAt;

  // --- Title ---
  const title = node.querySelector(".title");
  title.href = mainUrl;
  title.textContent = toText(item.title || item.summary || "Untitled");
  // Show original (pre-translation) text on hover for transparency
  if (item.titleOriginal && item.titleOriginal !== item.title) {
    title.title = item.titleOriginal;
  }
  // Live-badge check uses the original English title ("Live"/"LIVE")
  if (isLiveTitle(item.titleOriginal || item.title || "")) {
    const badge = document.createElement("span");
    badge.className = "live-badge";
    badge.textContent = "LIVE";
    title.appendChild(badge);
  }
  title.addEventListener("click", () => tryMarkRead(item, node));

  // --- Summary ---
  const summary = node.querySelector(".summary");
  const summaryText = item.summary || "";
  summary.textContent = toText(summaryText);
  summary.hidden = !summaryText;
  if (item.summaryOriginal && item.summaryOriginal !== item.summary) {
    summary.title = item.summaryOriginal;
  }

  // --- Editorial kicker: section + byline from the source feed ---
  addCardKicker(node, item);

  // --- Links row ---
  const links = node.querySelector(".links");

  // Remove template's expand-toggle (re-added later by addExpandButtons)
  node.querySelector(".expand-toggle")?.remove();

  // --- Source-specific features ---
  buildSourceFeatures(node, item, sourceKey, mainUrl, links);

  // --- Discussion link ---
  const discussion = node.querySelector(".discussion");
  if (item.discussionUrl?.startsWith("http") && item.discussionUrl !== mainUrl && sourceKey !== "hn") {
    discussion.href = item.discussionUrl;
    discussion.addEventListener("click", () => tryMarkRead(item, node));
  } else {
    discussion.remove();
  }

  // --- Move time into links row ---
  const timeEl = node.querySelector("time");
  if (timeEl) {
    timeEl.classList.add("card-time");
    if (sourceKey === "hn") {
      const hnStats = node.querySelector(".card-stats");
      (hnStats || links).insertBefore(timeEl, (hnStats || links).firstChild);
    } else {
      links.insertBefore(timeEl, links.firstChild);
    }
  }

  return node;
}

function tryMarkRead(item, node) {
  if (markRead(item)) {
    node.classList.add("read");
  }
}

/** Resolve the most useful section label a source exposes.  Multi-feed
 *  sources get a server-assigned section; single-feed sources fall back
 *  to their first feed category (e.g. "The Lede", "Deals"). */
function cardSectionLabel(item) {
  const section = String(item.section || "").trim();
  if (section) return section === "头条" ? "" : section;
  const categories = Array.isArray(item.categories) ? item.categories : [];
  const first = String(categories[0] || "").trim();
  if (!first) return "";
  return first.includes("/") ? first.split("/").pop().trim() : first;
}

/** Render the editorial kicker above the headline: section + byline.
 *  This uses real feed metadata instead of repeating title/summary. */
function addCardKicker(node, item) {
  const section = cardSectionLabel(item);
  const author = String(item.author || "").trim();
  if (!section && !author) return;

  const body = node.querySelector(".story-body");
  if (!body) return;

  const kicker = document.createElement("div");
  kicker.className = "card-kicker";

  if (section) {
    const sectionEl = document.createElement("span");
    sectionEl.className = "kicker-section";
    sectionEl.textContent = section;
    kicker.append(sectionEl);
  }

  if (author) {
    if (section) {
      const sep = document.createElement("span");
      sep.className = "kicker-sep";
      sep.textContent = "·";
      sep.setAttribute("aria-hidden", "true");
      kicker.append(sep);
    }
    const authorEl = document.createElement("span");
    authorEl.className = "kicker-author";
    authorEl.textContent = author;
    authorEl.title = author;
    kicker.append(authorEl);
  }

  body.insertBefore(kicker, body.firstChild);
}

// Registry: source-specific card features.  Each function receives
// (item, cardNode, linksContainer).  Add an entry here when creating a
// source that needs custom badges or layout.
const SOURCE_FEATURES = {
  hn(item, node, links) {
    const statsEl = document.createElement("div");
    statsEl.className = "card-stats";
    const badgeGroup = document.createElement("span");
    badgeGroup.className = "hn-badges";

    const score    = Number.isFinite(Number(item.score))    ? Number(item.score)    : null;
    const comments = Number.isFinite(Number(item.comments)) ? Number(item.comments) : null;
    const discUrl  = item.discussionUrl || item.url || "#";

    if (score !== null) {
      const pts = document.createElement("span");
      pts.className = "stat-badge points";
      pts.textContent = `▲ ${score}`;
      badgeGroup.appendChild(pts);
    }
    if (comments !== null) {
      const comm = document.createElement("a");
      comm.className = "stat-badge comments";
      comm.href = discUrl;
      comm.target = "_blank";
      comm.rel = "noreferrer";
      comm.textContent = `💬 ${comments}`;
      comm.addEventListener("click", () => tryMarkRead(item, node));
      badgeGroup.appendChild(comm);
    }
    if (badgeGroup.children.length) statsEl.appendChild(badgeGroup);
    if (statsEl.children.length) links.insertAdjacentElement("beforebegin", statsEl);
  },

  zhihu(item, node, links) {
    const score = Number(item.score) || 0;
    const answers = Number(item.answers) || 0;
    if (score <= 0 && answers <= 0) return;

    const statsEl = document.createElement("div");
    statsEl.className = "card-stats";

    if (score > 0) {
      const heat = document.createElement("span");
      heat.className = "stat-badge heat";
      const heatStr = score >= 10000
        ? `${(score / 10000).toFixed(1)} 万热度`
        : `${score} 热度`;
      heat.textContent = `🔥 ${heatStr}`;
      statsEl.appendChild(heat);
    }

    if (answers > 0) {
      const answerBadge = document.createElement("span");
      answerBadge.className = "stat-badge answers";
      answerBadge.textContent = `✍ ${answers >= 10000
        ? `${(answers / 10000).toFixed(1)} 万`
        : answers} 回答`;
      statsEl.appendChild(answerBadge);
    }

    links.insertAdjacentElement("beforebegin", statsEl);
  },

  google_zh(item, node, links) {
    const publisher = (item.summary || "").trim();
    if (publisher && publisher.length < 40) {
      const badge = document.createElement(item.publisherUrl ? "a" : "span");
      badge.className = "publisher-badge";
      badge.textContent = publisher;
      if (item.publisherUrl) {
        badge.href = item.publisherUrl;
        badge.target = "_blank";
        badge.rel = "noreferrer";
      }
      links.appendChild(badge);
    }
  },

  hupu_nba: buildHupuFeatures,
  hupu_soccer: buildHupuFeatures,
  hupu_lol: buildHupuFeatures,
};

function buildHupuFeatures(item, node, links) {
  const score    = Number.isFinite(Number(item.score))    ? Number(item.score)    : null;
  const comments = Number.isFinite(Number(item.comments)) ? Number(item.comments) : null;
  if (score === null && comments === null) return;

  const statsEl = document.createElement("div");
  statsEl.className = "card-stats";

  if (score !== null) {
    const lights = document.createElement("span");
    lights.className = "stat-badge lights";
    const lightStr = score >= 10000
      ? `${(score / 10000).toFixed(1)} 万亮`
      : `${score} 亮`;
    lights.textContent = `👍 ${lightStr}`;
    statsEl.appendChild(lights);
  }
  if (comments !== null) {
    const comm = document.createElement("a");
    comm.className = "stat-badge replies";
    comm.href = item.url || "#";
    comm.target = "_blank";
    comm.rel = "noreferrer";
    const replyStr = comments >= 10000
      ? `${(comments / 10000).toFixed(1)} 万回复`
      : `${comments} 回复`;
    comm.textContent = `💬 ${replyStr}`;
    comm.addEventListener("click", () => tryMarkRead(item, node));
    statsEl.appendChild(comm);
  }

  if (statsEl.children.length) {
    links.insertAdjacentElement("beforebegin", statsEl);
  }
}

function buildSourceFeatures(node, item, sourceKey, mainUrl, links) {
  const builder = SOURCE_FEATURES[sourceKey];
  if (builder) builder(item, node, links);
}

// =========================================================================
// Lazy preview images (og:image)
// =========================================================================

// Cache — avoid re-fetching the same article URL.  Capped so long browsing
// sessions don't let the Map grow without bound; evict oldest entries.
const LAZY_IMAGE_CACHE_MAX = 200;
const lazyImageCache = new Map();

function lazyImageCacheGet(key) {
  if (!lazyImageCache.has(key)) return undefined;
  const value = lazyImageCache.get(key);
  // Move to end (most-recently used).
  lazyImageCache.delete(key);
  lazyImageCache.set(key, value);
  return value;
}

function lazyImageCacheSet(key, value) {
  if (lazyImageCache.has(key)) lazyImageCache.delete(key);
  lazyImageCache.set(key, value);
  while (lazyImageCache.size > LAZY_IMAGE_CACHE_MAX) {
    const oldest = lazyImageCache.keys().next().value;
    lazyImageCache.delete(oldest);
  }
}

// IntersectionObserver: loads og:image when a card nears the viewport
let lazyImageObserver = null;

function ensureLazyImageObserver() {
  if (lazyImageObserver) return;
  lazyImageObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const node = entry.target;
      lazyImageObserver.unobserve(node);
      const url = node.dataset.lazyImageUrl;
      if (!url) return;
      loadLazyImage(node, url);
    });
  }, { rootMargin: "400px" });
}

function scheduleLazyImage(node, articleUrl) {
  if (!articleUrl) return;
  const cached = lazyImageCacheGet(articleUrl);
  if (cached !== undefined) {
    if (cached) applyLazyImage(node, cached);
    return;
  }
  ensureLazyImageObserver();
  node.dataset.lazyImageUrl = articleUrl;
  lazyImageObserver.observe(node);
}

async function loadLazyImage(node, articleUrl) {
  const cached = lazyImageCacheGet(articleUrl);
  if (cached !== undefined) {
    if (cached) applyLazyImage(node, cached);
    return;
  }
  try {
    const resp = await fetch(`/api/preview-image?url=${encodeURIComponent(articleUrl)}`);
    if (!resp.ok) { lazyImageCacheSet(articleUrl, null); return; }
    const data = await resp.json();
    const img = data.image || "";
    lazyImageCacheSet(articleUrl, img || null);
    if (img) applyLazyImage(node, img);
  } catch {
    lazyImageCacheSet(articleUrl, null);
  }
}

function applyLazyImage(node, imageUrl) {
  let media = node.querySelector(".media");
  if (!media) {
    media = document.createElement("a");
    media.className = "media";
    media.target = "_blank";
    media.rel = "noreferrer";
    const titleLink = node.querySelector(".title[href]");
    media.href = titleLink?.href || "#";
    media.addEventListener("click", () => {
      const item = findItemById(node.dataset.itemId);
      if (item) tryMarkRead(item, node);
    });
    node.insertBefore(media, node.firstChild);
  }

  let img = media.querySelector("img");
  if (!img) {
    img = document.createElement("img");
    img.loading = "lazy";
    media.appendChild(img);
  }
  const item = findItemById(node.dataset.itemId);
  img.src = imageUrl;
  img.onerror = () => {
    media.remove();
    node.classList.remove("has-image");
    node.classList.remove("lazy-image-loaded");
  };

  node.classList.add("has-image");
  node.classList.add("lazy-image-loaded");
}

// =========================================================================
// On-demand translation (IntersectionObserver triggers per visible card)
// =========================================================================

let translationObserver = null;
const translationQueue = new Map(); // sourceKey -> item[]
let translationFlushId = null;

function ensureTranslationObserver() {
  if (translationObserver) return;
  translationObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const node = entry.target;
      translationObserver.unobserve(node);
      enqueueTranslation(node);
    });
  }, { rootMargin: "200px" });
}

function enqueueTranslation(node) {
  const item = findItemById(node.dataset.itemId);
  if (!item || item._translateRequested) return;
  if (!shouldTranslateSource(item.source)) return;

  item._translateRequested = true;

  if (!translationQueue.has(item.source)) {
    translationQueue.set(item.source, []);
  }
  translationQueue.get(item.source).push(item);

  if (translationFlushId === null) {
    translationFlushId = requestAnimationFrame(flushTranslationQueue);
  }
}

function flushTranslationQueue() {
  translationFlushId = null;
  for (const [sourceKey, items] of translationQueue) {
    translationQueue.delete(sourceKey);
    translateVisible(sourceKey, items);
  }
}

/** (Re)observe all on-screen cards that still need translation.  Safe to
 *  call after any render — disconnects first so removed nodes don't leak. */
function observeCardsForTranslation() {
  ensureTranslationObserver();
  translationObserver.disconnect();
  feedCards().forEach((node) => {
    const item = findItemById(node.dataset.itemId);
    if (item && !item._translateRequested && shouldTranslateSource(item.source)) {
      translationObserver.observe(node);
    }
  });
}

// =========================================================================
// Rendering: Columns & skeletons
// =========================================================================

function renderColumnBody(column) {
  const frag = document.createDocumentFragment();
  column.items.forEach((item) => frag.append(renderArticle(item)));
  return frag;
}

/** Build a column's masthead: brand tile + name/tagline + item count. */
function buildColumnHead(meta, count) {
  const head = document.createElement("div");
  head.className = "column-head";

  const mark = document.createElement("span");
  mark.className = "column-mark";
  mark.textContent = meta.mark || (meta.label || "?").slice(0, 1);
  mark.setAttribute("aria-hidden", "true");

  const heading = document.createElement("span");
  heading.className = "column-heading";

  const name = document.createElement("span");
  name.className = "column-name";
  name.textContent = meta.label || "";
  heading.append(name);

  if (meta.tagline) {
    const tagline = document.createElement("span");
    tagline.className = "column-tagline";
    tagline.textContent = meta.tagline;
    heading.append(tagline);
  }

  const countEl = document.createElement("b");
  countEl.className = "column-count";
  countEl.textContent = count;

  head.append(mark, heading, countEl);
  return head;
}

/** Build an empty column shell (masthead + scrollable card list). */
function buildColumnElement(meta, count) {
  const columnEl = document.createElement("section");
  columnEl.className = "column";
  columnEl.dataset.source = meta.key;
  if (meta.persona) columnEl.dataset.persona = meta.persona;
  columnEl.style.setProperty("--accent", meta.accent || "#191b1f");

  const list = document.createElement("div");
  list.className = "column-list";

  columnEl.append(buildColumnHead(meta, count), list);
  return { columnEl, list };
}

function renderSkeletonColumns() {
  const sources = activeGroupSources();
  const frag = document.createDocumentFragment();

  sources.forEach((source) => {
    const { columnEl, list } = buildColumnElement(source, "-");
    for (let i = 0; i < 5; i++) {
      const sk = document.createElement("div");
      sk.className = "story-skeleton";
      sk.innerHTML = '<div class="skeleton-line w70 h18"></div><div class="skeleton-line w90"></div><div class="skeleton-line w40"></div>';
      list.appendChild(sk);
    }
    frag.append(columnEl);
  });

  return frag;
}

function renderColumns() {
  els.feed.replaceChildren();

  // Show skeleton while loading with no data to display
  if (state.loading && !state.items.length) {
    els.feed.append(renderSkeletonColumns());
    return;
  }

  const columns = groupColumns();
  if (!columns.length) return;

  const frag = document.createDocumentFragment();

  columns.forEach((col) => {
    const { columnEl, list } = buildColumnElement({
      key: col.source,
      label: col.label,
      accent: col.accent,
      persona: col.persona,
      mark: col.mark,
      tagline: col.tagline,
    }, sourceCount(col.source));

    list.append(renderColumnBody(col));
    frag.append(columnEl);
  });

  els.feed.append(frag);
  restoreSelection();
}

function renderErrors(errors = []) {
  if (!errors.length) {
    els.error.hidden = true;
    els.error.textContent = "";
    return;
  }
  const names = errors.map((e) => SOURCES.find((s) => s.key === e.source)?.label || e.source);
  els.error.hidden = false;
  els.error.textContent = `部分来源暂时不可用：${names.join("、")}`;
}

// =========================================================================
// Incremental column update (avoids full re-render flicker during streaming)
// =========================================================================

/** Update a single column in place without rebuilding the entire feed.
 *  Called when a source event arrives so only that column's cards are
 *  (re)rendered — the rest of the DOM (and scroll positions) are left
 *  untouched. */
function updateColumn(sourceKey) {
  const col = groupColumns().find((c) => c.source === sourceKey);
  if (!col) return;

  const columnEl = els.feed.querySelector(`.column[data-source="${sourceKey}"]`);
  if (!columnEl) {
    render();
    return;
  }

  const countEl = columnEl.querySelector(".column-count");
  if (countEl) countEl.textContent = sourceCount(col.source);

  const list = columnEl.querySelector(".column-list");
  if (list) list.replaceChildren(renderColumnBody(col));

  addExpandButtons();
  restoreSelection();
  observeCardsForTranslation();
}

// =========================================================================
// Expand buttons (placed after layout so we can measure clamp overflow)
// =========================================================================

function addExpandButtons() {
  requestAnimationFrame(() => {
    $$(".story .summary").forEach((summary) => {
      if (!summary.textContent.trim()) return;
      const story = summary.closest(".story");
      if (!story || story.querySelector(".expand-toggle")) return;
      if (summary.scrollHeight <= summary.clientHeight + 1) return;

      const btn = document.createElement("button");
      btn.className = "expand-toggle";
      btn.type = "button";
      btn.textContent = "展开";
      btn.addEventListener("click", () => {
        const expanded = story.classList.toggle("expanded");
        btn.textContent = expanded ? "收起" : "展开";
      });

      // Zhihu: expand in card-stats row
      if (story.classList.contains("story-zhihu")) {
        const stats = story.querySelector(".card-stats");
        if (stats) { stats.appendChild(btn); return; }
      }

      const links = story.querySelector(".links");
      const disc  = links?.querySelector(".discussion");
      if (disc) links.insertBefore(btn, disc);
      else links?.appendChild(btn);
    });
  });
}

// =========================================================================
// Progressive translation updates (partial DOM patch, no full re-render)
// =========================================================================

// Batch translation updates with requestAnimationFrame so a burst of
// cached translate events doesn't thrash the DOM.
const pendingTranslations = [];
let translationRafId = null;

function scheduleTranslationUpdate(itemId, field) {
  pendingTranslations.push({ itemId, field });
  if (translationRafId === null) {
    translationRafId = requestAnimationFrame(flushTranslationUpdates);
  }
}

function flushTranslationUpdates() {
  translationRafId = null;
  const updates = pendingTranslations.splice(0);
  for (const { itemId, field } of updates) {
    updateItemTranslation(itemId, field);
  }
}

/** Guard set — prevents double-fade on the same element while a transition is
 *  already in progress (e.g. title + summary arriving in the same batch). */
const _translatingEls = new Set();

function updateItemTranslation(itemId, field) {
  const node = feedCards().find((n) => n.dataset.itemId === itemId);
  if (!node) return;
  const item = findItemById(itemId);
  if (!item) return;

  if (field === "title") {
    const titleEl = node.querySelector(".title");
    if (!titleEl || _translatingEls.has(titleEl)) return;
    _translatingEls.add(titleEl);
    titleEl.classList.add("translating");
    titleEl.addEventListener("transitionend", () => {
      const badge = titleEl.querySelector(".live-badge");
      titleEl.textContent = toText(item.title || "");
      if (badge) titleEl.appendChild(badge);
      if (item.titleOriginal && item.titleOriginal !== item.title) {
        titleEl.title = item.titleOriginal;
      }
      titleEl.classList.remove("translating");
      _translatingEls.delete(titleEl);
    }, { once: true });
  } else if (field === "summary") {
    const summaryEl = node.querySelector(".summary");
    if (!summaryEl || _translatingEls.has(summaryEl)) return;
    _translatingEls.add(summaryEl);
    summaryEl.classList.add("translating");
    summaryEl.addEventListener("transitionend", () => {
      const summaryText = item.summary || "";
      summaryEl.textContent = toText(summaryText);
      summaryEl.hidden = !summaryText;
      if (item.summaryOriginal && item.summaryOriginal !== item.summary) {
        summaryEl.title = item.summaryOriginal;
      }
      summaryEl.classList.remove("translating");
      _translatingEls.delete(summaryEl);
    }, { once: true });
  }
}

// =========================================================================
// Master render
// =========================================================================

export function render() {
  renderCategoryTabs();
  renderColumns();
  addExpandButtons();
  observeCardsForTranslation();
  if (!els.searchBar?.hidden) applySearchFilter();
}

// =========================================================================
// Scroll-to-top button
// =========================================================================

function initScrollTop() {
  const btn = document.createElement("button");
  btn.className = "scroll-top";
  btn.type = "button";
  btn.innerHTML = "&#8593;";
  btn.setAttribute("aria-label", "回到顶部");
  btn.addEventListener("click", () => {
    $$(".column-list").forEach((list) => list.scrollTo({ top: 0, behavior: "smooth" }));
  });
  document.body.appendChild(btn);

  els.feed.addEventListener("scroll", () => {
    const scrolled = $$(".column-list").some((list) => list.scrollTop > 600);
    btn.classList.toggle("visible", scrolled);
  }, { capture: true, passive: true });
}

// =========================================================================
// Scroll helpers
// =========================================================================

function resetFeedScroll() {
  els.feed.scrollLeft = 0;
  $$(".column-list").forEach((list) => { list.scrollTop = 0; });
}

// ---- Category scroll state preservation --------------------------------

function saveGroupScrollState() {
  const columns = $$(".column-list");
  const colTops = {};
  columns.forEach((list) => {
    const col = list.closest(".column");
    if (col?.dataset.source) colTops[col.dataset.source] = list.scrollTop;
  });
  groupScrollState.set(state.activeGroup, {
    feedLeft: els.feed.scrollLeft,
    colTops,
    selectedId: vim.selectedId,
  });
}

function restoreGroupScrollState() {
  const saved = groupScrollState.get(state.activeGroup);
  if (!saved) return;
  requestAnimationFrame(() => {
    els.feed.scrollLeft = saved.feedLeft || 0;
    if (saved.colTops) {
      $$(".column-list").forEach((list) => {
        const col = list.closest(".column");
        if (col?.dataset.source && saved.colTops[col.dataset.source] != null) {
          list.scrollTop = saved.colTops[col.dataset.source];
        }
      });
    }
    if (saved.selectedId) {
      vim.selectedId = saved.selectedId;
      restoreSelection();
    }
  });
}

function switchGroupWithState(groupKey) {
  saveGroupScrollState();
  setActiveGroup(groupKey);
  render();
  restoreGroupScrollState();
}

// =========================================================================
// AI Summary modal
// =========================================================================

// Focus management for overlay dialogs (a11y: focus move-in, trap, restore)
const focusStack = [];

function trapFocus(e) {
  if (e.key !== "Tab") return;
  const overlay = e.currentTarget;
  const f = [...overlay.querySelectorAll(
    'a[href],button:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"])'
  )].filter((el) => el.offsetParent !== null);
  if (!f.length) return;
  const first = f[0];
  const last  = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

function mountOverlay(overlay) {
  focusStack.push(document.activeElement);
  overlay.tabIndex = -1;
  overlay.addEventListener("keydown", trapFocus);
}

function unmountOverlay(overlay) {
  overlay.removeEventListener("keydown", trapFocus);
  const prev = focusStack.pop();
  if (prev && typeof prev.focus === "function") {
    try { prev.focus(); } catch { /* ignore */ }
  }
}

function dismissSummaryModal() {
  if (summaryState.modal) {
    unmountOverlay(summaryState.modal);
    summaryState.modal.remove();
    summaryState.modal = null;
  }
}

/** Format the summary metadata line: generation time + coverage. */
function buildSummaryMeta() {
  const meta = summaryState.meta;
  if (!meta) return "";

  const parts = [];
  if (meta.generatedAt) {
    const date = new Date(meta.generatedAt);
    if (!Number.isNaN(date.getTime())) {
      const pad = (n) => String(n).padStart(2, "0");
      parts.push(`${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`);
    }
  }
  if (meta.itemCount) parts.push(`基于 ${meta.itemCount} 条新闻`);
  if (meta.sourceCount) parts.push(`${meta.sourceCount} 个来源`);

  if (!parts.length) return "";
  return `<div class="summary-meta">${parts
    .map((part) => `<span>${escapeHtml(part)}</span>`)
    .join('<span class="summary-meta-sep" aria-hidden="true">·</span>')}</div>`;
}

function buildSummaryBody() {
  if (summaryState.error) {
    return `<div class="summary-text summary-error">${escapeHtml(summaryState.error)}</div>`;
  }
  if (summaryState.loading) {
    const meta = summaryState.meta;
    const hint = meta
      ? `<div class="summary-meta">正在汇总 ${meta.itemCount || "…"} 条新闻 · ${meta.sourceCount || "…"} 个来源…</div>`
      : "";
    const partial = summaryState.text || "";
    return partial
      ? `${hint}<div class="summary-text streaming">${escapeHtml(partial).replace(/\n/g, '<br>')}<span class="summary-cursor">|</span></div>`
      : `${hint}<div class="summary-skeleton">
           <div class="summary-sk-line"></div>
           <div class="summary-sk-line short"></div>
           <div class="summary-sk-line"></div>
           <div class="summary-sk-line short"></div>
           <div class="summary-sk-line medium"></div>
         </div>`;
  }
  if (summaryState.text) {
    const { toc, html } = parseSummary(summaryState.text);
    const nav = toc.length > 1
      ? `<nav class="summary-toc" aria-label="板块导航">${toc.map((s) =>
          `<button class="toc-chip" type="button" data-target="${s.id}">${s.label}</button>`
        ).join("")}</nav>`
      : "";
    return `${buildSummaryMeta()}${nav}<div class="summary-text">${html}</div>
      <div class="summary-note">由 DeepSeek 生成，内容可能有误，请以原文为准。</div>`;
  }
  return '<div class="summary-text">当前没有可总结的内容。</div>';
}

// Parse the streamed markdown-ish text into section blocks.
// Returns { toc: [{id,label}], html: string }.
function parseSummary(text) {
  let html = escapeHtml(text);

  // Citations: [0] [1][2] -> inline badges
  html = html.replace(/\[(\d+)\]/g, (_m, num) => {
    const src = summaryState.sources[num];
    if (!src?.url) return `[${num}]`;
    return `<a class="cite-badge" href="${escapeHtml(src.url)}" target="_blank" rel="noreferrer" style="--cite-color:${escapeHtml(src.accent)}" title="${escapeHtml(src.label)}">${escapeHtml(src.short)}</a>`;
  });

  // Cluster consecutive badges
  html = html.replace(/((?:<a class="cite-badge"[^>]*>.*?<\/a>[^\S\n]*)+)/g, '<span class="cite-cluster">$1</span>');

  // Bold (**heading**)
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

  // Sections split by double-newline
  const sections = html.split(/\n\n+/);
  const toc = [];
  const blocks = sections.map((section, i) => {
    section = section.trim();
    if (!section) return "";

    const lines = section.split(/\n/);
    const heading = lines[0].trim();
    const bodyLines = lines.slice(1);
    const id = `sum-sec-${i}`;
    const plainHeading = heading.replace(/<[^>]+>/g, "").trim();
    if (heading) toc.push({ id, label: plainHeading });

    let sectionClass = "";
    if (plainHeading.includes("今日概览")) sectionClass = " summary-overview";
    else if (plainHeading.includes("深度分析")) sectionClass = " summary-deep";

    if (!bodyLines.length) {
      return `<div class="summary-section${sectionClass}" id="${id}">${heading}</div>`;
    }

    // Bullet lines ("- "/"• ") become <li>; other lines become <p> (e.g. Leaders analysis).
    let body = "";
    let bullets = [];
    const flush = () => {
      if (bullets.length) { body += `<ul>${bullets.join("")}</ul>`; bullets = []; }
    };
    for (const line of bodyLines) {
      const t = line.trim();
      if (!t) continue;
      if (/^[-•]\s*/.test(t)) {
        bullets.push(`<li>${t.replace(/^[-•]\s*/, "")}</li>`);
      } else {
        flush();
        body += `<p>${t}</p>`;
      }
    }
    flush();

    return `<div class="summary-section${sectionClass}" id="${id}">${heading}${body}</div>`;
  });

  return { toc, html: blocks.filter(Boolean).join("") };
}

function renderSummaryMarkdown(text) {
  return parseSummary(text).html;
}

function refreshModalBody() {
  if (!summaryState.modal) return;
  const body = summaryState.modal.querySelector(".summary-card-body");
  if (body) body.innerHTML = buildSummaryBody();

  const title = summaryState.modal.querySelector(".summary-title");
  if (title) {
    if (summaryState.loading) {
      title.textContent = 'AI 正在生成今日要闻总结…';
    } else if (summaryState.error) {
      title.textContent = '总结生成失败';
    } else {
      title.textContent = 'AI 今日要闻总结';
    }
  }

  // Sync action button states.
  const refreshBtn = summaryState.modal.querySelector(".summary-refresh");
  if (refreshBtn) refreshBtn.disabled = summaryState.loading;
  const copyBtn = summaryState.modal.querySelector(".summary-copy");
  if (copyBtn) copyBtn.disabled = summaryState.loading || !summaryState.text;

  // Sync the in-modal theme toggle icon with the current theme.
  syncThemeButton(summaryState.modal.querySelector(".summary-theme"));
}

function buildSummaryModal() {
  dismissSummaryModal();

  const modal = document.createElement("div");
  modal.className = "summary-overlay";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "summary-title");
  summaryState.modal = modal;

  const headerText = summaryState.loading
    ? 'AI 正在生成今日要闻总结…'
    : summaryState.error ? '总结生成失败' : 'AI 今日要闻总结';

  modal.innerHTML = `
    <div class="summary-card">
      <div class="summary-card-header">
        <span class="summary-title" id="summary-title">${headerText}</span>
        <div class="summary-actions">
          <button class="summary-action summary-refresh" type="button" aria-label="重新生成" title="重新生成">
            ${refreshIcon()}
          </button>
          <button class="summary-action summary-copy" type="button" aria-label="复制总结" title="复制总结">
            ${copyIcon()}
          </button>
          <button class="summary-action summary-theme" type="button" aria-label="切换夜间模式" title="切换夜间模式">
            ${moonIcon(16)}
          </button>
          <button class="summary-close" type="button" aria-label="关闭">
            ${closeIcon()}
          </button>
        </div>
      </div>
      <div class="summary-card-body">${buildSummaryBody()}</div>
    </div>`;

  modal.querySelector(".summary-close").addEventListener("click", dismissSummaryModal);
  modal.querySelector(".summary-refresh").addEventListener("click", () => regenerateSummary());
  modal.querySelector(".summary-theme").addEventListener("click", () =>
    setTheme(state.theme === "dark" ? "light" : "dark"));

  const copyBtn = modal.querySelector(".summary-copy");
  copyBtn.addEventListener("click", async () => {
    if (!summaryState.text) return;
    try {
      await navigator.clipboard.writeText(summaryState.text);
      copyBtn.classList.add("copied");
      copyBtn.title = "已复制";
      copyBtn.setAttribute("aria-label", "已复制");
      setTimeout(() => {
        copyBtn.classList.remove("copied");
        copyBtn.title = "复制总结";
        copyBtn.setAttribute("aria-label", "复制总结");
      }, 1500);
    } catch { /* clipboard unavailable */ }
  });
  modal.addEventListener("click", (e) => {
    if (e.target === modal) dismissSummaryModal();
  });

  // TOC chip clicks (delegated) -> scroll to section
  const body = modal.querySelector(".summary-card-body");
  body.addEventListener("click", (e) => {
    const chip = e.target.closest(".toc-chip");
    if (!chip) return;
    const target = body.querySelector(`#${chip.dataset.target}`);
    target?.scrollIntoView({ block: "start", behavior: "smooth" });
  });

  document.body.appendChild(modal);
  mountOverlay(modal);
  modal.querySelector(".summary-close").focus();

  // Sync action-button disabled states
  refreshModalBody();

  return modal;
}

function openSummaryModal() {
  buildSummaryModal();
}

function onSummaryClick() {
  if (!summaryState.loading && !summaryState.text) {
    startSummaryFetch();
  }
  openSummaryModal();
}

function updateSummaryButton() {
  const btn = els.summaryButton;
  btn.classList.toggle("summary-loading", summaryState.loading);
  btn.classList.toggle("summary-done", !summaryState.loading && !!summaryState.text);
  if (summaryState.loading) {
    btn.setAttribute("aria-label", "AI 总结生成中...");
    btn.title = "AI 总结生成中...";
  } else if (summaryState.text) {
    btn.setAttribute("aria-label", "AI 今日要闻总结（已完成）");
    btn.title = "AI 今日要闻总结（已完成）";
  } else {
    btn.setAttribute("aria-label", "AI 总结今日要闻");
    btn.title = "AI 总结今日要闻";
  }
}

// =========================================================================
// Keyboard navigation (vim-style)
// =========================================================================

const vim = { selectedId: null, pendingG: false, gTimer: null };
const HEADER_OFFSET = 84;

function feedCards()     { return $$(".story"); }
function columnEls()     { return $$(".column"); }
function cardsIn(col)    { return col ? [...col.querySelectorAll(".story")] : []; }

function cardIndexById(cards, id) {
  return id ? cards.findIndex((n) => n.dataset.itemId === id) : -1;
}

function firstVisibleColumn() {
  const vW = window.innerWidth;
  // Prefer the first visible column that actually has article cards
  for (const col of columnEls()) {
    const r = col.getBoundingClientRect();
    if (r.right > 8 && r.left < vW && col.querySelector(".story")) return col;
  }
  // Fallback: first visible column (even if skeleton)
  for (const col of columnEls()) {
    const r = col.getBoundingClientRect();
    if (r.right > 8 && r.left < vW) return col;
  }
  return columnEls()[0] || null;
}

function focusedColumn() {
  if (vim.selectedId) {
    const node = feedCards().find((n) => n.dataset.itemId === vim.selectedId);
    if (node) return node.closest(".column");
  }
  return firstVisibleColumn();
}

function focusedColumnList() {
  return focusedColumn()?.querySelector(".column-list") || null;
}

function firstCardInColumn(col) {
  const list  = col?.querySelector(".column-list");
  const cards = cardsIn(col);
  if (!list || !cards.length) return null;
  const top = list.getBoundingClientRect().top;
  for (const card of cards) {
    if (card.getBoundingClientRect().bottom > top + 4) return card;
  }
  return cards[cards.length - 1];
}

function paintSelection(node) {
  $$(".story.selected").forEach((el) => { if (el !== node) el.classList.remove("selected"); });
  if (node) node.classList.add("selected");
}

function clearSelection() {
  vim.selectedId = null;
  paintSelection(null);
}

function restoreSelection() {
  if (!vim.selectedId) return;
  const cards = feedCards();
  const idx = cardIndexById(cards, vim.selectedId);
  if (idx === -1) clearSelection();
  else paintSelection(cards[idx]);
}

function selectCard(node, { scroll = true } = {}) {
  if (!node) { clearSelection(); return; }
  vim.selectedId = node.dataset.itemId || null;
  paintSelection(node);
  if (!scroll) return;
  const r = node.getBoundingClientRect();
  const offscreen = r.top < HEADER_OFFSET || r.bottom > window.innerHeight - 16 ||
                    r.left < 0 || r.right > window.innerWidth;
  if (offscreen) node.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
}

function moveSelection(dir) {
  const col   = focusedColumn();
  const cards = cardsIn(col);
  if (!cards.length) return;
  const current = cards.findIndex((n) => n.dataset.itemId === vim.selectedId);
  if (current === -1) { selectCard(firstCardInColumn(col)); return; }
  selectCard(cards[Math.min(Math.max(current + dir, 0), cards.length - 1)]);
}

function switchColumn(dir) {
  const cols = columnEls();
  if (!cols.length) return;
  let idx = cols.indexOf(focusedColumn());
  if (idx === -1) idx = 0;
  const next = cols[Math.min(Math.max(idx + dir, 0), cols.length - 1)];
  next.scrollIntoView({ inline: "start", block: "nearest", behavior: "smooth" });
  selectCard(firstCardInColumn(next), { scroll: false });
}

function openSelected() {
  const cards = feedCards();
  const idx = cardIndexById(cards, vim.selectedId);
  if (idx === -1) return;
  const node = cards[idx];
  const link = node.querySelector(".title[href]");
  if (!link?.href) return;
  const item = findItemById(vim.selectedId);
  if (item) tryMarkRead(item, node);
  const a = document.createElement("a");
  a.href = link.href;
  a.target = "_blank";
  a.rel = "noreferrer";
  a.click();
}

function cycleGroup(dir) {
  const idx = SOURCE_GROUPS.findIndex((g) => g.key === state.activeGroup);
  const next = SOURCE_GROUPS[(idx + dir + SOURCE_GROUPS.length) % SOURCE_GROUPS.length];
  if (next.key === state.activeGroup) return;
  switchGroupWithState(next.key);
}

function isTypingTarget(el) {
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
}

// ---- Search / filter ---------------------------------------------------

function openSearch() {
  state.searchQuery = "";
  els.searchBar.hidden = false;
  els.searchInput.value = "";
  els.searchCount.hidden = true;
  els.searchInput.focus();
  applySearchFilter();
}

function closeSearch() {
  state.searchQuery = "";
  els.searchBar.hidden = true;
  els.searchInput.value = "";
  els.searchCount.hidden = true;
  els.searchInput.blur();
  applySearchFilter();
}

function applySearchFilter() {
  const query = (els.searchInput.value || "").trim().toLowerCase();
  state.searchQuery = query;

  let totalVisible = 0;
  let totalAll = 0;

  columnEls().forEach((col) => {
    const cards = cardsIn(col);
    let colVisible = 0;
    cards.forEach((card) => {
      const titleEl = card.querySelector(".title");
      const title = (titleEl?.textContent || "").toLowerCase();
      const match = !query || title.includes(query);
      card.classList.toggle("hidden-by-search", !match);
      if (match) colVisible++;
    });
    col.classList.toggle("hidden-by-search", colVisible === 0 && cards.length > 0);
    totalVisible += colVisible;
    totalAll += cards.length;
  });

  if (query) {
    els.searchCount.hidden = false;
    els.searchCount.textContent = `${totalVisible}/${totalAll}`;
  } else {
    els.searchCount.hidden = true;
  }
}

function toggleHelp() {
  const existing = document.querySelector(".kbd-help");
  if (existing) { unmountOverlay(existing); existing.remove(); return; }
  const rows = [
    ["j / k", "本列下一篇 / 上一篇"], ["h / l", "上一列 / 下一列"],
    ["Enter", "打开选中文章"], ["1 - 5", "热点 / 综合 / 财经 / 科技 / 体育"],
    ["[ / ]", "上一组 / 下一组"], ["d / u", "本列向下 / 向上半页"],
    ["g g / G", "本列顶部 / 底部"], ["/", "搜索文章"],
    ["t", "明暗主题"], ["r", "刷新"], ["s", "AI 总结"],
    ["Esc", "取消选中 / 关闭"], ["?", "显示 / 隐藏帮助"],
  ];
  const overlay = document.createElement("div");
  overlay.className = "kbd-help";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "kbd-title");
  overlay.innerHTML =
    '<div class="kbd-card">' +
    '<div class="kbd-title" id="kbd-title">键盘快捷键</div>' +
    rows.map((r) => `<div class="kbd-row"><kbd>${r[0]}</kbd><span>${r[1]}</span></div>`).join("") +
    '</div>';
  overlay.addEventListener("click", (e) => { if (e.target === overlay) { unmountOverlay(overlay); overlay.remove(); } });
  document.body.appendChild(overlay);
  mountOverlay(overlay);
  overlay.focus();
}

function handleVimKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;

  if (k === "Escape") {
    if (isTypingTarget(e.target)) e.target.blur();
    const help = document.querySelector(".kbd-help");
    if (help) {
      unmountOverlay(help);
      help.remove();
    }
    dismissSummaryModal();
    clearSelection();
    return;
  }

  if (isTypingTarget(e.target)) return;

  // "/" focuses search (unless already typing in search)
  if (k === "/" && e.target !== els.searchInput) {
    e.preventDefault();
    if (els.searchBar.hidden) openSearch();
    else els.searchInput.focus();
    return;
  }

  if (vim.pendingG && k !== "g") {
    vim.pendingG = false;
    clearTimeout(vim.gTimer);
  }

  switch (k) {
    case "?":  e.preventDefault(); toggleHelp(); break;
    case "Enter": e.preventDefault(); openSelected(); break;
    case "j": case "J": e.preventDefault(); moveSelection(1); break;
    case "k": case "K": e.preventDefault(); moveSelection(-1); break;
    case "h": case "H": case "p": case "P": e.preventDefault(); switchColumn(-1); break;
    case "l": case "L": case "n": case "N": e.preventDefault(); switchColumn(1); break;
    case "[": e.preventDefault(); cycleGroup(-1); break;
    case "]": e.preventDefault(); cycleGroup(1); break;
    case "d": e.preventDefault(); focusedColumnList()?.scrollBy({ top: window.innerHeight * 0.5, behavior: "smooth" }); break;
    case "u": e.preventDefault(); focusedColumnList()?.scrollBy({ top: -window.innerHeight * 0.5, behavior: "smooth" }); break;
    case "G":
      e.preventDefault();
      {
        const col = focusedColumn();
        const list = col?.querySelector(".column-list");
        const cards = cardsIn(col);
        if (list) list.scrollTo({ top: list.scrollHeight, behavior: "smooth" });
        if (cards.length) selectCard(cards[cards.length - 1], { scroll: false });
      }
      break;
    case "g":
      e.preventDefault();
      if (vim.pendingG) {
        vim.pendingG = false;
        clearTimeout(vim.gTimer);
        const col = focusedColumn();
        const list = col?.querySelector(".column-list");
        const cards = cardsIn(col);
        if (list) list.scrollTo({ top: 0, behavior: "smooth" });
        if (cards.length) selectCard(cards[0], { scroll: false });
      } else {
        vim.pendingG = true;
        clearTimeout(vim.gTimer);
        vim.gTimer = setTimeout(() => { vim.pendingG = false; }, 500);
      }
      break;
    case "r": e.preventDefault(); loadFeed(); break;
    case "s": e.preventDefault(); onSummaryClick(); break;
    case "t": e.preventDefault(); setTheme(state.theme === "dark" ? "light" : "dark"); break;
    case "1": e.preventDefault(); if (state.activeGroup !== "hot") switchGroupWithState("hot"); break;
    case "2": e.preventDefault(); if (state.activeGroup !== "general") switchGroupWithState("general"); break;
    case "3": e.preventDefault(); if (state.activeGroup !== "business") switchGroupWithState("business"); break;
    case "4": e.preventDefault(); if (state.activeGroup !== "tech") switchGroupWithState("tech"); break;
    case "5": e.preventDefault(); if (state.activeGroup !== "sports") switchGroupWithState("sports"); break;
  }
}

// =========================================================================
// Wiring: connect api.js callbacks to ui.js functions
// =========================================================================

function setupApiBridge() {
  // Feed state changes
  setFeedStateHandler((action, payload) => {
    switch (action) {
      case "loading":
        render();
        resetFeedScroll();
        break;
      case "render":
        if (payload?.sourceKey) {
          updateColumn(payload.sourceKey);
        } else {
          render();
        }
        break;
      case "translate": scheduleTranslationUpdate(payload.itemId, payload.field); break;
      case "updated": updateLastUpdatedDisplay(); break;
      case "errors":  renderErrors(payload); break;
      case "error":   els.error.hidden = false; els.error.textContent = `无法读取 feed：${payload}`; break;
    }
  });

  // Summary refresh handler
  setSummaryRefreshHandler((action) => {
    switch (action) {
      case "button": updateSummaryButton(); break;
      case "modal":  refreshModalBody(); break;
      case "flash":
        els.summaryButton.classList.add("summary-flash");
        setTimeout(() => els.summaryButton.classList.remove("summary-flash"), 1200);
        break;
    }
  });
}

// =========================================================================
// Event binding
// =========================================================================

function bindEvents() {
  // Theme
  els.theme.addEventListener("click", () =>
    setTheme(state.theme === "dark" ? "light" : "dark"));

  // Keyboard help
  els.helpButton.addEventListener("click", toggleHelp);

  // AI Summary button
  els.summaryButton.addEventListener("click", onSummaryClick);

  // Search
  els.searchButton.addEventListener("click", () => {
    if (els.searchBar.hidden) openSearch();
    else closeSearch();
  });
  els.searchInput.addEventListener("input", applySearchFilter);
  els.searchClose.addEventListener("click", closeSearch);

  // Keyboard
  document.addEventListener("keydown", handleVimKey);
}

// =========================================================================
// Initialization
// =========================================================================

// ---- Last-updated display -----------------------------------------------

function updateLastUpdatedDisplay() {
  if (state.lastUpdated && els.lastUpdated) {
    els.lastUpdated.hidden = false;
    const time = formatRelativeTime(state.lastUpdated);
    // On narrow screens omit the prefix to save space in the topbar
    els.lastUpdated.textContent = window.innerWidth <= 540
      ? time
      : `更新于 ${time}`;
  }
}

let lastUpdatedTimer = null;

function startLastUpdatedTimer() {
  stopLastUpdatedTimer();
  lastUpdatedTimer = setInterval(updateLastUpdatedDisplay, 60000);
}

function stopLastUpdatedTimer() {
  if (lastUpdatedTimer) {
    clearInterval(lastUpdatedTimer);
    lastUpdatedTimer = null;
  }
}

// ---- Initialization -----------------------------------------------------

export function init() {
  cacheElements();
  setupApiBridge();
  bindEvents();
  initScrollTop();
  setTheme(state.theme);
  startLastUpdatedTimer();
  loadFeed();
}
