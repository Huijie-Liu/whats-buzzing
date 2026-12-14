// =========================================================================
// ui.js — DOM rendering, keyboard navigation, modals & interaction
// =========================================================================

import { $, $$, toText, formatRelativeTime, isLiveTitle, escapeHtml, httpUrl } from './utils.js';
import {
  state, SOURCES, SOURCE_GROUPS,
  activeGroupSources, setActiveGroup,
  findItemById, markRead, sourceMeta,
  groupColumns,
  shouldTranslateSource,
  groupScrollState, READING_SIZE_KEY,
} from './core.js';

import {
  loadFeed,
  setFeedStateHandler,
  summaryState,
  startSummaryFetch,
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
    theme:          $("#themeButton"),
    readerButton:   $("#readerButton"),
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

function sunIcon(size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>`;
}

function moonIcon(size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/></svg>`;
}

function closeIcon(size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>`;
}

// =========================================================================
// Theme
// =========================================================================

export function setTheme(theme) {
  const next = theme === "dark" ? "dark" : "light";
  const changed = state.theme !== next;
  state.theme = next;
  localStorage.setItem("themeMode", state.theme);
  document.body.classList.toggle("theme-dark", state.theme === "dark");
  $('meta[name="theme-color"]').content = state.theme === "dark" ? "#05070d" : "#eef2ff";
  syncThemeButton(els.theme);
  if (changed && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    document.body.classList.add("theme-transition");
    setTimeout(() => document.body.classList.remove("theme-transition"), 260);
  }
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
  btn.setAttribute("aria-pressed", String(isDark));
}

// ---- Reading size (Aa) --------------------------------------------------
const READING_SIZES = ["standard", "large", "xlarge"];
const READING_LABELS = { standard: "标准", large: "大", xlarge: "特大" };

function applyReadingSize() {
  const size = READING_SIZES.includes(state.readingSize) ? state.readingSize : "standard";
  state.readingSize = size;
  document.body.classList.toggle("reading-large", size === "large");
  document.body.classList.toggle("reading-xlarge", size === "xlarge");
  const btn = els.readerButton;
  if (btn) {
    const label = `调整正文字号（当前：${READING_LABELS[size]}）`;
    btn.setAttribute("aria-label", label);
    btn.title = `${label} · 快捷键 A`;
    btn.setAttribute("aria-pressed", String(size !== "standard"));
  }
}

function cycleReadingSize() {
  const idx = READING_SIZES.indexOf(state.readingSize);
  state.readingSize = READING_SIZES[(idx + 1) % READING_SIZES.length];
  localStorage.setItem(READING_SIZE_KEY, state.readingSize);
  applyReadingSize();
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

let categoryResizeObserver = null;

const navDrag = {
  pointerId: null,
  startX: 0,
  startLeft: 0,
  moved: false,
  dragging: false,
  suppressClick: false,
};

function navMetrics() {
  const nav = els.categoryTabs;
  const glider = nav?.querySelector(".category-glider");
  const tabs = nav ? [...nav.querySelectorAll(".category-tab")] : [];
  if (!nav || !glider || !tabs.length) return null;
  const navRect = nav.getBoundingClientRect();
  const border = parseFloat(getComputedStyle(nav).borderLeftWidth) || 0;
  return { nav, glider, tabs, navRect, border };
}

function updateCategoryGlider() {
  if (navDrag.pointerId !== null) return;
  const m = navMetrics();
  if (!m) return;
  const active = m.nav.querySelector(".category-tab.active");
  if (!active) return;
  const btnRect = active.getBoundingClientRect();
  if (!btnRect.width) return;
  m.glider.style.width = `${btnRect.width}px`;
  m.glider.style.transform = `translateX(${btnRect.left - m.navRect.left - m.border}px)`;
}

function nearestTabAt(clientX) {
  const m = navMetrics();
  if (!m) return null;
  let best = null;
  let bestDist = Infinity;
  for (const tab of m.tabs) {
    const r = tab.getBoundingClientRect();
    const dist = Math.abs(r.left + r.width / 2 - clientX);
    if (dist < bestDist) { bestDist = dist; best = tab; }
  }
  return best;
}

function finishNavDrag(e, cancelled = false) {
  if (navDrag.pointerId !== e.pointerId) return;
  const m = navMetrics();
  const wasDragging = navDrag.dragging;
  const moved = navDrag.moved;
  navDrag.pointerId = null;
  navDrag.dragging = false;
  navDrag.moved = false;
  if (m) {
    m.nav.classList.remove("is-dragging");
    m.glider.style.transition = "";
    m.glider.style.transformOrigin = "";
    m.tabs.forEach((tab) => tab.classList.remove("is-near"));
    try { m.nav.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  }
  if (wasDragging && moved && !cancelled) {
    navDrag.suppressClick = true;
    setTimeout(() => { navDrag.suppressClick = false; }, 80);
    const target = nearestTabAt(e.clientX);
    if (target && target.dataset.group !== state.activeGroup) {
      switchGroupWithState(target.dataset.group);
      return;
    }
  }
  updateCategoryGlider();
}

/** Track the pointer over a glass element via --gx/--gy for its specular
 *  sheen.  Mouse-only (hover + fine pointer); one rAF-throttled listener. */
function setupGlassSheen(el) {
  if (!el || !window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) return;
  let raf = 0;
  el.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || raf) return;
    const x = e.clientX;
    const y = e.clientY;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const rect = el.getBoundingClientRect();
      el.style.setProperty("--gx", `${x - rect.left}px`);
      el.style.setProperty("--gy", `${y - rect.top}px`);
    });
  }, { passive: true });
}

function setupCategoryDrag() {
  const nav = els.categoryTabs;
  if (!nav || nav.dataset.dragReady) return;
  nav.dataset.dragReady = "1";

  nav.addEventListener("pointerdown", (e) => {
    if (navDrag.pointerId !== null) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const m = navMetrics();
    if (!m) return;
    const active = m.nav.querySelector(".category-tab.active");
    if (!active) return;
    navDrag.pointerId = e.pointerId;
    navDrag.startX = e.clientX;
    navDrag.startLeft = active.getBoundingClientRect().left - m.navRect.left - m.border;
    navDrag.moved = false;
    navDrag.dragging = false;
  });

  nav.addEventListener("pointermove", (e) => {
    if (navDrag.pointerId !== e.pointerId) return;
    const dx = e.clientX - navDrag.startX;
    if (!navDrag.dragging && Math.abs(dx) > 4) {
      navDrag.dragging = true;
      navDrag.moved = true;
      const m = navMetrics();
      if (m) {
        m.glider.style.transition = "none";
        m.nav.classList.add("is-dragging");
        try { m.nav.setPointerCapture(e.pointerId); } catch { /* capture unavailable */ }
      }
    }
    if (!navDrag.dragging) return;

    const m = navMetrics();
    if (!m) return;
    const first = m.tabs[0].getBoundingClientRect();
    const last = m.tabs[m.tabs.length - 1].getBoundingClientRect();
    const minX = first.left - m.navRect.left - m.border;
    const maxX = last.right - m.navRect.left - m.border - m.glider.offsetWidth;
    const x = Math.max(minX, Math.min(maxX, navDrag.startLeft + dx));
    const stretch = Math.min(Math.abs(dx) / 600, 0.06);
    m.glider.style.transformOrigin = dx >= 0 ? "left center" : "right center";
    m.glider.style.transform = `translateX(${x}px) scaleX(${1 + stretch})`;

    const target = nearestTabAt(e.clientX);
    m.tabs.forEach((tab) => {
      tab.classList.toggle("is-near", tab === target && !tab.classList.contains("active"));
    });
  });

  nav.addEventListener("pointerup", (e) => finishNavDrag(e));
  nav.addEventListener("pointercancel", (e) => finishNavDrag(e, true));

  // If the pointer is released outside the dock before a drag starts, the
  // nav never sees pointerup; reset so the next drag isn't blocked.
  const resetLoosePointer = (e) => {
    if (navDrag.pointerId !== e.pointerId || navDrag.dragging) return;
    navDrag.pointerId = null;
    updateCategoryGlider();
  };
  document.addEventListener("pointerup", resetLoosePointer, true);
  document.addEventListener("pointercancel", resetLoosePointer, true);
  nav.addEventListener("click", (e) => {
    if (!navDrag.suppressClick) return;
    e.preventDefault();
    e.stopPropagation();
    navDrag.suppressClick = false;
  }, true);
}

function observeCategoryLayout() {
  if (!categoryResizeObserver && typeof ResizeObserver !== "undefined") {
    categoryResizeObserver = new ResizeObserver(() => updateCategoryGlider());
    categoryResizeObserver.observe(els.categoryTabs);
  }
  document.fonts?.ready.then(() => updateCategoryGlider());
}

function buildCategoryIcon(key) {
  const icon = document.createElement("span");
  icon.className = "category-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${CATEGORY_ICONS[key] || CATEGORY_ICONS.general}</svg>`;
  return icon;
}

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
      button.append(buildCategoryIcon(group.key), label);
      button.addEventListener("click", () => {
        if (state.activeGroup !== group.key) switchGroupWithState(group.key);
      });
      tabs.append(button);
    }
    const glider = document.createElement("span");
    glider.className = "category-glider";
    glider.setAttribute("aria-hidden", "true");
    tabs.prepend(glider);
    observeCategoryLayout();
    setupCategoryDrag();
  }
  for (const button of tabs.querySelectorAll(".category-tab")) {
    const active = button.dataset.group === state.activeGroup;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active);
  }
  requestAnimationFrame(updateCategoryGlider);
}

