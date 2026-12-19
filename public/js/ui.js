// =========================================================================
// ui.js — DOM rendering, keyboard navigation, modals & interaction
// =========================================================================

import { $, $$, toText, formatRelativeTime, isLiveTitle, escapeHtml, httpUrl, RequestBudget } from './utils.js';
import { initGlassTabs, syncGlassTabs } from "./liquid-glass-tabs.js";
import {
  state, SOURCES, SOURCE_GROUPS,
  activeGroupSources, setActiveGroup,
  findItemById, markRead, sourceMeta,
  groupColumns, sourceColumn,
  shouldTranslateSource,
  groupScrollState, saveSetting, THEME_STORAGE_KEY, READING_SIZE_KEY,
} from './core.js';

import {
  loadFeed,
  setFeedStateHandler,
  summaryState,
  startSummaryFetch,
  moreBriefingItems,
  setSummaryRefreshHandler,
  translateVisible,
} from './api.js';

// Sources whose cards never render the summary (mirrors styles.css §14).
// Their expand toggle can never appear, so we skip measuring their cards.
const SUMMARY_HIDDEN_SOURCES = new Set([
  "hn", "hupu_nba", "hupu_soccer", "hupu_lol",
  "reuters", "google", "google_zh", "washingtonpost",
]);

// =========================================================================
// DOM references (lazy — resolved after DOM ready)
// =========================================================================

let els = {};
function cacheElements() {
  els = {
    categoryTabs:  $("#categoryTabs"),
    feed:           $("#feed"),
    template:       $("#articleTemplate"),
    summaryButton:  $("#summaryButton"),
    lastUpdated:    $("#lastUpdated"),
    feedStatus:     $("#feedStatus"),
    loadBar:         $("#loadBar"),
    searchBar:      $("#searchBar"),
    searchInput:    $("#searchInput"),
    searchCount:    $("#searchCount"),
    searchClose:    $("#searchClose"),
    errorBox:       $("#errorBox"),
    feedError:      $("#feedError"),
    retryFeed:      $("#retryFeed"),
    searchEmpty:    $("#searchEmpty"),
    clearSearch:    $("#clearSearch"),
  };
}

// =========================================================================
// Shared SVG icons (size in px)
// =========================================================================

function closeIcon(size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>`;
}

// =========================================================================
// Theme
// =========================================================================

const systemDark = matchMedia("(prefers-color-scheme: dark)");
const READING_SIZES = ["standard", "large", "xlarge"];

function applyTheme() {
  const dark = state.themeMode === "dark" || (state.themeMode === "system" && systemDark.matches);
  document.body.classList.toggle("theme-dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  $('meta[name="theme-color"]').content = dark ? "#050911" : "#eef2ff";
}

function setTheme(mode) {
  state.themeMode = mode;
  saveSetting(THEME_STORAGE_KEY, mode);
  applyTheme();
}

function applyReadingSize() {
  if (!READING_SIZES.includes(state.readingSize)) state.readingSize = "standard";
  document.body.classList.toggle("reading-large", state.readingSize === "large");
  document.body.classList.toggle("reading-xlarge", state.readingSize === "xlarge");
}

function setReadingSize(size) {
  state.readingSize = size;
  saveSetting(READING_SIZE_KEY, size);
  applyReadingSize();
  for (const story of cardNodes.values()) recheckExpandToggle(story);
}

function cycleReadingSize() {
  const idx = READING_SIZES.indexOf(state.readingSize);
  setReadingSize(READING_SIZES[(idx + 1) % READING_SIZES.length]);
}

function bindReadingSettings() {
  systemDark.addEventListener("change", () => {
    if (state.themeMode === "system") applyTheme();
  });
}

// =========================================================================
// Rendering: Category tabs
// =========================================================================

const CATEGORY_ICONS = {
  hot: '<path d="M12 3c1.3 2.9-.6 4.5-.6 6.4 0 1.3 1 2.2 2.2 2.2 2 0 3.2-1.5 3.2-3.4 1.9 1.8 3.2 4.2 3.2 6.8a8 8 0 1 1-16 0c0-4.1 3-6.4 5.2-8.6C10.8 4.9 11.8 4 12 3z"/>',
  general: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  business: '<path d="M4 19V5M4 19h16"/><path d="M7 15l4-4 3 3 5-6"/>',
  tech: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  sports: '<path d="M8 4h8v4a4 4 0 0 1-8 0V4z"/><path d="M8 6H5v2a3 3 0 0 0 3 3M16 6h3v2a3 3 0 0 1-3 3M12 12v5M9 21h6"/>',
};

function positionGlider(index, stretch = 0) {
  // The glider occupies the first grid cell. Percentages track tab width
  // through rotation, zoom and resizing without measuring the resting dock.
  els.glider.style.transform =
    `translateX(${index * 100}%) scale(${1 + stretch}, ${1 - stretch * 0.38})`;
}

function attachGlassSpotlight(el) {
  if (!el || el.dataset.spotlight) return;
  el.dataset.spotlight = "1";
  const move = (e) => {
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--gx", `${((e.clientX - rect.left) / rect.width) * 100}%`);
    el.style.setProperty("--gy", `${((e.clientY - rect.top) / rect.height) * 100}%`);
  };
  const clear = () => {
    el.style.removeProperty("--gx");
    el.style.removeProperty("--gy");
  };
  el.addEventListener("pointermove", move, { passive: true });
  el.addEventListener("pointerdown", move, { passive: true });
  el.addEventListener("pointerleave", clear, { passive: true });
}

function setupCategoryDrag() {
  const nav = els.categoryTabs;
  const tabs = [...nav.querySelectorAll(".category-tab")];
  const sheen = document.createElement("span");
  sheen.className = "dock-sheen";
  sheen.setAttribute("aria-hidden", "true");
  nav.prepend(sheen);

  const finePointer = matchMedia("(hover: hover) and (pointer: fine)");
  let bounds;
  let drag = null;
  let frame = 0;
  let pointerX, pointerY;
  let nearest = null;
  let suppressClick = false;

  function measure() {
    const dock = nav.getBoundingClientRect();
    const first = tabs[0].getBoundingClientRect();
    bounds = { dock, start: first.left + first.width / 2, step: first.width };
  }

  function tabPosition(x) {
    const position = (x - bounds.start) / bounds.step;
    return Math.max(0, Math.min(tabs.length - 1, position));
  }

  // A travelling lens: tabs swell as the selection passes over them.
  function paintLens(position) {
    tabs.forEach((tab, i) => {
      const distance = Math.min(1, Math.abs(position - i));
      const near = 1 - distance;
      tab.style.setProperty("--lens", (near * near * (3 - 2 * near)).toFixed(3));
    });
  }

  // Share one frame between the specular reflection and the sliding lens.
  // Pointer samples only update coordinates, including on high-rate mice.
  function paint() {
    frame = 0;
    if (!bounds || drag?.moving) measure();
    const reduced = prefersReducedMotion();
    if (!reduced && finePointer.matches) {
      const x = pointerX - bounds.dock.left;
      const y = pointerY - bounds.dock.top;
      sheen.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    }
    if (!drag?.moving) return;
    const position = tabPosition(pointerX);
    const target = tabs[Math.round(position)];
    if (target !== nearest) {
      nearest?.classList.remove("is-near");
      nearest = target;
      nearest.classList.add("is-near");
    }
    // Widen while spanning two tabs and contract as the lens settles.
    const stretch = reduced ? 0 : 0.035 + 0.13 * Math.abs(Math.sin(Math.PI * position));
    paintLens(position);
    positionGlider(position, stretch);
  }

  function resetDrag() {
    drag = null;
    nav.classList.remove("is-dragging");
    nearest?.classList.remove("is-near");
    nearest = null;
    tabs.forEach((tab) => {
      tab.classList.remove("is-near");
      tab.style.removeProperty("--lens");
    });
  }

  function finish(e) {
    if (!drag) return;
    if (e?.pointerId !== undefined && drag.id !== e.pointerId) return;
    const d = drag;
    const moving = d.moving;
    const x = Number.isFinite(e?.clientX) && e?.clientX !== 0 ? e.clientX : d.lastX;
    resetDrag();
    if (!moving) return;
    if (e?.type === "pointerup" && Number.isFinite(x)) {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 500);
      measure();
      const target = tabs[Math.round(tabPosition(x))].dataset.group;
      if (target !== state.activeGroup) {
        switchGroupWithState(target);
        return;
      }
    }
    positionGlider(tabs.findIndex((tab) => tab.classList.contains("active")));
  }

  nav.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    if (drag) resetDrag();
    suppressClick = false;
    measure();
    drag = { id: e.pointerId, startX: e.clientX, lastX: e.clientX, moving: false };
  });

  nav.addEventListener("pointermove", (e) => {
    if (drag && drag.id !== e.pointerId) return;
    const threshold = e.pointerType === "touch" ? 8 : 4;
    if (drag && !drag.moving && Math.abs(e.clientX - drag.startX) > threshold) {
      drag.moving = true;
      nav.classList.add("is-dragging");
      try { nav.setPointerCapture(e.pointerId); } catch { /* pointer already released */ }
    }
    if (!drag?.moving && (e.pointerType !== "mouse" || !finePointer.matches || prefersReducedMotion())) return;
    if (drag) drag.lastX = e.clientX;
    pointerX = e.clientX;
    pointerY = e.clientY;
    if (!frame) frame = requestAnimationFrame(paint);
  }, { passive: true });

  // A press can end off the dock, in another window, or when the tab loses focus.
  document.addEventListener("pointerup", finish, true);
  document.addEventListener("pointercancel", finish, true);
  window.addEventListener("blur", () => finish({ type: "blur" }));
  document.addEventListener("visibilitychange", () => { if (document.hidden) finish({ type: "cancel" }); });
  nav.addEventListener("lostpointercapture", (e) => { if (e.target === nav) finish(e); });
  window.addEventListener("resize", () => { bounds = null; });
  nav.addEventListener("click", (e) => {
    if (!suppressClick || e.detail === 0) return;
    e.preventDefault();
    e.stopPropagation();
    suppressClick = false;
  }, true);
}

function buildCategoryIcon(key) {
  const icon = document.createElement("span");
  icon.className = "category-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${CATEGORY_ICONS[key] || CATEGORY_ICONS.general}</svg>`;
  return icon;
}

