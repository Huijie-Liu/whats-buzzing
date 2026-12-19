// Real WebGL2 liquid glass for the main controls and the brief dialog.
// The lens engine and DOM backdrop painter are copied verbatim (MIT) from
// https://github.com/bilalgursen/liquid-glass — see vendor/.

import { DESIGN_HEIGHT, GLOW, LIGHT, getGlassEngine, surfaceColorOf } from './vendor/liquid-glass-engine.js';
import { drawAround, drawDom } from './vendor/liquid-glass-snapshot.js';

const PAD_X = 12;
const PAD_TOP = 12;
const PAD_BOTTOM = 24;

const CARD_OPTICS = {
  tint: 0.6,
  blur: 10.25,
  borderColor: [0, 0, 0],
  borderAlpha: 0.08,
  borderWidth: 0.3,
  outlineColor: [0, 0, 0],
  outlineAlpha: 0,
  outlineWidth: 0.1,
  frostMix: 0.89,
  frostEdge: 1.15,
};

const hosts = new Map();
let engine = null;
let observed = false;
let repaintTimer = 0;
let bodyObserver = null;
let feedObserver = null;

function isDisabledByPreference() {
  return window.matchMedia('(prefers-reduced-transparency: reduce)').matches
    || window.matchMedia('(prefers-contrast: more)').matches;
}

function configFor(host) {
  if (host.matches('.category-tabs')) return { kind: 'control', label: 'dock' };
  if (host.id === 'summaryButton') return { kind: 'control', label: 'fab' };
  if (host.id === 'searchBar') return { kind: 'control', label: 'search' };
  if (host.matches('.summary-card')) return { kind: 'card', label: 'brief' };
  return null;
}

function parseColor(css) {
  try {
    return engine.resolveColor(css);
  } catch {
    return [1, 1, 1, 1];
  }
}

function radiusOf(style, w, h) {
  const all = style.borderRadius;
  if (all && !all.includes(' ') && !all.includes('/') && !all.includes('%')) {
    return Math.min(parseFloat(all) || 0, w / 2, h / 2);
  }
  const px = parseFloat(style.borderTopLeftRadius) || 0;
  return px >= Math.min(w, h) / 2 - 0.5 ? null : px;
}