// =========================================================================
// Rendering: Article cards
// =========================================================================

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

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
  const visible = rect.bottom > 0 && rect.top < window.innerHeight
    && rect.right > 0 && rect.left < window.innerWidth;
  if (visible) {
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
  node.addEventListener("card-visible", callback, { once: true });
  cardRevealObserver.observe(node);
}

/** Give images a shimmer placeholder + blur-up reveal instead of a hard pop. */
function setupImageReveal(node, media, img, onReveal) {
  media.classList.add("is-loading");
  img.classList.remove("is-loaded");

  const reveal = () => {
    whenCardVisible(node, () => {
      img.classList.add("is-loaded");
      media.classList.remove("is-loading");
      node.classList.add("image-ready");
      onReveal?.();
    });
  };

  if (img.complete && img.naturalWidth > 0) {
    reveal();
    return;
  }

  // Reveal as soon as the bitmap is available. Waiting on decode() can hang
  // for cross-origin images in some browsers, leaving the photo invisible.
  img.addEventListener("load", reveal, { once: true });
  img.addEventListener("error", () => {
    media.classList.remove("is-loading");
  }, { once: true });
}

/** Expand a lazily-added image from zero height with a springy jelly motion,
 *  so the card copy glides down instead of being shoved by a popping box. */

// Expanding height reflows the whole column, so cap how many images animate
// at once. A short cascade stays smooth even when a whole column resolves.
const expandQueue = [];
let expansionsActive = 0;
const MAX_CONCURRENT_EXPANSIONS = 2;