let glassTabsInited = false;

function renderCategoryTabs() {
  const tabs = els.categoryTabs;
  if (!tabs.querySelector(".category-tab")) {
    for (const group of SOURCE_GROUPS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "category-tab";
      button.dataset.group = group.key;
      const label = document.createElement("span");
      label.className = "category-tab-label";
      label.textContent = group.label;
      const highlight = document.createElement("span");
      highlight.className = "category-tab-highlight";
      highlight.dataset.lgHighlight = "";
      highlight.setAttribute("aria-hidden", "true");
      button.append(highlight, buildCategoryIcon(group.key), label);
      button.addEventListener("click", () => {
        if (state.activeGroup !== group.key) switchGroupWithState(group.key);
      });
      tabs.append(button);
    }
    const glider = document.createElement("span");
    glider.className = "category-glider";
    glider.setAttribute("aria-hidden", "true");
    els.glider = glider;
    tabs.style.setProperty("--tab-count", SOURCE_GROUPS.length);
    tabs.prepend(glider);
  }
  for (const button of tabs.querySelectorAll(".category-tab")) {
    const active = button.dataset.group === state.activeGroup;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active);
  }
  positionGlider(SOURCE_GROUPS.findIndex((group) => group.key === state.activeGroup));
  if (!glassTabsInited) {
    glassTabsInited = true;
    if (!initGlassTabs(tabs)) setupCategoryDrag();
  }
  syncGlassTabs(true);
}

// =========================================================================
// Rendering: Article cards
// =========================================================================

const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
function prefersReducedMotion() { return motionPreference.matches; }

/** Fade a text node out, swap its content, then fade it back in. */
function swapText(element, apply) {
  if (!element || !element.textContent.trim() || prefersReducedMotion()) {
    apply();
    return;
  }
  const token = String(Math.random());
  element.dataset.swapToken = token;
  element.classList.add("is-swapping");
  setTimeout(() => {
    if (element.dataset.swapToken !== token) return;
    apply();
    requestAnimationFrame(() => element.classList.remove("is-swapping"));
  }, 120);
}

// Play image entrances only when the card is actually visible. Feed images
// in off-screen columns often finish downloading early; without this the
// animation would silently run before the user swipes to that column.
let cardRevealObserver = null;

function whenCardVisible(node, callback) {
  const rect = node.getBoundingClientRect();
  const inView = rect.bottom > 0 && rect.top < window.innerHeight
    && rect.right > 0 && rect.left < window.innerWidth;
  if (inView) {
    requestAnimationFrame(callback);
    return;
  }
  if (!cardRevealObserver) {
    cardRevealObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        const node = entry.target;
        if (!node.isConnected) {
          cardRevealObserver.unobserve(node);
          return;
        }
        if (!entry.isIntersecting) return;
        cardRevealObserver.unobserve(node);
        node.dispatchEvent(new Event("card-visible"));
      });
    }, { rootMargin: "0px" });
  }
  let done = false;
  const reveal = () => {
    if (done) return;
    done = true;
    clearTimeout(fallback);
    cardRevealObserver?.unobserve(node);
    callback();
  };
  node.addEventListener("card-visible", reveal, { once: true });
  cardRevealObserver.observe(node);
  // Safety net: never leave a bitmap hidden because an observer missed.
  const fallback = setTimeout(reveal, 1800);
}

/** Show the bitmap once its card enters the viewport. */
function setupImageReveal(node, media, img, onReveal) {
  media.classList.add("is-loading");
  img.classList.remove("is-loaded");

  const reveal = () => {
    if (!node.isConnected) return;
    whenCardVisible(node, () => {
      img.classList.add("is-loaded");
      media.classList.remove("is-loading");
      node.classList.add("image-ready");
      onReveal?.();
    });
  };

  if (img.complete && img.naturalWidth > 0) {
    queueMicrotask(reveal);
    return;
  }

  // Reveal as soon as the bitmap is available. Waiting on decode() can hang
  // for cross-origin images in some browsers, leaving the photo invisible.
  img.addEventListener("load", reveal, { once: true });
  img.addEventListener("error", () => {
    media.classList.remove("is-loading");
  }, { once: true });
}

// Only cards in the mounted group are indexed. Streamed translations can
// patch a single card without walking every column on each frame.
const cardNodes = new Map();

