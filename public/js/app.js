// =========================================================================
// app.js — Entry point
// =========================================================================
//
// What's Buzzing — a multi-source news aggregator with AI summaries
// and vim-style keyboard navigation.
//
// Architecture
// ┌──────────┐    ┌──────────┐    ┌──────────┐
// │ core.js  │◄───│  api.js  │◄───│  ui.js   │
// │ state    │    │ network  │    │ DOM      │
// │ utils    │    │ streams  │    │ render   │
// │ config   │    │ summary  │    │ keyboard │
// └──────────┘    └──────────┘    └──────────┘
//                                      ▲
//                   ┌──────────────────┘
//                   │  app.js (entry)
//                   └──────────────────┘
// =========================================================================

import { init } from './ui.js';
import { initLiquidGlass } from './liquid-glass.js';

// Boot the application once the DOM is ready.
function boot() {
  init();
  initLiquidGlass();
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}

// Register service worker for offline caching (PWA)
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then((registration) => registration.update())
      .catch(() => {
        // Fail silently — the app works without offline support
      });

    // Reload open pages when upgrading an existing worker.
    let controller = navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      const next = navigator.serviceWorker.controller;
      if (controller && next && next !== controller) window.location.reload();
      controller = next;
    });
  });
}