function expandMedia(media) {
  expandQueue.push(media);
  pumpMediaExpansions();
}

function pumpMediaExpansions() {
  while (expansionsActive < MAX_CONCURRENT_EXPANSIONS && expandQueue.length) {
    const media = expandQueue.shift();
    if (!media.isConnected) continue;
    expansionsActive += 1;
    expandMediaNow(media, () => {
      expansionsActive -= 1;
      pumpMediaExpansions();
    });
  }
}

function expandMediaNow(media, onDone) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const width = reduced ? 0 : media.getBoundingClientRect().width;
  if (!width) {
    media.classList.remove("is-entering");
    media.style.height = "";
    media.style.opacity = "";
    onDone();
    return;
  }
  const target = Math.round(width * 9 / 16);

  media.classList.remove("is-entering");
  media.classList.add("is-expanding");
  media.style.height = "0px";
  media.style.opacity = "0";
  media.style.willChange = "height";
  void media.offsetHeight;

  requestAnimationFrame(() => {
    media.style.transition =
      "height 480ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease";
    media.style.height = `${target}px`;
    media.style.opacity = "1";
  });

  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    media.removeEventListener("transitionend", onEnd);
    media.classList.remove("is-expanding");
    media.style.height = "";
    media.style.opacity = "";
    media.style.transition = "";
    media.style.willChange = "";
    onDone();
  };
  const onEnd = (e) => {
    if (e.propertyName === "height") cleanup();
  };
  media.addEventListener("transitionend", onEnd);
  setTimeout(cleanup, 800);
}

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
    // Lazy-load og:image for items without a feed image but with a real article URL.
    if (state.withImages && articleUrl && new URL(articleUrl).hostname !== "news.google.com") {
      scheduleLazyImage(node, articleUrl);
    }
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

  // Remove template's expand-toggle (re-added later by addExpandButtons)
  node.querySelector(".expand-toggle")?.remove();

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
// Article URLs whose image has already played its entrance this session, so
// re-rendering a card (group switch, reflow) doesn't replay the grow animation.
const revealedLazyImages = new Set();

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
  }, { rootMargin: "240px 0px" });
}