function renderArticle(item) {
  const node   = els.template.content.firstElementChild.cloneNode(true);
  const articleUrl = httpUrl(item.url);
  const discussionUrl = httpUrl(item.discussionUrl);
  const mainUrl = articleUrl || discussionUrl;
  const imageUrl = httpUrl(item.image);
  const hasImage = state.withImages && Boolean(imageUrl);
  const sourceKey = item.source || "";

  node.dataset.itemId = item.id || "";
  if (sourceKey) node.classList.add(`story-${sourceKey}`);
  node.classList.toggle("has-image",  hasImage);
  node.classList.toggle("read",       state.readIds.has(item.id));
  node.style.setProperty(
    "--source-color",
    item.accent || sourceMeta(item.source)?.accent || "#191b1f"
  );

  // --- Media (image) ---
  const media = node.querySelector(".media");
  const img   = node.querySelector("img");
  if (hasImage) {
    if (mainUrl) media.href = mainUrl;
    media.tabIndex = -1;
    media.setAttribute("aria-label", item.title || "打开文章");
    media.addEventListener("click", () => tryMarkRead(item, node));
    img.src = imageUrl;
    img.alt = toText(item.title || "");
    img.decoding = "async";
    setupImageReveal(node, media, img);
    img.onerror = () => {
      media.remove();
      node.classList.remove("has-image");
    };
  } else {
    media.remove();
  }

  // --- Time (rendered in the links row) ---
  const time = node.querySelector("time");
  time.textContent = formatRelativeTime(item.publishedAt);
  if (item.publishedAt) time.dateTime = item.publishedAt;

  // --- Title ---
  const title = node.querySelector(".title");
  if (mainUrl) title.href = mainUrl;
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
  if (!summaryText || SUMMARY_HIDDEN_SOURCES.has(sourceKey)) {
    node.dataset.noExpand = "1";
  }
  if (item.summaryOriginal && item.summaryOriginal !== item.summary) {
    summary.title = item.summaryOriginal;
  }

  // --- Editorial kicker: section + byline from the source feed ---
  addCardKicker(node, item);

  // --- Links row ---
  const links = node.querySelector(".links");

  // --- Source-specific features ---
  buildSourceFeatures(node, item, sourceKey, links);

  // --- Discussion link ---
  const discussion = node.querySelector(".discussion");
  if (discussionUrl && discussionUrl !== mainUrl && sourceKey !== "hn") {
    discussion.href = discussionUrl;
    discussion.addEventListener("click", () => tryMarkRead(item, node));
  } else {
    discussion.remove();
  }

  if (sourceKey === "hn") node.querySelector(".card-stats")?.prepend(time);

  cardNodes.set(item.id, node);
  if (!hasImage && state.withImages && articleUrl && new URL(articleUrl).hostname !== "news.google.com") {
    scheduleLazyImage(node, articleUrl);
  }
  if (!item._translated && shouldTranslateSource(sourceKey)) {
    ensureTranslationObserver();
    translationObserver.observe(node);
  }
  if (!node.dataset.noExpand) {
    ensureExpandObserver();
    if (expandObserver) expandObserver.observe(node);
    else requestAnimationFrame(() => queueExpandMeasure(node));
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
    const discUrl  = httpUrl(item.discussionUrl) || httpUrl(item.url);

    if (score !== null) {
      const pts = document.createElement("span");
      pts.className = "stat-badge points";
      pts.textContent = `▲ ${score}`;
      badgeGroup.appendChild(pts);
    }
    if (comments !== null && discUrl) {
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
      const publisherUrl = httpUrl(item.publisherUrl);
      const badge = document.createElement(publisherUrl ? "a" : "span");
      badge.className = "publisher-badge";
      badge.textContent = publisher;
      if (publisherUrl) {
        badge.href = publisherUrl;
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
    const url = httpUrl(item.url);
    const comm = document.createElement(url ? "a" : "span");
    comm.className = "stat-badge replies";
    if (url) {
      comm.href = url;
      comm.target = "_blank";
      comm.rel = "noreferrer";
      comm.addEventListener("click", () => tryMarkRead(item, node));
    }
    const replyStr = comments >= 10000
      ? `${(comments / 10000).toFixed(1)} 万回复`
      : `${comments} 回复`;
    comm.textContent = `💬 ${replyStr}`;
    statsEl.appendChild(comm);
  }

  if (statsEl.children.length) {
    links.insertAdjacentElement("beforebegin", statsEl);
  }
}

function buildSourceFeatures(node, item, sourceKey, links) {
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
const pendingPreviews = new Map();
const previewQueue = new Map(); // connected card -> article URL
const previewBudget = new RequestBudget();
const PREVIEW_CONCURRENCY = 4;
let previewTimer = null;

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

function scheduleLazyImage(node, articleUrl) {
  const cached = lazyImageCacheGet(articleUrl);
  if (cached === null) return;
  node.dataset.lazyImageUrl = articleUrl;
  if (cached) { applyLazyImage(node, cached); return; }
  lazyImageObserver ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && target.isConnected) previewQueue.set(target, target.dataset.lazyImageUrl);
      else previewQueue.delete(target);
    }
    pumpPreviews();
  }, { rootMargin: "240px 0px" });
  lazyImageObserver.observe(node);
}

function pumpPreviews() {
  clearTimeout(previewTimer);
  for (const [node, url] of previewQueue) {
    if (!node.isConnected) { previewQueue.delete(node); continue; }
    let request = pendingPreviews.get(url);
    const cached = lazyImageCacheGet(url);
    if (cached === undefined && !request) {
      if (pendingPreviews.size >= PREVIEW_CONCURRENCY) continue;
      const delay = previewBudget.delay();
      if (delay) {
        previewTimer = setTimeout(pumpPreviews, delay);
        break;
      }
      previewBudget.record();
      request = fetchPreviewImage(url).finally(() => {
        pendingPreviews.delete(url);
        pumpPreviews();
      });
      pendingPreviews.set(url, request);
    }
    lazyImageObserver.unobserve(node);
    previewQueue.delete(node);
    if (cached) applyLazyImage(node, cached);
    else request?.then((img) => {
      if (!node.isConnected) return;
      if (img) applyLazyImage(node, img);
      else if (img === undefined && !node.dataset.previewRetried) {
        node.dataset.previewRetried = "1";
        lazyImageObserver.observe(node);
      }
    });
  }
}

async function fetchPreviewImage(url) {
  try {
    const resp = await fetch("/api/preview-image?url=" + encodeURIComponent(url), {
      signal: AbortSignal.timeout?.(15000),
    });
    if (resp.status === 429) previewBudget.pause(resp);
    if (!resp.ok) return resp.status === 429 ? undefined : null;
    const img = httpUrl((await resp.json()).image) || null;
    lazyImageCacheSet(url, img);
    return img;
  } catch {
    return null;
  }
}

/** Expand a lazily-added top image from zero height so the copy glides down. */
function expandPreviewMedia(media) {
  const clear = () => {
    media.style.height = "";
    media.style.opacity = "";
    media.style.transition = "";
  };
  if (prefersReducedMotion()) {
    clear();
    return;
  }
  const width = media.getBoundingClientRect().width;
  if (!width) {
    clear();
    return;
  }
  const target = Math.round(width * 9 / 16);
  media.style.height = "0px";
  media.style.opacity = "0";
  void media.offsetHeight;
  requestAnimationFrame(() => {
    media.style.transition =
      "height 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease";
    media.style.height = `${target}px`;
    media.style.opacity = "1";
  });
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    media.removeEventListener("transitionend", onEnd);
    clear();
  };
  const onEnd = (e) => {
    if (e.propertyName === "height") finish();
  };
  media.addEventListener("transitionend", onEnd);
  setTimeout(finish, 500);
}

function applyLazyImage(node, imageUrl) {
  const item = findItemById(node.dataset.itemId);
  if (!item || node.querySelector(".media")) return;
  const media = document.createElement("a");
  media.className = "media";
  media.target = "_blank";
  media.rel = "noreferrer";
  media.tabIndex = -1;
  media.href = node.dataset.lazyImageUrl;
  media.setAttribute("aria-label", item.title || "打开文章");
  media.addEventListener("click", () => tryMarkRead(item, node));

  const img = document.createElement("img");
  img.loading = "eager";
  img.decoding = "async";
  img.alt = toText(item.title || "");
  media.appendChild(img);
  media.style.height = "0px";
  media.style.opacity = "0";
  node.insertBefore(media, node.firstChild);
  node.classList.add("has-image");
  img.src = imageUrl;
  setupImageReveal(node, media, img, () => expandPreviewMedia(media));
  img.onerror = () => {
    media.remove();
    node.classList.remove("has-image");
  };
}

// =========================================================================
// On-demand translation (IntersectionObserver triggers per visible card)
// =========================================================================

let translationObserver = null;
const translationBudget = new RequestBudget();
const translationBatches = new Map();
let translationRetries = new WeakMap();
let translationTimer = null;
const TRANSLATION_WINDOW = 500;

