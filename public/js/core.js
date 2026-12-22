// =========================================================================
// core.js — State management, storage, utilities & configuration
// =========================================================================

// ---- Configuration -------------------------------------------------------

export const SOURCE_GROUPS = [
  { key: "hot",       label: "热点" },
  { key: "general",   label: "综合" },
  { key: "business",  label: "财经" },
  { key: "tech",      label: "科技" },
  { key: "sports",    label: "体育" },
];

// Each source carries its own visual identity:
//   mark    — short glyph shown in the column's brand tile
//   tagline — one-line editorial descriptor under the column name
//   persona — typographic / layout family (see styles.css §14)
export const SOURCES = [
  { key: "zhihu",      label: "知乎热榜",       accent: "#0066ff", group: "hot",      persona: "community",  mark: "知",   tagline: "中文互联网在热议什么" },
  { key: "linux_do_top", label: "LINUX DO 热榜", accent: "#0a8ed6", group: "hot",      persona: "community",  mark: "热",   tagline: "社区每日高赞话题" },
  { key: "hn",         label: "Hacker News",    accent: "#f0652f", group: "hot",      persona: "tech",       mark: "Y",    tagline: "技术圈的风向标" },
  { key: "google_zh",  label: "Google News 中国", accent: "#34a853", group: "hot",     persona: "aggregator", mark: "G",    tagline: "中文头条一屏聚合" },
  { key: "cls_hot",    label: "财联社热榜",     accent: "#d92c38", group: "hot",      persona: "wire",       mark: "财",   tagline: "财经热门文章排行榜" },
  { key: "reuters",    label: "路透社",         accent: "#ff8000", group: "general",  persona: "wire",       mark: "R",    tagline: "全球第一手快讯" },
  { key: "bbc",        label: "BBC",            accent: "#b80000", group: "general",  persona: "wire",       mark: "BBC",  tagline: "世界新闻的基准" },
  { key: "guardian",   label: "卫报",           accent: "#052962", group: "general",  persona: "paper",      mark: "G",    tagline: "自由派的全球视角" },
  { key: "washingtonpost", label: "华盛顿邮报", accent: "#1a1a1a", group: "general",  persona: "paper",      mark: "W",    tagline: "美国政治的现场" },
  { key: "atlantic",   label: "大西洋周刊",     accent: "#111111", group: "general",  persona: "paper",      mark: "A",    tagline: "值得慢读的观念" },
  { key: "newyorker",  label: "纽约客",         accent: "#e60000", group: "general",  persona: "paper",      mark: "N",    tagline: "故事、评论与现场" },
  { key: "bloomberg",  label: "彭博社",         accent: "#0068ff", group: "business", persona: "wire",       mark: "B",    tagline: "市场与资本的温度" },
  { key: "cls",        label: "财联社",         accent: "#d92c38", group: "business", persona: "wire",       mark: "财",   tagline: "实时财经电报" },
  { key: "economist",  label: "经济学人",       accent: "#d71920", group: "business", persona: "paper",      mark: "E",    tagline: "全球政经深度分析" },
  { key: "verge",      label: "The Verge",      accent: "#e2127a", group: "tech",     persona: "tech",       mark: "V",    tagline: "科技与文化的交汇" },
  { key: "mit_tech",   label: "MIT 科技评论",   accent: "#ff5a00", group: "tech",     persona: "paper",      mark: "MIT",  tagline: "技术如何改变世界" },
  { key: "linux_do",   label: "LINUX DO",       accent: "#0088cc", group: "tech",     persona: "community",  mark: "L",    tagline: "开发者的最新讨论" },
  { key: "hupu_nba",   label: "虎扑-篮球",     accent: "#c41230", group: "sports",    persona: "sports",     mark: "篮",   tagline: "JRs 的篮球场" },
  { key: "hupu_soccer", label: "虎扑-足球",     accent: "#019f4b", group: "sports",    persona: "sports",     mark: "足",   tagline: "JRs 的足球场" },
  { key: "hupu_lol",   label: "虎扑-LOL",      accent: "#6b3fa0", group: "sports",    persona: "sports",     mark: "LOL",  tagline: "召唤师峡谷热议" },
];

export const MAX_ITEMS_PER_TAB     = 50;
export const READ_STORAGE_KEY      = "readArticleIds";
export const THEME_STORAGE_KEY     = "themeMode";
export const READING_SIZE_KEY      = "readingSize";
export const MAX_READ_IDS          = 2000;

// Preferences are optional. The in-memory state stays authoritative when
// privacy settings block access or the origin runs out of storage.
function readSetting(key) {
  try { return localStorage.getItem(key); }
  catch { return null; }
}