function scheduleLazyImage(node, articleUrl) {
  if (!articleUrl) return;
  const cached = lazyImageCacheGet(articleUrl);
  if (cached !== undefined) {
    node.dataset.lazyImageUrl = articleUrl;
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
    if (!resp.ok) return;
    const data = await resp.json();
    const img = httpUrl(data.image);
    lazyImageCacheSet(articleUrl, img || null);
    if (img && node.isConnected) applyLazyImage(node, img);
  } catch {
    // Allow another attempt when the card is next rendered.
  }
}

function applyLazyImage(node, imageUrl) {
  const revealKey = node.dataset.lazyImageUrl || imageUrl;
  let media = node.querySelector(".media");
  const entering = !media && !revealedLazyImages.has(revealKey);
  if (!media) {
    media = document.createElement("a");
    media.className = "media";
    media.target = "_blank";
    media.rel = "noreferrer";
    media.tabIndex = -1;
    const titleLink = node.querySelector(".title[href]");
    if (titleLink) media.href = titleLink.href;
    media.setAttribute("aria-label", titleLink?.textContent || "打开文章");
    media.addEventListener("click", () => {
      const item = findItemById(node.dataset.itemId);
      if (item) tryMarkRead(item, node);
    });
    node.insertBefore(media, node.firstChild);
  }

  let img = media.querySelector("img");
  if (!img) {
    img = document.createElement("img");
    img.loading = "eager";
    img.decoding = "async";
    img.alt = "";
    media.appendChild(img);
  }
  const item = findItemById(node.dataset.itemId);
  img.alt = item ? toText(item.title || "") : "";
  node.classList.add("has-image");
  node.classList.add("lazy-image-loaded");

  if (entering) {
    // Collapse until the bitmap is ready; the card copy keeps its place.
    media.classList.add("is-entering");
    media.style.height = "0px";
    media.style.opacity = "0";
  }

  img.src = imageUrl;
  setupImageReveal(node, media, img, () => {
    revealedLazyImages.add(revealKey);
    if (entering) expandMedia(media);
  });
  img.onerror = () => {
    media.remove();
    node.classList.remove("has-image");
    node.classList.remove("lazy-image-loaded");
  };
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
    translateVisible(sourceKey, items.filter((item) => state.items.includes(item)));
  }
}

/** (Re)observe all on-screen cards that still need translation.  Safe to
 *  call after any render — disconnects first so removed nodes don't leak. */
function observeCardsForTranslation() {
  ensureTranslationObserver();
  translationObserver.disconnect();
  const itemsById = new Map(state.items.map((item) => [item.id, item]));
  feedCards().forEach((node) => {
    const item = itemsById.get(node.dataset.itemId);
    if (item && !item._translateRequested && shouldTranslateSource(item.source)) {
      translationObserver.observe(node);
    }
  });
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
    if (animate && index < 12) {
      node.classList.add("story-enter");
      node.style.setProperty("--stagger", String(index));
    }
    frag.append(node);
  });
  if (column.items.length) return frag;

  if (state.pendingSources.has(column.source) && !state.sourceCounts.has(column.source)) {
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
      || (state.feedError && !state.sourceCounts.has(column.source));
    empty.textContent = unavailable ? "暂时无法加载此来源" : "暂无文章";
    frag.append(empty);
  }
  return frag;
}