function ensureTranslationObserver() {
  if (translationObserver) return;
  translationObserver = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!target.isConnected) continue;
      const item = findItemById(target.dataset.itemId);
      if (!item || item._translated) continue;
      let batch = translationBatches.get(item.source);
      if (!batch) {
        batch = { items: new Set(), first: true, loading: false, due: 0 };
        translationBatches.set(item.source, batch);
      }
      if (!isIntersecting) {
        batch.items.delete(item);
        continue;
      }
      // The first screen goes out immediately. During scroll keep a fixed
      // window so a continuous stream of cards cannot postpone it forever.
      if (!batch.items.size || !batch.due) batch.due = Date.now() + (batch.first ? 0 : TRANSLATION_WINDOW);
      batch.items.add(item);
    }
    flushTranslationQueue();
  }, { rootMargin: "200px" });
}

function flushTranslationQueue() {
  clearTimeout(translationTimer);
  let next = Infinity;
  const now = Date.now();
  for (const [source, batch] of translationBatches) {
    if (batch.loading || !batch.items.size) continue;
    const due = Math.max(batch.due, now + translationBudget.delay());
    const items = [];
    for (const item of batch.items) {
      const ready = Math.max(due, translationRetries.get(item)?.after || 0);
      if (ready > now) next = Math.min(next, ready);
      else items.push(item);
    }
    if (items.length) void sendTranslationBatch(source, batch, items);
  }
  if (Number.isFinite(next)) translationTimer = setTimeout(flushTranslationQueue, Math.max(0, next - now));
}

async function sendTranslationBatch(source, batch, items) {
  batch.loading = true;
  batch.first = false;
  batch.due = 0;
  translationBudget.record();
  const failure = await translateVisible(source, items, !SUMMARY_HIDDEN_SOURCES.has(source));
  if (failure?.status === 429) translationBudget.pause(failure);
  for (const item of items) {
    if (findItemById(item.id) !== item) continue;
    if (item._translated) {
      batch.items.delete(item);
      const node = cardNodes.get(item.id);
      if (node) translationObserver.unobserve(node);
      continue;
    }
    const tries = (translationRetries.get(item)?.tries || 0) + 1;
    const retryable = !failure || failure.status >= 500 || failure.status === 429;
    translationRetries.set(item, {
      tries, after: retryable && tries <= 2 ? Date.now() + 1000 * 2 ** (tries - 1) : Infinity,
    });
  }
  batch.loading = false;
  flushTranslationQueue();
}

// =========================================================================
// Rendering: Columns & skeletons
// =========================================================================

function renderColumnBody(column, animate = false) {
  const frag = document.createDocumentFragment();
  column.items.forEach((item, index) => {
    const node = renderArticle(item);
    // Only the first screenful animates in. Cards below (and in off-screen
    // columns) skip the work entirely and appear immediately when scrolled to.
    if (animate && index < 6) {
      node.classList.add("story-enter");
      node.style.setProperty("--stagger", String(index));
    }
    frag.append(node);
  });
  if (column.items.length) return frag;

  if (state.pendingSources.has(column.source) && !state.sourceUpdates.has(column.source)) {
    for (let i = 0; i < 3; i++) {
      const skeleton = document.createElement("div");
      skeleton.className = "story-skeleton";
      skeleton.setAttribute("aria-hidden", "true");
      // Text-only skeleton for every source — no 16:9 image placeholder, so
      // all columns share one loading style.
      skeleton.innerHTML =
        '<div class="skeleton-body">' +
          '<div class="skeleton-line"></div>' +
          '<div class="skeleton-line h18"></div>' +
          '<div class="skeleton-line w100"></div>' +
          '<div class="skeleton-line w70"></div>' +
        '</div>';
      frag.append(skeleton);
    }
  } else {
    const empty = document.createElement("p");
    empty.className = "column-empty";
    const unavailable = state.sourceErrors.has(column.source)
      || (state.feedError && !state.sourceUpdates.has(column.source));
    empty.textContent = unavailable ? "暂时无法加载此来源" : "暂无文章";
    frag.append(empty);
  }
  return frag;
}

/** Build a column's masthead: brand tile, name, tagline and freshness. */
function buildColumnHead(meta) {
  const head = document.createElement("div");
  head.className = "column-head";

  const mark = document.createElement("span");
  mark.className = "column-mark";
  mark.textContent = meta.mark || (meta.label || "?").slice(0, 1);
  mark.setAttribute("aria-hidden", "true");

  const heading = document.createElement("div");
  heading.className = "column-heading";

  const name = document.createElement("h2");
  name.id = "heading-" + meta.source;
  name.className = "column-name";

  const jump = document.createElement("button");
  jump.type = "button";
  jump.className = "column-jump";
  jump.textContent = meta.label || "";
  jump.title = "回到顶部";
  jump.setAttribute("aria-label", (meta.label || "") + "：回到顶部");
  jump.addEventListener("click", () => {
    const list = jump.closest(".column")?.querySelector(".column-list");
    list?.scrollTo({ top: 0, behavior: scrollBehavior() });
  });
  name.append(jump);
  heading.append(name);

  if (meta.tagline) {
    const tagline = document.createElement("span");
    tagline.className = "column-tagline";
    tagline.textContent = meta.tagline;
    heading.append(tagline);
  }

  const time = document.createElement("time");
  time.className = "column-update";
  const stats = document.createElement("div");
  stats.className = "column-metrics";
  stats.append(time);
  head.append(mark, heading, stats);
  return head;
}

/** Build an empty column shell (masthead + scrollable card list). */
function buildColumnElement(meta) {
  const columnEl = document.createElement("section");
  columnEl.className = "column";
  columnEl.dataset.source = meta.source;
  columnEl.id = "source-" + meta.source;
  columnEl.setAttribute("aria-labelledby", "heading-" + meta.source);
  if (meta.persona) columnEl.dataset.persona = meta.persona;
  columnEl.style.setProperty("--accent", meta.accent || "#191b1f");

  const list = document.createElement("div");
  list.className = "column-list";

  list.tabIndex = 0;
  list.setAttribute("aria-label", meta.label + "文章");
  columnEl.append(buildColumnHead(meta), list);
  updateColumnStatus(columnEl);
  columnResizeObserver?.observe(list);
  list.append(renderColumnBody(meta));
  return columnEl;
}

function updateColumnStatus(column) {
  const key = column.dataset.source;
  const update = state.sourceUpdates.get(key);
  const stale = update?.stale || state.sourceErrors.has(key);
  const time = column.querySelector(".column-update");

  time.hidden = !update?.fetchedAt;
  if (update?.fetchedAt) {
    time.dateTime = update.fetchedAt;
    time.textContent = (stale ? "缓存 · " : "") + formatRelativeTime(update.fetchedAt);
    time.title = "来源更新于 " + new Date(update.fetchedAt).toLocaleString("zh-CN");
  }
  column.classList.toggle("column-stale", Boolean(stale && update));
}

function renderColumns() {
  lazyImageObserver?.disconnect();
  previewQueue.clear();
  clearTimeout(previewTimer);
  cardRevealObserver?.disconnect();
  expandObserver?.disconnect();
  columnResizeObserver?.disconnect();
  translationObserver?.disconnect();
  for (const batch of translationBatches.values()) batch.items.clear();
  clearTimeout(translationTimer);
  pendingExpandMeasures.clear();
  cardNodes.clear();
  els.feed.replaceChildren(...groupColumns().map(buildColumnElement));
}

function renderFeedStatus() {
  const names = [...state.sourceErrors].map((key) =>
    SOURCES.find((source) => source.key === key)?.label || key);
  const message = state.feedError
    ? state.itemsById.size ? "更新中断，已保留当前文章。" : "新闻加载失败，请重试。"
    : names.length ? "暂时无法更新：" + names.join("、") : "";
  els.errorBox.hidden = state.loading || !message;
  if (!els.errorBox.hidden) els.feedError.textContent = message;

  els.feed.setAttribute("aria-busy", state.loading);
  if (els.loadBar) els.loadBar.hidden = !state.loading;
  els.feedStatus.hidden = !state.loading;
  if (state.loading) {
    const complete = SOURCES.length - state.pendingSources.size;
    els.feedStatus.textContent = `更新中 ${complete}/${SOURCES.length}`;
  }
  updateLastUpdatedDisplay();
}