function attach(host) {
  if (!engine || hosts.has(host)) return;
  const cfg = configFor(host);
  if (!cfg) return;

  const canvas = document.createElement('canvas');
  canvas.className = 'lg-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.position = 'absolute';
  canvas.style.zIndex = '-1';
  canvas.style.maxWidth = 'none';
  canvas.style.pointerEvents = 'none';
  canvas.style.width = '0';
  canvas.style.height = '0';
  host.classList.add('lg-host', 'lg-' + cfg.kind);
  if (getComputedStyle(host).position === 'static') {
    host.style.position = 'relative';
  }
  host.prepend(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }

  const state = { w: 0, h: 0, corner: null, color: [1, 1, 1], surface: [1, 1, 1] };
  const isCard = cfg.kind === 'card';

  function readHost() {
    state.w = host.offsetWidth;
    state.h = host.offsetHeight;
    const style = getComputedStyle(host);
    state.corner = radiusOf(style, state.w, state.h);
    const parentColor = parseColor(surfaceColorOf(host.parentElement));
    state.surface = [parentColor[0], parentColor[1], parentColor[2]];
    const themeDark = document.body.classList.contains('theme-dark');
    if (isCard) {
      state.color = themeDark ? [0, 0, 0] : [1, 1, 1];
    } else {
      const custom = style.getPropertyValue('--glass-tint').trim();
      const resolved = custom ? parseColor(custom) : null;
      const lum = 0.2126 * state.surface[0] + 0.7152 * state.surface[1] + 0.0722 * state.surface[2];
      state.color = resolved ? [resolved[0], resolved[1], resolved[2]] : (themeDark || lum < 0.5 ? [0, 0, 0] : [1, 1, 1]);
    }
  }

  function buildLens(refresh) {
    if (refresh) readHost();
    const { w, h, corner } = state;
    if (w < 2 || h < 2) return null;
    const rect = host.getBoundingClientRect();
    const unit = h / DESIGN_HEIGHT;
    const radius = corner === null ? 999 : corner;
    const bevel = DESIGN_HEIGHT * 0.42;
    const width = w + PAD_X * 2;
    const height = h + PAD_TOP + PAD_BOTTOM;
    const left = -PAD_X - host.clientLeft;
    const top = -PAD_TOP - host.clientTop;
    const box = {
      left: rect.left - PAD_X,
      top: rect.top - PAD_TOP,
      width,
      height,
    };
    const skip = (el) => el.hasAttribute('data-lg-host') || el.hasAttribute('data-lg-skip');
    const themeDark = document.body.classList.contains('theme-dark');
    const common = {
      left,
      top,
      width,
      height,
      unit,
      cx: PAD_X + w / 2,
      cy: PAD_TOP + h / 2,
      hx: w / 2,
      hy: h / 2,
      radius,
      bodyX: 0,
      bevel: corner === null ? bevel : Math.min(bevel, (radius / unit) * 1.2),
      band: corner === null ? undefined : bevel * 0.35,
      cursorLight: isCard ? false : true,
      pointerLight: !isCard,
      edgeClear: 0.2,
      color: state.color,
      surface: state.surface,
      screenX: rect.left + rect.width / 2,
      screenY: rect.top + rect.height / 2,
      scale: rect.width / Math.max(w, 1e-3),
      reflection: isCard ? undefined : {
        height: h,
        paint: (around, reach) => {
          const r = host.getBoundingClientRect();
          const boxNow = {
            left: r.left - PAD_X,
            top: r.top - PAD_TOP,
            width,
            height,
          };
          drawAround(around, document.body, boxNow, reach, { skip });
        },
      },
    };

    if (isCard) {
      const borderColor = themeDark ? [1, 1, 1] : CARD_OPTICS.borderColor;
      const outline = themeDark && CARD_OPTICS.outlineAlpha > 0
        ? { color: CARD_OPTICS.outlineColor, alpha: CARD_OPTICS.outlineAlpha, width: CARD_OPTICS.outlineWidth }
        : undefined;
      return {
        ...common,
        shadow: 0,
        shadowSoftness: 34,
        shadowOffset: 0,
        strength: 0.0001,
        border: borderColor,
        borderAlpha: themeDark ? 0.79 : CARD_OPTICS.borderAlpha,
        borderWidth: CARD_OPTICS.borderWidth,
        outline,
        tune: {
          bendCurve: 12,
          bendDepth: 0.7,
          saturation: 1.5,
          frostEdge: CARD_OPTICS.frostEdge,
          light: 0,
          shadow: 0,
        },
        refraction: {
          paint: (back) => {
            const r = host.getBoundingClientRect();
            back.save();
            drawDom(back, document.body, {
              origin: { left: r.left - PAD_X, top: r.top - PAD_TOP },
              region: {
                left: r.left - PAD_X,
                top: r.top - PAD_TOP,
                right: r.right + PAD_X,
                bottom: r.bottom + PAD_BOTTOM,
              },
              skip,
              onStale: () => {
                view.dirty = true;
                engine?.wake();
              },
            });
            back.restore();
          },
          refract: 1,
          magnify: 0,
          dispersion: 0,
          blurCenter: 0.35,
          blurEdge: 2.2,
          frost: themeDark ? 0.6 : 0.6,
          blur: CARD_OPTICS.blur,
          blurMix: CARD_OPTICS.frostMix,
          radial: 0.065,
        },
      };
    }

    return {
      ...common,
      shadow: 0.12,
      shadowSoftness: 34,
      shadowOffset: 22,
      strength: 1,
      refraction: {
        paint: (back) => {
          const r = host.getBoundingClientRect();
          back.save();
          drawDom(back, document.body, {
            origin: { left: r.left - PAD_X, top: r.top - PAD_TOP },
            region: {
              left: r.left - PAD_X,
              top: r.top - PAD_TOP,
              right: r.right + PAD_X,
              bottom: r.bottom + PAD_BOTTOM,
            },
            skip,
            onStale: () => {
              view.dirty = true;
              engine?.wake();
            },
          });
          back.restore();
        },
        refract: 44,
        magnify: 0,
        dispersion: 0.12,
        blurCenter: 0.35,
        blurEdge: 2.2,
        frost: 0.6,
        blur: 0,
      },
    };
  }

  const view = {
    canvas,
    ctx,
    dirty: true,
    visible: true,
    button: !isCard,
    pull: false,
    grow: 1,
    step: () => false,
    lens: (refresh) => buildLens(refresh),
    drawn: () => { host.dataset.lgReady = ''; },
    lost: () => { delete host.dataset.lgReady; },
  };

  const wake = () => engine?.wake();
  const markDirty = () => { view.dirty = true; wake(); };
  const markRepaint = () => { view.repaint = true; wake(); };

  const ro = new ResizeObserver(markDirty);
  ro.observe(host);
  const io = new IntersectionObserver(([entry]) => {
    view.visible = entry.isIntersecting;
    wake();
  });
  io.observe(host);
  const mo = new MutationObserver(markDirty);
  mo.observe(host, { attributes: true, attributeFilter: ['class', 'data-state', 'aria-expanded'], childList: false });

  hosts.set(host, { view, markDirty, markRepaint, ro, io, mo });
  engine.add(view);
}

