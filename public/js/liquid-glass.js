// Real WebGL2 liquid glass for the main controls and the brief dialog.
// The lens engine and DOM backdrop painter are copied verbatim (MIT) from
// https://github.com/bilalgursen/liquid-glass — see vendor/.

import {
  DESIGN_HEIGHT,
  GLOW,
  LIGHT,
  SPRINGS,
  clamp,
  getGlassEngine,
  lerp,
  stepSpring,
  surfaceColorOf,
} from './vendor/liquid-glass-engine.js';
import { drawDom } from './vendor/liquid-glass-snapshot.js';

const PAD_X = 12;
const PAD_TOP = 12;
const PAD_BOTTOM = 24;
const PRESS_SCALE = 1.08;
const HOVER_SCALE = 1.04;
const HOVER_GROW = 0.08;

// GlassCard optics, copied from glass-card.tsx (MIT).
const CARD_OPTICS = {
  tint: 0.95,
  darkTint: 0.86,
  blur: 18,
  frostMix: 1,
  frostEdge: 1,
  saturation: 1.5,
  borderAlpha: 0,
  borderWidth: 0.95,
  outlineAlpha: 0,
  outlineWidth: 0.1,
};

const hosts = new Map();
let engine = null;
let observed = false;
let repaintTimer = 0;
let bodyObserver = null;
let feedObserver = null;
let releaseBound = false;

function isDisabledByPreference() {
  return window.matchMedia('(prefers-reduced-transparency: reduce)').matches
    || window.matchMedia('(prefers-contrast: more)').matches;
}