// =========================================================================
// Incremental column update (avoids full re-render flicker during streaming)
// =========================================================================

/** Update a single column in place without rebuilding the entire feed.
 *  Called when a source event arrives so only that column's cards are
 *  (re)rendered — the rest of the DOM (and scroll positions) are left
 *  untouched. */
function updateColumn(col, changed = true) {
  const column = document.getElementById("source-" + col.source);
  if (!column) return;
  updateColumnStatus(column);
  if (!changed) return;

  const list = column.querySelector(".column-list");
  const focused = list.contains(document.activeElement) ? document.activeElement.closest(".story") : null;
  translationBatches.get(col.source)?.items.clear();
  const cards = cardsIn(column);
  for (const card of cards) {
    lazyImageObserver?.unobserve(card);
    previewQueue.delete(card);
    cardRevealObserver?.unobserve(card);
    expandObserver?.unobserve(card);
    translationObserver?.unobserve(card);
    pendingExpandMeasures.delete(card);
    cardNodes.delete(card.dataset.itemId);
  }
  // Keep the scrolling element in place. Insert the real cards immediately,
  // so a fast stream can finish without leaving observers on skeletons.
  list.replaceChildren(renderColumnBody(col, !cards.length));
  if (focused) {
    const card = cardNodes.get(focused.dataset.itemId);
    (card?.querySelector(".title[href]") || list).focus({ preventScroll: true });
  }
}

// =========================================================================
// Expand buttons (measured per visible card, never the whole feed)
// =========================================================================

// Earlier revisions measured every summary after every render. That forced a
// synchronous layout of up to 300 cards — by far the largest main-thread cost
// when switching categories or streaming translations. We now measure a card
// only when it scrolls near the viewport, which also lets content-visibility
// keep the off-screen cards out of layout and paint.
let expandObserver = null;
let expandTimer = null;
const pendingExpandMeasures = new Set();
const columnWidths = new WeakMap();
const columnResizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
  for (const { target, contentRect } of entries) {
    const previous = columnWidths.get(target);
    columnWidths.set(target, contentRect.width);
    if (!contentRect.width || previous === undefined || previous === contentRect.width) continue;
    // Re-arm visibility checks, leaving layout reads to the batched queue.
    for (const story of target.querySelectorAll(".story:not([data-no-expand])")) {
      recheckExpandToggle(story);
    }
  }
});

// Reading scrollHeight forces layout. Doing that as each card scrolls into
// view turns smooth scrolling into a slideshow, so measurements wait until
// the user pauses.
function queueExpandMeasure(story) {
  if (!story.isConnected) return;
  pendingExpandMeasures.add(story);
  clearTimeout(expandTimer);
  expandTimer = setTimeout(flushExpandQueue, 180);
}

function flushExpandQueue() {
  expandTimer = null;
  // Finish every layout read before adding or removing buttons.
  const measurements = [];
  for (const story of pendingExpandMeasures) {
    if (!story.isConnected || story.classList.contains("expanded")) continue;
    const summary = story.querySelector(".summary");
    measurements.push([story, summary.scrollHeight > summary.clientHeight + 1]);
  }
  pendingExpandMeasures.clear();
  for (const [story, clipped] of measurements) updateExpandToggle(story, clipped);
}

function ensureExpandObserver() {
  if (expandObserver || typeof IntersectionObserver === "undefined") return;
  expandObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      expandObserver.unobserve(entry.target);
      queueExpandMeasure(entry.target);
    }
  }, { rootMargin: "300px 0px" });
}

/** Re-measure a card after its summary text changed (translation). */
function recheckExpandToggle(story) {
  if (!story?.isConnected || story.dataset.noExpand === "1") return;
  if (story.classList.contains("expanded")) return;
  if (expandObserver) {
    expandObserver.unobserve(story);
    expandObserver.observe(story);
  } else {
    queueExpandMeasure(story);
  }
}