function detach(host) {
  const entry = hosts.get(host);
  if (!entry) return;
  hosts.delete(host);
  entry.ro.disconnect();
  entry.io.disconnect();
  entry.mo.disconnect();
  engine?.remove(entry.view);
  host.querySelector('.lg-canvas')?.remove();
  host.classList.remove('lg-host', 'lg-control', 'lg-card');
  delete host.dataset.lgReady;
}

function scheduleRepaint() {
  if (!hosts.size || repaintTimer) return;
  repaintTimer = setTimeout(() => {
    repaintTimer = 0;
    for (const { view } of hosts.values()) {
      if (!view.visible) continue;
      view.repaint = true;
    }
    engine?.wake();
  }, 140);
}

function scan() {
  if (!engine) return;
  document.querySelectorAll('.category-tabs, #summaryButton, #searchBar, .summary-card').forEach(attach);
  for (const host of hosts.keys()) {
    if (!host.isConnected) detach(host);
  }
}

export function initLiquidGlass() {
  if (observed || isDisabledByPreference()) return;
  // Tone the press flash / pointer light down: the kit's default glow is very bright on controls.
  GLOW.amount = 1.05;
  GLOW.stack = 1.5;
  GLOW.select = 0.22;
  GLOW.halo = 0.12;
  LIGHT.strength = 0.16;
  LIGHT.strengthDark = 0.1;
  LIGHT.press = 0.6;
  try {
    engine = getGlassEngine();
  } catch {
    engine = null;
  }
  if (!engine) return;
  observed = true;
  scan();

  bodyObserver = new MutationObserver((mutations) => {
    const themeChanged = mutations.some((m) => m.type === 'attributes');
    scan();
    if (themeChanged) {
      for (const { markDirty } of hosts.values()) markDirty();
    } else {
      scheduleRepaint();
    }
  });
  bodyObserver.observe(document.body, {
    childList: true,
    attributes: true,
    attributeFilter: ['class'],
  });
  window.addEventListener('scroll', scheduleRepaint, { capture: true, passive: true });
  window.addEventListener('resize', scheduleRepaint, { passive: true });
  const feed = document.getElementById('feed');
  if (feed) {
    feedObserver = new MutationObserver(scheduleRepaint);
    feedObserver.observe(feed, { childList: true, subtree: true, characterData: true });
  }
}