function configFor(host) {
  if (host.matches('.category-tabs')) return { kind: 'control', label: 'dock', pressScale: false, swell: false };
  if (host.id === 'summaryButton') return { kind: 'control', label: 'fab', pressScale: true };
  if (host.id === 'searchBar') return { kind: 'control', label: 'search', pressScale: true };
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
  host.setAttribute('data-lg-host', '');
  if (getComputedStyle(host).position === 'static') {
    host.style.position = 'relative';
  }
  host.prepend(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }

  const isCard = cfg.kind === 'card';
  const swell = !isCard && cfg.swell !== false;
  const state = {
    w: 0,
    h: 0,
    corner: null,
    color: [1, 1, 1],
    surface: [1, 1, 1],
    padX: PAD_X,
    padTop: PAD_TOP,
    padBottom: PAD_BOTTOM,
    settle: 0,
    wasLoading: host.classList.contains('summary-loading'),
    wasDone: host.classList.contains('summary-done') && !host.classList.contains('summary-loading'),
  };
  const hovered = { value: false };
  const pressed = { value: false };
  const press = { x: 0, v: 0 };
  const growX = { x: 0, v: 0 };
  const growY = { x: 0, v: 0 };
  const scale = { x: 1, v: 0 };

  function readHost() {
    state.w = host.offsetWidth;
    state.h = host.offsetHeight;
    const style = getComputedStyle(host);
    state.corner = radiusOf(style, state.w, state.h);
    const parentColor = parseColor(surfaceColorOf(host.parentElement));
    state.surface = [parentColor[0], parentColor[1], parentColor[2]];
    const themeDark = document.body.classList.contains('theme-dark');
    if (isCard) {
      const darkCard = parseColor('#282828');
      state.color = themeDark ? [darkCard[0], darkCard[1], darkCard[2]] : [1, 1, 1];
      state.padX = PAD_X;
      state.padTop = PAD_TOP;
      state.padBottom = PAD_BOTTOM;
    } else {
      const custom = style.getPropertyValue('--glass-tint').trim();
      const resolved = custom ? parseColor(custom) : null;
      const lum = 0.2126 * state.surface[0] + 0.7152 * state.surface[1] + 0.0722 * state.surface[2];
      state.color = resolved ? [resolved[0], resolved[1], resolved[2]] : (themeDark || lum < 0.5 ? [0, 0, 0] : [1, 1, 1]);
      // Room for the hover/press swell and the drop shadow, kept constant so the canvas never resizes per frame.
      const growMax = state.h * HOVER_GROW * 1.2;
      state.padX = Math.max(PAD_X, Math.ceil((state.w / 2) * PRESS_SCALE + growMax - state.w / 2 + 6));
      state.padTop = Math.max(PAD_TOP, Math.ceil((state.h / 2) * PRESS_SCALE + growMax - state.h / 2 + 6));
      state.padBottom = Math.max(PAD_BOTTOM, state.padTop + 6);
    }
  }

  function buildLens(refresh) {
    if (refresh) readHost();
    const { w, h, corner, padX, padTop, padBottom } = state;
    if (w < 2 || h < 2) return null;
    const rect = host.getBoundingClientRect();
    const unit = h / DESIGN_HEIGHT;
    const width = w + padX * 2;
    const height = h + padTop + padBottom;
    const left = -padX - host.clientLeft;
    const top = -padTop - host.clientTop;
    const skip = (el) => el.hasAttribute('data-lg-host') || el.hasAttribute('data-lg-skip');
    const themeDark = document.body.classList.contains('theme-dark');

    let radius;
    let bevel;
    let band;
    let hx;
    let hy;
    let cx;
    let cy;
    if (isCard) {
      radius = corner === null ? 999 : corner;
      bevel = DESIGN_HEIGHT * 0.42;
      band = corner === null ? undefined : bevel * 0.35;
      hx = w / 2;
      hy = h / 2;
      cx = padX + w / 2;
      cy = padTop + h / 2;
    } else {
      const p = clamp(press.x, -0.12, 1.15);
      const s = Math.max(0.5, scale.x);
      const k = lerp(1, PRESS_SCALE, p) / s;
      const grow = (h * HOVER_GROW) / s;
      hx = (w / 2) * k + grow * growX.x;
      hy = (h / 2) * k + grow * growY.x;
      cx = padX + w / 2;
      cy = padTop + h / 2;
      radius = corner === null ? 999 : corner * (hy / (h / 2));
      const bevelBase = lerp(DESIGN_HEIGHT * 0.43, 62, p);
      bevel = corner === null ? bevelBase : Math.min(bevelBase, (radius / unit) * 1.2);
      band = corner === null ? undefined : bevelBase * 0.35;
    }

    const common = {
      left,
      top,
      width,
      height,
      unit,
      cx,
      cy,
      hx,
      hy,
      radius,
      bodyX: 0,
      bevel,
      band,
      cursorLight: !isCard,
      pointerLight: !isCard,
      edgeClear: 0.2,
      color: state.color,
      surface: state.surface,
      screenX: rect.left + rect.width / 2,
      screenY: rect.top + rect.height / 2,
      scale: rect.width / Math.max(w, 1e-3),
    };

    const snapshot = (back) => {
      const r = host.getBoundingClientRect();
      // The layout frame without the hover/press scale (which the canvas itself already applies).
      const lx = r.left + (r.width - w) / 2;
      const ly = r.top + (r.height - h) / 2;
      back.save();
      drawDom(back, document.body, {
        origin: { left: lx - padX, top: ly - padTop },
        region: {
          left: lx - padX,
          top: ly - padTop,
          right: lx + w + padX,
          bottom: ly + h + padBottom,
        },
        skip,
        onStale: () => {
          view.dirty = true;
          engine?.wake();
        },
      });
      back.restore();
    };

    if (isCard) {
      return {
        ...common,
        shadow: 0,
        shadowSoftness: 34,
        shadowOffset: 0,
        strength: 0.0001,
        border: themeDark ? [1, 1, 1] : [0, 0, 0],
        borderAlpha: themeDark ? 0.45 : CARD_OPTICS.borderAlpha,
        borderWidth: CARD_OPTICS.borderWidth,
        outline: themeDark ? { color: [0, 0, 0], alpha: 0.17, width: CARD_OPTICS.outlineWidth } : undefined,
        tune: {
          bendCurve: 12,
          bendDepth: 0.7,
          saturation: CARD_OPTICS.saturation,
          frostEdge: CARD_OPTICS.frostEdge,
          mirror: 0,
          light: 0,
          shadow: 0,
        },
        refraction: {
          paint: snapshot,
          refract: 1,
          magnify: 0,
          dispersion: 0,
          blurCenter: 0.35,
          blurEdge: 2.2,
          frost: themeDark ? CARD_OPTICS.darkTint : CARD_OPTICS.tint,
          blur: CARD_OPTICS.blur,
          blurMix: CARD_OPTICS.frostMix,
          radial: 0.065,
        },
      };
    }

    // No rim mirror picture: clear glass keeps its own rim light and specular, without copying neighbours.
    if (cfg.label === 'fab') {
      // The floating brief button sits alone over the page: give its glass a clearer edge and weight.
      return {
        ...common,
        shadow: 0.26 * lerp(0.75, 1, clamp(press.x)),
        shadowSoftness: 30,
        shadowOffset: 12,
        strength: 1,
        border: [1, 1, 1],
        borderAlpha: themeDark ? 0.38 : 0.82,
        borderWidth: 1.1,
        outline: { color: [0, 0, 0], alpha: themeDark ? 0.38 : 0.14, width: 1 },
        tune: { mirror: 0, rim: 1.15, inner: 1, caustic: 1.1, reflection: 1.05 },
        refraction: {
          paint: snapshot,
          refract: 44 * clamp(1 - press.x * 0.1, 0.75, 1.1),
          magnify: 0,
          dispersion: 0.12,
          blurCenter: 0.35,
          blurEdge: 2.2,
          frost: 0.72,
          blur: 0,
        },
      };
    }
    if (cfg.label === 'dock') {
      // Frosted dock: softened backdrop keeps feed text from showing through the tabs.
      return {
        ...common,
        shadow: 0.16 * lerp(0.7, 1, clamp(press.x)),
        shadowSoftness: 26,
        shadowOffset: 14,
        strength: 1,
        tune: { mirror: 0, rim: 1.05 },
        refraction: {
          paint: snapshot,
          refract: 26,
          magnify: 0,
          dispersion: 0.05,
          blurCenter: 1.8,
          blurEdge: 2.4,
          frost: 0.74,
          blur: 10,
        },
      };
    }
    return {
      ...common,
      shadow: 0.12 * lerp(0.55, 1, clamp(press.x)),
      shadowSoftness: 34 * lerp(0.6, 1, clamp(press.x)),
      shadowOffset: 22 * lerp(0.5, 1, clamp(press.x)),
      strength: 1,
      tune: { mirror: 0 },
      refraction: {
        paint: snapshot,
        refract: 44 * clamp(1 - press.x * 0.1, 0.75, 1.1),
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
    button: false,
    choices: false,
    pull: false,
    grow: 1,
    step: (dt, still) => {
      if (!swell) return false;
      // Keep the dock's scale frozen while a tab drag is in progress so geometry stays stable.
      if (host.classList.contains('is-dragging')) return false;
      if (still) {
        state.settle = 0;
        press.x = press.v = growX.x = growX.v = growY.x = growY.v = 0;
        scale.x = 1;
        scale.v = 0;
        view.grow = 1;
        return false;
      }
      if (state.settle > 0) state.settle = Math.max(0, state.settle - dt);
      const greeting = state.settle > 0;
      const down = (pressed.value || view.held === true || greeting) && cfg.pressScale !== false;
      const hover = hovered.value || greeting ? 1 : 0;
      const target = down ? PRESS_SCALE : hover ? HOVER_SCALE : 1;
      const a = stepSpring(press, down ? 1 : 0, SPRINGS.press, dt);
      const b = stepSpring(growX, hover, SPRINGS.hoverX, dt);
      const c = stepSpring(growY, hover, SPRINGS.hoverY, dt);
      const d = stepSpring(scale, target, SPRINGS.press, dt);
      view.grow = scale.x;
      return a || b || c || d || greeting;
    },
    lens: (refresh) => buildLens(refresh),
    drawn: () => { host.dataset.lgReady = ''; },
    lost: () => { delete host.dataset.lgReady; },
  };

  const wake = () => engine?.wake();
  const markDirty = () => { view.dirty = true; wake(); };
  const markRepaint = () => { view.repaint = true; wake(); };
  const triggerPulse = (hold = 0.7) => {
    state.settle = Math.max(state.settle, hold);
    growX.v += 24;
    growY.v += 20;
    view.dirty = true;
    wake();
  };

  const onEnter = (e) => {
    if (!swell || e.pointerType !== 'mouse') return;
    hovered.value = true;
    wake();
  };
  const onLeave = () => {
    if (!swell || host.classList.contains('is-dragging')) return;
    hovered.value = false;
    pressed.value = false;
    wake();
  };
  const onDown = () => {
    if (!swell) return;
    pressed.value = true;
    wake();
  };
  const onUp = () => {
    if (!swell || !pressed.value) return;
    pressed.value = false;
    wake();
  };
  if (swell) {
    host.addEventListener('pointerenter', onEnter);
    host.addEventListener('pointerleave', onLeave);
    host.addEventListener('pointerdown', onDown);
    host.addEventListener('pointerup', onUp);
    host.addEventListener('pointercancel', onUp);
  }

  const ro = new ResizeObserver(markDirty);
  ro.observe(host);
  const io = new IntersectionObserver(([entry]) => {
    view.visible = entry.isIntersecting;
    wake();
  });
  io.observe(host);
  const mo = new MutationObserver(() => {
    if (cfg.label === 'fab') {
      const loading = host.classList.contains('summary-loading');
      const done = host.classList.contains('summary-done') && !loading;
      if (loading && !state.wasLoading) triggerPulse(0.22);
      if (done && !state.wasDone) triggerPulse(0.75);
      state.wasLoading = loading;
      state.wasDone = done;
    }
    markDirty();
  });
  mo.observe(host, { attributes: true, attributeFilter: ['class', 'data-state', 'aria-expanded'], childList: false });

  hosts.set(host, { view, markDirty, markRepaint, ro, io, mo, onEnter, onLeave, onDown, onUp });
  engine.add(view);
}

function detach(host) {
  const entry = hosts.get(host);
  if (!entry) return;
  hosts.delete(host);
  entry.ro.disconnect();
  entry.io.disconnect();
  entry.mo.disconnect();
  host.removeEventListener('pointerenter', entry.onEnter);
  host.removeEventListener('pointerleave', entry.onLeave);
  host.removeEventListener('pointerdown', entry.onDown);
  host.removeEventListener('pointerup', entry.onUp);
  host.removeEventListener('pointercancel', entry.onUp);
  engine?.remove(entry.view);
  host.querySelector('.lg-canvas')?.remove();
  host.classList.remove('lg-host', 'lg-control', 'lg-card');
  host.removeAttribute('data-lg-host');
  delete host.dataset.lgReady;
  host.style.removeProperty('scale');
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
  // No press flash / pointer light at all: the kit's click glow reads as a distracting white flare.
  GLOW.amount = 0;
  GLOW.stack = 0;
  GLOW.select = 0;
  GLOW.halo = 0;
  LIGHT.on = false;
  LIGHT.strength = 0;
  LIGHT.strengthDark = 0;
  LIGHT.press = 0;
  try {
    engine = getGlassEngine();
  } catch {
    engine = null;
  }
  if (!engine) return;
  observed = true;
  scan();

  if (!releaseBound) {
    releaseBound = true;
    const release = () => {
      for (const entry of hosts.values()) entry.onUp();
    };
    window.addEventListener('pointerup', release, { passive: true, capture: true });
    window.addEventListener('pointercancel', release, { passive: true, capture: true });
  }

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