function updateExpandToggle(story, clipped) {
  const existing = story.querySelector(".expand-toggle");
  if (!clipped) {
    existing?.remove();
    return;
  }
  if (existing) return;

  const btn = document.createElement("button");
  btn.className = "expand-toggle";
  btn.type = "button";
  btn.textContent = "展开";
  btn.setAttribute("aria-expanded", "false");
  btn.addEventListener("click", () => {
    const expanded = story.classList.toggle("expanded");
    btn.textContent = expanded ? "收起" : "展开";
    btn.setAttribute("aria-expanded", String(expanded));
    if (!expanded) recheckExpandToggle(story);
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
}

// =========================================================================
// Progressive translation updates (partial DOM patch, no full re-render)
// =========================================================================

// Batch translation updates with requestAnimationFrame so a burst of
// cached translate events doesn't thrash the DOM.
const pendingTranslations = [];
let translationRafId = null;

function scheduleTranslationUpdate(item, field) {
  pendingTranslations.push({ item, field });
  if (translationRafId === null) {
    translationRafId = requestAnimationFrame(flushTranslationUpdates);
  }
}

function flushTranslationUpdates() {
  translationRafId = null;
  let titlesChanged = false;
  for (const { item, field } of pendingTranslations) {
    const node = cardNodes.get(item.id);
    if (!node || findItemById(item.id) !== item) continue;
    updateItemTranslation(node, item, field);
    if (field === "title") titlesChanged = true;
  }
  pendingTranslations.length = 0;
  if (titlesChanged && state.searchQuery) applySearchFilter();
}

function updateItemTranslation(node, item, field) {
  const element = node.querySelector("." + field);
  if (!element) return;
  const live = element.querySelector(".live-badge");
  const nextText = toText(item[field]);
  const apply = () => {
    element.textContent = nextText;
    if (live) element.append(live);
    if (field === "summary") {
      element.hidden = !item.summary;
      // A translated summary can be longer or shorter; re-check the toggle
      // only for this card, when it is visible.
      recheckExpandToggle(node);
    }
    if (item[field + "Original"]) element.title = item[field + "Original"];
  };
  swapText(element, apply);
}

// =========================================================================
// Master render
// =========================================================================

export function render() {
  renderCategoryTabs();
  renderColumns();
  applySearchFilter();
}

function scrollBehavior() {
  return prefersReducedMotion() ? "auto" : "smooth";
}

// =========================================================================
// Scroll helpers
// =========================================================================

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
  els.feed.scrollLeft = saved.feedLeft;
  for (const column of columnEls()) {
    column.querySelector(".column-list").scrollTop = saved.colTops[column.dataset.source] || 0;
  }
  vim.selectedId = saved.selectedId;
  restoreSelection();
}

function switchGroupWithState(groupKey) {
  saveGroupScrollState();
  setActiveGroup(groupKey);
  vim.selectedId = null;
  render();
  els.feed.scrollLeft = 0;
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
  if (e.shiftKey && (document.activeElement === first || document.activeElement === overlay || !f.includes(document.activeElement))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

function mountOverlay(overlay) {
  const background = [...document.querySelectorAll(
    "body > main, body > nav, body > button, .skip-link, .search-bar"
  )].filter((element) => !element.inert);
  focusStack.push({ previous: document.activeElement, background });
  background.forEach((element) => { element.inert = true; });
  overlay.tabIndex = -1;
  overlay.addEventListener("keydown", trapFocus);
}

function unmountOverlay(overlay) {
  overlay.removeEventListener("keydown", trapFocus);
  const { previous, background } = focusStack.pop();
  background.forEach((element) => { element.inert = false; });
  previous?.focus({ preventScroll: true });
}

function dismissSummaryModal() {
  const modal = summaryState.modal;
  if (!modal || modal.dataset.closing) return;

  modal.dataset.closing = "true";
  summaryState.modal = null;
  summaryState.waiting = false;
  updateSummaryButton();

  const card = modal.querySelector(".summary-card");
  modal.inert = true;
  unmountOverlay(modal);
  const finish = () => modal.remove();

  // Respect reduced-motion: close immediately when animations are disabled.
  if (!card || prefersReducedMotion()) {
    finish();
    return;
  }

  modal.classList.add("is-closing");
  card.addEventListener("animationend", (e) => {
    if (e.animationName === "summary-card-out") finish();
  }, { once: true });
  setTimeout(finish, 260);
}

/** Format the summary metadata line: generation time + coverage. */
function buildSummaryMeta() {
  const meta = summaryState.meta || {};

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
  if (summaryState.partial) parts.push("仅含当时可用的来源");

  if (!parts.length) return "";
  return `<div class="summary-meta">${parts
    .map((part) => `<span>${escapeHtml(part)}</span>`)
    .join('<span class="summary-meta-sep" aria-hidden="true">·</span>')}</div>`;
}

const SUMMARY_SECTIONS = [
  { name: "今日概览", base: 12, weight: 12, chars: 160 },
  { name: "世界大事", base: 26, weight: 12, chars: 120 },
  { name: "中国", base: 39, weight: 12, chars: 120 },
  { name: "科技", base: 52, weight: 12, chars: 120 },
  { name: "财经", base: 65, weight: 12, chars: 120 },
  { name: "深度分析", base: 78, weight: 14, chars: 520 },
];

/** Estimate briefing progress from the ordered section headings in the stream. */
function estimateSummaryProgress() {
  if (summaryState.waiting) return 6;
  if (!summaryState.loading) return 100;
  const draft = summaryState.draft || "";
  if (!draft.trim()) return 8;
  let last = -1;
  for (let i = 0; i < SUMMARY_SECTIONS.length; i++) {
    if (draft.includes("**" + SUMMARY_SECTIONS[i].name + "**")) last = i;
  }
  if (last < 0) return Math.min(90, Math.round(8 + draft.length / 18));
  const section = SUMMARY_SECTIONS[last];
  const marker = "**" + section.name + "**";
  const tail = draft.slice(draft.lastIndexOf(marker) + marker.length).length;
  const frac = Math.min(1, tail / section.chars);
  const pct = section.base + section.weight * (0.15 + 0.85 * frac);
  return Math.max(8, Math.min(92, Math.round(pct)));
}

function summaryProgressMarkup() {
  const pct = estimateSummaryProgress();
  return `<div class="summary-progress-row">
    <div class="summary-progress" role="progressbar" aria-label="AI 简报生成进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
      <span class="summary-progress-fill" style="width:${pct}%"></span>
    </div>
    <span class="summary-progress-pct">${pct}%</span>
  </div>`;
}

function buildSummaryBody() {
  if (summaryState.error) {
    return `<p class="summary-text summary-error" role="status">${escapeHtml(summaryState.error)}</p>`;
  }
  if (summaryState.loading || summaryState.waiting) {
    const meta = summaryState.meta;
    const status = summaryState.waiting ? "正在等候首批可用于简报的新闻…"
      : meta ? "正在汇总 " + meta.itemCount + " 条新闻 · " + meta.sourceCount + " 个来源"
        : "正在生成简报…";
    const progress = summaryProgressMarkup();
    const hint = `<p class="summary-meta">${escapeHtml(status)}</p>`;
    const partial = summaryState.draft;
    return partial
      ? `${progress}${hint}<div class="summary-text streaming">${escapeHtml(partial)}<span class="summary-cursor" aria-hidden="true">|</span></div>`
      : `${progress}${hint}<div class="summary-skeleton" aria-hidden="true">
           <div class="summary-sk-line"></div>
           <div class="summary-sk-line short"></div>
           <div class="summary-sk-line"></div>
           <div class="summary-sk-line short"></div>
           <div class="summary-sk-line medium"></div>
         </div>`;
  }
  if (summaryState.text) {
    const html = renderSummarySections(summaryState.text);
    const update = moreBriefingItems()
      ? '<button type="button" class="text-button update-brief">有新内容，更新简报</button>' : "";
    return `${buildSummaryMeta()}${update}<div class="summary-text">${html}</div>
      <div class="summary-note">由 DeepSeek 生成，内容可能有误，请以原文为准。</div>`;
  }
  return '<div class="summary-text">当前没有可总结的内容。</div>';
}

function formatSummaryInline(text) {
  return text.split(/(\*\*[^*]+\*\*|(?:\[\d+\])+)/g).map((part) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return `<strong>${escapeHtml(part.slice(2, -2))}</strong>`;
    }
    if (!/^(?:\[\d+\])+$/.test(part)) return escapeHtml(part);

    const links = [...part.matchAll(/\[(\d+)\]/g)].map(([citation, index]) => {
      const source = summaryState.sources[index];
      const url = httpUrl(source?.url);
      if (!url) return citation;
      const color = /^#[a-f\d]{6}$/i.test(source.accent) ? source.accent : "#888888";
      return `<a class="cite-badge" href="${escapeHtml(url)}" target="_blank" rel="noreferrer" style="--cite-color:${color}" title="${escapeHtml(source.label)}">${escapeHtml(source.short || source.label)}</a>`;
    });
    return `<span class="cite-cluster">${links.join("")}</span>`;
  }).join("");
}

function renderSummarySections(text) {
  const sections = text.split(/\r?\n\s*\r?\n/);
  const blocks = sections.map((section) => {
    section = section.trim();
    if (!section) return "";

    const lines = section.split(/\r?\n/);
    const heading = /^\*\*(.+?)\*\*$/.exec(lines[0].trim())?.[1];
    const bodyLines = heading ? lines.slice(1) : lines;
    let sectionClass = "";
    if (heading === "今日概览") sectionClass = " summary-overview";
    else if (heading === "深度分析") sectionClass = " summary-deep";

    let body = heading ? `<h3>${escapeHtml(heading)}</h3>` : "";
    let bullets = [];
    const flush = () => {
      if (bullets.length) { body += `<ul>${bullets.join("")}</ul>`; bullets = []; }
    };
    for (const line of bodyLines) {
      const t = line.trim();
      if (!t) continue;
      if (/^[-•]\s*/.test(t)) {
        bullets.push(`<li>${formatSummaryInline(t.replace(/^[-•]\s*/, ""))}</li>`);
      } else {
        flush();
        body += `<p>${formatSummaryInline(t)}</p>`;
      }
    }
    flush();

    return `<section class="summary-section${sectionClass}">${body}</section>`;
  });

  return blocks.join("");
}

let summaryFrame = null;

function scheduleSummaryDraft() {
  if (summaryFrame !== null) return;
  summaryFrame = requestAnimationFrame(() => {
    summaryFrame = null;
    updateSummaryButtonProgress();
    if (summaryState.modal && summaryState.loading) updateSummaryDraft();
  });
}

function updateSummaryButtonProgress() {
  const btn = els.summaryButton;
  if (!btn) return;
  const pct = estimateSummaryProgress();
  btn.style.setProperty("--summary-progress", String(pct));
}

/** Streaming chunks only grow one text node. Rebuilding the whole brief's
 *  HTML on every frame made the panel stutter as tokens arrived. */
function updateSummaryDraft() {
  const modal = summaryState.modal;
  if (!modal) return;
  const body = modal.querySelector(".summary-card-body");
  const pct = estimateSummaryProgress();
  updateSummaryButtonProgress();
  const progress = body.querySelector(".summary-progress");
  const fill = body.querySelector(".summary-progress-fill");
  const pctEl = body.querySelector(".summary-progress-pct");
  if (progress) progress.setAttribute("aria-valuenow", String(pct));
  if (fill) fill.style.width = `${pct}%`;
  if (pctEl) pctEl.textContent = `${pct}%`;

  const textEl = body.querySelector(".summary-text.streaming");
  const textNode = textEl?.firstChild;
  if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
    refreshModalBody();
    return;
  }
  textNode.nodeValue = summaryState.draft;
}