export function saveSetting(key, value) {
  try { localStorage.setItem(key, value); }
  catch { /* Keep the change for this session. */ }
}

// ---- State ---------------------------------------------------------------

function initialSourceGroup() {
  const stored = readSetting("activeSourceGroup");
  return SOURCE_GROUPS.some((g) => g.key === stored) ? stored : "hot";
}

function loadReadIds() {
  try {
    const parsed = JSON.parse(readSetting(READ_STORAGE_KEY) || "[]");
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter(Boolean).slice(-MAX_READ_IDS));
  } catch {
    return new Set();
  }
}

const themeMode = readSetting(THEME_STORAGE_KEY);
export const state = {
  activeGroup: initialSourceGroup(),
  itemsById: new Map(),
  sourceUpdates: new Map(),
  sourceErrors: new Set(),
  pendingSources: new Set(),
  withImages: true,
  themeMode: ["light", "dark"].includes(themeMode) ? themeMode : "system",
  readingSize: readSetting(READING_SIZE_KEY) || "standard",
  loading: false,
  feedError: "",
  readIds: loadReadIds(),
  lastUpdated: null,
  searchQuery: "",
};

// ---- Storage helpers ----------------------------------------------------

export function saveReadIds() {
  const ids = Array.from(state.readIds).slice(-MAX_READ_IDS);
  state.readIds = new Set(ids);
  saveSetting(READ_STORAGE_KEY, JSON.stringify(ids));
}

export function markRead(item) {
  if (!item.id || state.readIds.has(item.id)) return false;
  state.readIds.add(item.id);
  saveReadIds();
  return true;
}

// ---- Source helpers ------------------------------------------------------

export function sourceMeta(sourceKey) {
  return SOURCES.find((s) => s.key === sourceKey);
}

export function sourceGroup(sourceKey) {
  return sourceMeta(sourceKey)?.group || "news";
}

export function activeGroupSources() {
  return SOURCES.filter((s) => s.group === state.activeGroup);
}

export function isInActiveGroup(item) {
  return sourceGroup(item.source) === state.activeGroup;
}

export function sourceCount(sourceKey) {
  return Math.min(state.sourceUpdates.get(sourceKey)?.count || 0, MAX_ITEMS_PER_TAB);
}

// Sources whose content is already Chinese — skip translation.
// Read from the config injected in index.html (kept in sync with
// NON_TRANSLATABLE_SOURCES in server.py); fall back to a hardcoded list
// so a missing config never breaks the page.
const _cfg = (window.__WHATS_BUZZING_CONFIG__ || {});
const NON_TRANSLATABLE_SOURCES = new Set(
  _cfg.nonTranslatableSources || ["zhihu", "google_zh", "linux_do", "linux_do_top", "hupu_nba", "hupu_soccer", "hupu_lol", "cls", "cls_hot"]
);

export function shouldTranslateSource(sourceKey) {
  return !NON_TRANSLATABLE_SOURCES.has(sourceKey);
}

export function setActiveGroup(groupKey) {
  if (!SOURCE_GROUPS.some((g) => g.key === groupKey)) return;
  state.activeGroup = groupKey;
  saveSetting("activeSourceGroup", groupKey);
}

// Per-group scroll/selection state preservation
export const groupScrollState = new Map();

// ---- Column grouping -----------------------------------------------------

// Sources that are already ranked by the server (e.g. HN top stories,
// Zhihu hot list) — preserve the server order instead of sorting by time.
const RANKED_SOURCES = new Set(["zhihu", "google_zh", "linux_do_top", "hupu_nba", "hupu_soccer", "hupu_lol", "hn", "cls_hot"]);

// Keep the original feed order for the briefing. Only sort the source being
// displayed, and reuse its ordered view until that source changes.
export function sourceColumn(source) {
  const update = state.sourceUpdates.get(source.key);
  if (update && !update.displayItems) {
    const compare = RANKED_SOURCES.has(source.key)
      ? (a, b) => (a.rank ?? 9999) - (b.rank ?? 9999)
      : (a, b) => (b.publishedAt || "").localeCompare(a.publishedAt || "");
    update.displayItems = update.items.slice().sort(compare).slice(0, MAX_ITEMS_PER_TAB);
  }
  return { ...source, source: source.key, items: update?.displayItems || [] };
}

export function groupColumns() {
  return activeGroupSources().map(sourceColumn);
}

/** Flat list of every item currently on screen (across all columns). */
export function displayedItems() {
  return groupColumns().flatMap((col) => col.items);
}

export function findItemById(id) {
  return state.itemsById.get(id);
}
