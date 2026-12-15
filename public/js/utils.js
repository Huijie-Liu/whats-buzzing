// =========================================================================
// utils.js — Shared utilities used across the frontend
// =========================================================================

// ---- DOM helpers -------------------------------------------------------

/** Shorthand for document.querySelector. */
export function $(sel) { return document.querySelector(sel); }

/** Shorthand for document.querySelectorAll (returns an array). */
export function $$(sel) { return [...document.querySelectorAll(sel)]; }

// ---- String utilities --------------------------------------------------

export function toText(value) {
  return String(value ?? "");
}

export function escapeHtml(str) {
  return toText(str).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

export function httpUrl(value) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
      ? url.href : "";
  } catch {
    return "";
  }
}

export function isLiveTitle(title) {
  return /^Live\b|^LIVE\b|^\[Live\]|^【直播】|直播\|/.test(title || "");
}

let dateFormatter;

export function formatRelativeTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  const minutes = Math.max(0, Math.floor(diff / 60000));
  if (minutes < 1)  return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24)   return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7)     return `${days} 天前`;
  dateFormatter ??= new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  });
  return dateFormatter.format(date);
}


// ---- NDJSON stream reader ---------------------------------------------

/**
 * Read an NDJSON stream from a fetch Response body.
 *
 * Calls `onEvent(event)` for each parsed JSON object. The callback can
 * return false to close the reader once the endpoint sends a terminal event.
 *
 * Usage::
 *
 *   const response = await fetch("/api/feed?source=all");
 *   await streamNdjson(response, (event) => {
 *     if (event.type === "source") { ... }
 *   });
 */
export async function streamNdjson(response, onEvent) {
  if (!response.body) throw new Error("浏览器不支持流式响应");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  let ended = false;
  try {
    while (!ended) {
      const { value, done } = await reader.read();
      ended = done;
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = done ? "" : lines.pop() || "";

      for (const line of lines) {
        if (!line.trim()) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event && typeof event === "object" && onEvent(event) === false) return;
      }
    }
  } finally {
    if (!ended) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