function refreshModalBody() {
  const modal = summaryState.modal;
  if (!modal) return;
  const body = modal.querySelector(".summary-card-body");
  const busy = summaryState.waiting || summaryState.loading;
  body.innerHTML = buildSummaryBody();
  body.setAttribute("aria-busy", busy);
}

function buildSummaryModal() {
  if (summaryState.modal) return;
  document.querySelectorAll(".summary-overlay.is-closing").forEach((el) => {
    el.remove();
  });

  const modal = document.createElement("div");
  modal.className = "summary-overlay";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "summary-title");
  summaryState.modal = modal;

  modal.innerHTML = `
    <div class="summary-card" id="summary-panel" tabindex="-1">
      <div class="summary-card-header">
        <h2 class="summary-title" id="summary-title">AI 要闻简报</h2>
      </div>
      <div class="summary-card-body" tabindex="0" aria-label="简报正文"></div>
    </div>`;

  modal.addEventListener("click", (e) => {
    if (e.target === modal) dismissSummaryModal();
    else if (e.target.closest(".update-brief")) void startSummaryFetch();
  });
  document.body.appendChild(modal);
  attachGlassSpotlight(modal.querySelector(".summary-card"));
  mountOverlay(modal);
  modal.querySelector(".summary-card")?.focus({ preventScroll: true });
  updateSummaryButton();
  refreshModalBody();

  return modal;
}

function onSummaryClick() {
  // The card owns the brief: once generated, one click opens it and another collapses it.
  // The very first press only starts generating; the button shows the loading state and a progress ring.
  if (summaryState.modal) {
    dismissSummaryModal();
    return;
  }
  const busy = summaryState.loading || summaryState.waiting;
  if (!summaryState.text && !busy) {
    startSummaryFetch();
    return;
  }
  buildSummaryModal();
  if (!summaryState.text && !busy) {
    startSummaryFetch();
  }
}

function updateSummaryButton() {
  const btn = els.summaryButton;
  if (!btn) return;
  const busy = summaryState.waiting || summaryState.loading;
  btn.classList.toggle("summary-loading", busy);
  btn.classList.toggle("summary-done", Boolean(summaryState.text));
  btn.setAttribute("aria-busy", String(busy));
  btn.setAttribute("aria-expanded", String(Boolean(summaryState.modal)));
  updateSummaryButtonProgress();
  const open = Boolean(summaryState.modal);
  const label = summaryState.waiting ? "等待生成…"
    : summaryState.loading ? "生成中…"
      : open ? "收起简报"
        : summaryState.text ? "阅读简报"
          : summaryState.error ? "重试简报" : "AI 简报";
  const accessible = summaryState.waiting ? "AI 简报等待读取新闻"
    : summaryState.loading ? "AI 简报生成中"
      : open ? "收起 AI 简报"
        : summaryState.text ? "阅读 AI 简报"
          : summaryState.error ? "重试生成 AI 简报" : "生成 AI 简报";
  const labelEl = btn.querySelector(".summary-button-label");
  if (labelEl) labelEl.textContent = label;
  btn.setAttribute("aria-label", accessible);
  btn.title = accessible;
}

// =========================================================================
// Keyboard navigation (vim-style)
// =========================================================================

const vim = { selectedId: null, pendingG: false, gTimer: null };
function columnEls() { return $$(".column"); }
function cardsIn(col) { return col ? [...col.querySelectorAll(".story")] : []; }

function visibleCardsIn(col) {
  return cardsIn(col).filter((card) => !card.classList.contains("hidden-by-search"));
}

function visibleColumns() {
  return $$(".column:not(.hidden-by-search)");
}

function columnInView(column) {
  const bounds = els.feed.getBoundingClientRect();
  const rect = column.getBoundingClientRect();
  return rect.right > bounds.left + 8 && rect.left < bounds.right - 8;
}

function firstVisibleColumn() {
  const columns = visibleColumns();
  const inView = columns.filter(columnInView);
  return inView.find((column) => visibleCardsIn(column).length) || inView[0] || columns[0] || null;
}

function focusedColumn() {
  const selected = $(".story.selected:not(.hidden-by-search)")?.closest(".column");
  const focused = document.activeElement?.closest(".column:not(.hidden-by-search)");
  return selected || (focused && columnInView(focused) ? focused : firstVisibleColumn());
}

function focusedColumnList() {
  return focusedColumn()?.querySelector(".column-list") || null;
}

function firstCardInColumn(col) {
  const list  = col?.querySelector(".column-list");
  const cards = visibleCardsIn(col);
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
  const card = cardNodes.get(vim.selectedId);
  if (!card || card.classList.contains("hidden-by-search")) clearSelection();
  else if (!card.classList.contains("selected")) paintSelection(card);
}

function selectCard(node, { scroll = true } = {}) {
  if (!node) { clearSelection(); return; }
  vim.selectedId = node.dataset.itemId || null;
  paintSelection(node);
  const list = node.closest(".column-list");
  if (document.activeElement?.closest("button, a[href]")) list.focus({ preventScroll: true });
  if (!scroll) return;
  const rect = node.getBoundingClientRect();
  const listBounds = list.getBoundingClientRect();
  // scroll-padding affects scrollIntoView, not this visibility check.
  const visibleBottom = Math.min(listBounds.bottom, els.categoryTabs.getBoundingClientRect().top - 6);
  const offscreen = rect.top < listBounds.top || rect.bottom > visibleBottom
    || !columnInView(node.closest(".column"));
  if (offscreen) node.scrollIntoView({ block: "center", inline: "nearest", behavior: scrollBehavior() });
}

function moveSelection(dir) {
  const col = focusedColumn();
  const cards = visibleCardsIn(col);
  if (!cards.length) return;
  const current = cards.findIndex((n) => n.dataset.itemId === vim.selectedId);
  if (current === -1) { selectCard(firstCardInColumn(col)); return; }
  selectCard(cards[Math.min(Math.max(current + dir, 0), cards.length - 1)]);
}

function switchColumn(dir) {
  const cols = visibleColumns();
  if (!cols.length) return;
  let idx = cols.indexOf(focusedColumn());
  if (idx === -1) idx = 0;
  const next = cols[Math.min(Math.max(idx + dir, 0), cols.length - 1)];
  next.scrollIntoView({ inline: "start", block: "nearest", behavior: scrollBehavior() });
  selectCard(firstCardInColumn(next), { scroll: false });
}