/** Build a column's masthead: brand tile + name/tagline + item count. */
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
  list.append(renderColumnBody(meta, true));
  return columnEl;
}

function updateColumnStatus(column) {
  const key = column.dataset.source;
  const known = state.sourceCounts.has(key);
  const update = state.sourceUpdates.get(key);
  const stale = update?.stale || state.sourceErrors.has(key);
  const time = column.querySelector(".column-update");

  time.hidden = !update?.fetchedAt;
  if (update?.fetchedAt) {
    time.dateTime = update.fetchedAt;
    time.textContent = (stale ? "缓存 · " : "") + formatRelativeTime(update.fetchedAt);
    time.title = "来源更新于 " + new Date(update.fetchedAt).toLocaleString("zh-CN");
  }
  column.classList.toggle("column-stale", Boolean(stale && known));
}

function renderColumns() {
  lazyImageObserver?.disconnect();
  els.feed.replaceChildren(...groupColumns().map(buildColumnElement));
}

function renderFeedStatus() {
  const names = [...state.sourceErrors].map((key) =>
    SOURCES.find((source) => source.key === key)?.label || key);
  const message = state.feedError
    ? state.items.length ? "更新中断，已保留当前文章。" : "新闻加载失败，请重试。"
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
  const top = list.scrollTop;
  const focused = list.contains(document.activeElement) ? document.activeElement.closest(".story") : null;
  const hadCards = cardsIn(column).length > 0;
  const hadSkeleton = Boolean(list.querySelector(".story-skeleton"));

  const commit = () => {
    for (const card of cardsIn(column)) lazyImageObserver?.unobserve(card);
    list.replaceChildren(renderColumnBody(col, !hadCards));
    list.scrollTop = top;
    if (focused) {
      const card = cardsIn(column).find((node) => node.dataset.itemId === focused.dataset.itemId);
      (card?.querySelector(".title[href]") || list).focus({ preventScroll: true });
    }
  };

  if (hadSkeleton && !prefersReducedMotion()) {
    clearTimeout(list._swapTimer);
    list.classList.add("is-skeleton-out");
    list._swapTimer = setTimeout(() => {
      list.classList.remove("is-skeleton-out");
      commit();
      list._swapTimer = null;
    }, 120);
  } else {
    commit();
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
  for (const story of pendingExpandMeasures) {
    if (story.isConnected) measureExpandToggle(story);
  }
  pendingExpandMeasures.clear();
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

function scheduleExpandButtons() {
  ensureExpandObserver();
  for (const story of els.feed.querySelectorAll(".story")) {
    if (story.dataset.expandChecked === "1") continue;
    if (story.dataset.noExpand === "1") continue;
    story.dataset.expandChecked = "1";
    if (expandObserver) expandObserver.observe(story);
    else queueExpandMeasure(story);
  }
}

/** Re-measure a card after its summary text changed (translation). */
function recheckExpandToggle(story) {
  if (!story?.isConnected || story.dataset.noExpand === "1") return;
  if (story.classList.contains("expanded")) return;
  story.dataset.expandChecked = "";
  if (expandObserver) {
    expandObserver.unobserve(story);
    expandObserver.observe(story);
  } else {
    queueExpandMeasure(story);
  }
}

function measureExpandToggle(story) {
  if (story.dataset.noExpand === "1" || story.classList.contains("expanded")) return;
  const summary = story.querySelector(".summary");
  if (!summary || !summary.textContent.trim()) return;

  const existing = story.querySelector(".expand-toggle");
  if (summary.scrollHeight <= summary.clientHeight + 1) {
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
    btn.setAttribute("aria-expanded", expanded);
    btn.textContent = expanded ? "收起" : "展开";
    btn.setAttribute("aria-expanded", String(expanded));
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

function scheduleTranslationUpdate(itemId, field) {
  pendingTranslations.push({ itemId, field });
  if (translationRafId === null) {
    translationRafId = requestAnimationFrame(flushTranslationUpdates);
  }
}

function flushTranslationUpdates() {
  translationRafId = null;
  const updates = pendingTranslations.splice(0);
  if (!updates.length) return;

  // Index once per frame instead of scanning the DOM and state for every
  // streamed field.
  const nodes = new Map();
  for (const node of feedCards()) nodes.set(node.dataset.itemId, node);
  const items = new Map(state.items.map((item) => [item.id, item]));

  for (const { itemId, field } of updates) {
    const node = nodes.get(itemId);
    const item = items.get(itemId);
    if (node && item) updateItemTranslation(node, item, field);
  }
  if (state.searchQuery) applySearchFilter();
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
  refreshColumns();
}

function refreshColumns() {
  applySearchFilter();
  scheduleExpandButtons();
  observeCardsForTranslation();
}

function scrollBehavior() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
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
  if (e.shiftKey && (document.activeElement === first || document.activeElement === overlay)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

function mountOverlay(overlay) {
  const background = [...document.querySelectorAll(
    "body > header, body > main, body > .category-tabs, body > .summary-fab, .search-bar"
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

let summaryPreviousFocus = null;

function dismissSummaryModal() {
  const modal = summaryState.modal;
  if (!modal || modal.dataset.closing) return;

  modal.dataset.closing = "true";
  summaryState.modal = null;
  summaryState.waiting = false;
  updateSummaryButton();

  const card = modal.querySelector(".summary-card");
  const previous = summaryPreviousFocus;
  summaryPreviousFocus = null;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    modal.remove();
    if (!modal.dataset.skipFocus && previous && previous.isConnected) {
      previous.focus({ preventScroll: true });
    }
  };

  // Respect reduced-motion: close immediately when animations are disabled.
  if (!card || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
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
    return `<p class="summary-text summary-error" role="status">${escapeHtml(summaryState.error)}</p>`;
  }
  if (summaryState.loading || summaryState.waiting) {
    const meta = summaryState.meta;
    const status = summaryState.waiting ? "新闻正在更新，结束后开始生成简报。"
      : meta ? "正在汇总 " + meta.itemCount + " 条新闻 · " + meta.sourceCount + " 个来源"
        : "正在生成简报…";
    const hint = `<p class="summary-meta">${escapeHtml(status)}</p>`;
    const partial = summaryState.draft;
    return partial
      ? `${hint}<div class="summary-text streaming">${escapeHtml(partial)}<span class="summary-cursor" aria-hidden="true">|</span></div>`
      : `${hint}<div class="summary-skeleton" aria-hidden="true">
           <div class="summary-sk-line"></div>
           <div class="summary-sk-line short"></div>
           <div class="summary-sk-line"></div>
           <div class="summary-sk-line short"></div>
           <div class="summary-sk-line medium"></div>
         </div>`;
  }
  if (summaryState.text) {
    const html = renderSummarySections(summaryState.text);
    return `${buildSummaryMeta()}<div class="summary-text">${html}</div>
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
  if (!summaryState.modal || summaryFrame !== null) return;
  summaryFrame = requestAnimationFrame(() => {
    summaryFrame = null;
    if (summaryState.loading) updateSummaryDraft();
  });
}

/** Streaming chunks only grow one text node. Rebuilding the whole brief's
 *  HTML on every frame made the panel stutter as tokens arrived. */
function updateSummaryDraft() {
  const modal = summaryState.modal;
  if (!modal) return;
  const body = modal.querySelector(".summary-card-body");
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
    el.dataset.skipFocus = "1";
    el.remove();
  });

  const modal = document.createElement("div");
  modal.className = "summary-overlay";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "false");
  modal.setAttribute("aria-labelledby", "summary-title");
  summaryState.modal = modal;
  summaryPreviousFocus = document.activeElement;

  modal.innerHTML = `
    <div class="summary-card" id="summary-panel" tabindex="-1">
      <div class="summary-card-header">
        <h2 class="summary-title" id="summary-title">AI 要闻简报</h2>
      </div>
      <div class="summary-card-body" tabindex="0" aria-label="简报正文"></div>
    </div>`;

  modal.addEventListener("click", (e) => {
    if (e.target === modal) dismissSummaryModal();
  });
  document.body.appendChild(modal);
  modal.querySelector(".summary-card")?.focus({ preventScroll: true });
  updateSummaryButton();
  refreshModalBody();

  return modal;
}

function onSummaryClick() {
  // The floating button owns the brief: one click opens it (and starts
  // generating when needed), another click collapses it.
  if (summaryState.modal) {
    dismissSummaryModal();
    return;
  }
  buildSummaryModal();
  if (!summaryState.text && !summaryState.loading && !summaryState.waiting) {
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
function feedCards() { return $$(".story"); }
function columnEls() { return $$(".column"); }
function cardsIn(col) { return col ? [...col.querySelectorAll(".story")] : []; }

function visibleCardsIn(col) {
  return cardsIn(col).filter((card) => !card.classList.contains("hidden-by-search"));
}

function visibleColumns() {
  return $$(".column:not(.hidden-by-search)");
}

function cardIndexById(cards, id) {
  return id ? cards.findIndex((n) => n.dataset.itemId === id) : -1;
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
  const cards = $$(".story:not(.hidden-by-search)");
  const idx = cardIndexById(cards, vim.selectedId);
  if (idx === -1) clearSelection();
  else paintSelection(cards[idx]);
}

function selectCard(node, { scroll = true } = {}) {
  if (!node) { clearSelection(); return; }
  vim.selectedId = node.dataset.itemId || null;
  paintSelection(node);
  if (!scroll) return;
  const rect = node.getBoundingClientRect();
  const listBounds = node.closest(".column-list").getBoundingClientRect();
  const offscreen = rect.top < listBounds.top || rect.bottom > listBounds.bottom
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
  state.searchQuery = "";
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
  state.searchQuery = query;

  let totalVisible = 0;
  let totalAll = 0;

  columnEls().forEach((col) => {
    const cards = cardsIn(col);
    let colVisible = 0;
    cards.forEach((card) => {
      const titleEl = card.querySelector(".title");
      const titles = [titleEl?.textContent || "", titleEl?.title || ""];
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
  if (isTypingTarget(e.target)) return;
  const selectedCard = $(".story.selected:not(.hidden-by-search)");
  // Keep Enter's native behaviour on focused controls only when no card is
  // selected; otherwise Enter always opens the selected article.
  if (k === "Enter" && e.target.closest("button, a[href]") && !selectedCard) return;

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
    case "s": e.preventDefault(); onSummaryClick(); break;
    case "t": e.preventDefault(); setTheme(state.theme === "dark" ? "light" : "dark"); break;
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
        if (!els.feed.childElementCount) {
          render();
        } else {
          for (const column of groupColumns()) {
            if (!column.items.length && !state.sourceCounts.has(column.source)) updateColumn(column);
          }
          applySearchFilter();
        }
        renderFeedStatus();
        break;
      case "source": {
        const column = groupColumns().find(({ source }) => source === payload.key);
        if (column) {
          updateColumn(column, payload.changed);
          refreshColumns();
        }
        renderFeedStatus();
        break;
      }
      case "translate": scheduleTranslationUpdate(payload.itemId, payload.field); break;
      case "settled":
        for (const column of groupColumns()) updateColumn(column, !column.items.length);
        renderFeedStatus();
        refreshColumns();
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
  // Theme (topbar button is optional; keyboard T and the summary modal still work)
  els.theme?.addEventListener("click", () =>
    setTheme(state.theme === "dark" ? "light" : "dark"));

  // Reading size
  els.readerButton?.addEventListener("click", cycleReadingSize);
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
  setupApiBridge();
  bindEvents();
  setupGlassSheen(els.categoryTabs);
  setTheme(state.theme);
  applyReadingSize();
  startLastUpdatedTimer();
  loadFeed();
}