function openSelected() {
  $(".story.selected:not(.hidden-by-search) .title[href]")?.click();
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

let searchReturnFocus = null;

function openSearch() {
  searchReturnFocus = document.activeElement;
  state.searchQuery = "";
  els.searchBar.hidden = false;
  els.searchButton?.setAttribute("aria-expanded", "true");
  els.searchInput.value = "";
  els.searchCount.hidden = true;
  els.searchInput.focus();
  applySearchFilter();
}

function closeSearch() {
  els.searchBar.hidden = true;
  els.searchButton?.setAttribute("aria-expanded", "false");
  els.searchInput.value = "";
  els.searchCount.hidden = true;
  applySearchFilter();
  const target = searchReturnFocus?.isConnected && searchReturnFocus !== document.body
    ? searchReturnFocus : els.categoryTabs.querySelector(".active");
  target?.focus({ preventScroll: true });
  searchReturnFocus = null;
}

function applySearchFilter() {
  const query = (els.searchInput.value || "").trim().toLowerCase();
  if (!query && !state.searchQuery) {
    restoreSelection();
    return;
  }
  state.searchQuery = query;

  let totalVisible = 0;
  let totalAll = 0;

  columnEls().forEach((col) => {
    const cards = cardsIn(col);
    let colVisible = 0;
    cards.forEach((card) => {
      // Translated text may still be fading in. Search both versions now.
      const item = findItemById(card.dataset.itemId);
      const titles = [item?.title || item?.summary || "", item?.titleOriginal || ""];
      const match = !query || titles.some((title) => title.toLowerCase().includes(query));
      card.classList.toggle("hidden-by-search", !match);
      if (match) colVisible++;
    });
    col.classList.toggle("hidden-by-search", Boolean(query) && colVisible === 0
      && !state.pendingSources.has(col.dataset.source));
    totalVisible += colVisible;
    totalAll += cards.length;
  });

  const pending = activeGroupSources().some(({ key }) => state.pendingSources.has(key));
  els.searchCount.hidden = !query;
  if (query) els.searchCount.textContent = `${totalVisible} / ${totalAll} 篇`;
  els.searchEmpty.hidden = !query || totalVisible > 0 || pending;
  restoreSelection();
}

function toggleHelp() {
  const existing = document.querySelector(".kbd-help");
  if (existing) { unmountOverlay(existing); existing.remove(); return; }
  const rows = [
    ["j / k", "本列下一篇 / 上一篇"], ["h / l", "上一列 / 下一列"],
    ["Enter", "打开选中文章"], ["空格", "展开 / 收起选中摘要"],
    ["1 - 5", "热点 / 综合 / 财经 / 科技 / 体育"],
    ["[ / ]", "上一组 / 下一组"], ["d / u", "本列向下 / 向上半页"],
    ["g g / G", "本列顶部 / 底部"], ["/", "搜索文章"],
    ["t", "明暗主题"], ["a", "调整正文字号"], ["r", "刷新"], ["s", "AI 总结"],
    ["Esc", "取消选中 / 关闭"], ["?", "显示 / 隐藏帮助"],
  ];
  const overlay = document.createElement("div");
  overlay.className = "kbd-help";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "kbd-title");
  overlay.innerHTML =
    '<div class="kbd-card">' +
    '<div class="kbd-head"><h2 class="kbd-title" id="kbd-title">键盘快捷键</h2>' +
    '<button class="summary-close" type="button" aria-label="关闭快捷键帮助">' + closeIcon() + '</button></div>' +
    rows.map((r) => `<div class="kbd-row"><kbd>${r[0]}</kbd><span>${r[1]}</span></div>`).join("") +
    '</div>';
  const close = overlay.querySelector("button");
  close.addEventListener("click", toggleHelp);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) toggleHelp();
  });
  document.body.appendChild(overlay);
  mountOverlay(overlay);
  close.focus();
}

function handleVimKey(e) {
  if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  const help = document.querySelector(".kbd-help");

  if (k === "Escape") {
    if (help) toggleHelp();
    else if (summaryState.modal) dismissSummaryModal();
    else if (!els.searchBar.hidden) closeSearch();
    else clearSelection();
    return;
  }

  if (help) {
    if (k === "?") toggleHelp();
    return;
  }
  if (summaryState.modal) {
    if (k === "s" && !e.repeat) { e.preventDefault(); dismissSummaryModal(); }
    return;
  }
  if (isTypingTarget(e.target)) return;
  const selectedCard = $(".story.selected:not(.hidden-by-search)");
  if ((k === "Enter" || k === " ") && e.target.closest("button, a[href]")) return;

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
    case " ": {
      if (!selectedCard) break;
      e.preventDefault();
      selectedCard.querySelector(".expand-toggle")?.click();
      break;
    }
    case "j": case "J": e.preventDefault(); moveSelection(1); break;
    case "k": case "K": e.preventDefault(); moveSelection(-1); break;
    case "h": case "H": case "p": case "P": e.preventDefault(); switchColumn(-1); break;
    case "l": case "L": case "n": case "N": e.preventDefault(); switchColumn(1); break;
    case "[": e.preventDefault(); cycleGroup(-1); break;
    case "]": e.preventDefault(); cycleGroup(1); break;
    case "d": e.preventDefault(); focusedColumnList()?.scrollBy({ top: window.innerHeight * 0.5, behavior: scrollBehavior() }); break;
    case "u": e.preventDefault(); focusedColumnList()?.scrollBy({ top: -window.innerHeight * 0.5, behavior: scrollBehavior() }); break;
    case "G":
      e.preventDefault();
      {
        const col = focusedColumn();
        const list = col?.querySelector(".column-list");
        const cards = visibleCardsIn(col);
        if (list) list.scrollTo({ top: list.scrollHeight, behavior: scrollBehavior() });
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
        const cards = visibleCardsIn(col);
        if (list) list.scrollTo({ top: 0, behavior: scrollBehavior() });
        if (cards.length) selectCard(cards[0], { scroll: false });
      } else {
        vim.pendingG = true;
        clearTimeout(vim.gTimer);
        vim.gTimer = setTimeout(() => { vim.pendingG = false; }, 500);
      }
      break;
    case "r": e.preventDefault(); if (!e.repeat) loadFeed(); break;
    case "s": e.preventDefault(); if (!e.repeat) onSummaryClick(); break;
    case "t": e.preventDefault(); setTheme(document.body.classList.contains("theme-dark") ? "light" : "dark"); break;
    case "a": e.preventDefault(); cycleReadingSize(); break;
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
  setFeedStateHandler((action, payload) => {
    switch (action) {
      case "loading":
        translationRetries = new WeakMap();
        if (!els.feed.childElementCount) {
          render();
        } else {
          for (const column of groupColumns()) {
            if (!state.sourceUpdates.has(column.source)) updateColumn(column);
          }
          applySearchFilter();
        }
        renderFeedStatus();
        break;
      case "source": {
        const source = sourceMeta(payload.key);
        if (source?.group === state.activeGroup) {
          updateColumn(sourceColumn(source), payload.changed);
          applySearchFilter();
        }
        renderFeedStatus();
        break;
      }
      case "translate": scheduleTranslationUpdate(payload.item, payload.field); break;
      case "settled":
        flushTranslationQueue();
        for (const column of groupColumns()) {
          if (!column.items.length || state.sourceErrors.has(column.source)) {
            updateColumn(column, !column.items.length);
          }
        }
        renderFeedStatus();
        applySearchFilter();
        break;
    }
  });

  // Summary refresh handler
  setSummaryRefreshHandler((action) => {
    switch (action) {
      case "button": updateSummaryButton(); break;
      case "modal":  refreshModalBody(); break;
      case "stream": scheduleSummaryDraft(); break;
    }
  });
}

// =========================================================================
// Event binding
// =========================================================================

function bindEvents() {
  bindReadingSettings();

  // AI Summary button
  els.summaryButton.addEventListener("click", onSummaryClick);
  els.retryFeed.addEventListener("click", () => loadFeed());

  // Search
  els.searchInput.addEventListener("input", applySearchFilter);
  els.searchClose.addEventListener("click", closeSearch);
  els.clearSearch.addEventListener("click", () => {
    els.searchInput.value = "";
    applySearchFilter();
    els.searchInput.focus();
  });

  // Keyboard
  document.addEventListener("keydown", handleVimKey);
}

// =========================================================================
// Initialization
// =========================================================================

// ---- Last-updated display -----------------------------------------------

function updateLastUpdatedDisplay() {
  els.lastUpdated.hidden = state.loading || !state.lastUpdated;
  if (els.lastUpdated.hidden) return;
  els.lastUpdated.dateTime = state.lastUpdated;
  els.lastUpdated.textContent = `更新于 ${formatRelativeTime(state.lastUpdated)}`;
}

let lastUpdatedTimer = null;

function startLastUpdatedTimer() {
  stopLastUpdatedTimer();
  lastUpdatedTimer = setInterval(() => {
    updateLastUpdatedDisplay();
    columnEls().forEach(updateColumnStatus);
  }, 60000);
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
  attachGlassSpotlight(els.categoryTabs);
  attachGlassSpotlight(els.searchBar);
  attachGlassSpotlight(els.summaryButton);
  setupApiBridge();
  bindEvents();
  applyTheme();
  applyReadingSize();
  startLastUpdatedTimer();
  loadFeed();
}
