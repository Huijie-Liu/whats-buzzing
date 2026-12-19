// Glass tabs lens — adapted from GlassLens in bilalgursen/liquid-glass (MIT).
// The selected pill becomes a WebGL2 frosted-glass lens that swells while it travels
// between tabs, follows the pointer with spring physics and settles back into the flat
// highlight. The lens sits behind the labels: DOM text and icons stay crisp (no doubled
// or mirrored text), and only the glass body moves.

import {
  SPRINGS,
  clamp,
  getGlassEngine,
  lerp,
  stepSpring,
  surfaceColorOf,
} from './vendor/liquid-glass-engine.js';
import { drawDom } from './vendor/liquid-glass-snapshot.js';

const OPTION_UNITS = 80;
const OPTICS = (OPTION_UNITS * 1.35) / 120;
const TRAVEL_W = 0.14;
const TRAVEL_H = 0.18;
const HOLD = 100;
const GRACE = 80;

let engine = null;
let rootEl = null;
let syncRef = null;
let refreshColorsRef = null;
let initialized = false;

function cornerOf(el, w, h) {
  const v = getComputedStyle(el).borderTopLeftRadius;
  return v.endsWith('%') ? (Math.min(w, h) * parseFloat(v)) / 100 : parseFloat(v) || 0;
}

function initTabs(root) {
  if (initialized && rootEl === root) return true;
  if (window.matchMedia('(prefers-reduced-transparency: reduce)').matches
    || window.matchMedia('(prefers-contrast: more)').matches) return false;
  try {
    engine = getGlassEngine();
  } catch {
    engine = null;
  }
  if (!engine) return false;

  const canvas = document.createElement('canvas');
  canvas.className = 'lg-lens-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.position = 'absolute';
  canvas.style.zIndex = '1';
  canvas.style.maxWidth = 'none';
  canvas.style.pointerEvents = 'none';
  canvas.style.width = '0';
  canvas.style.height = '0';
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  root.prepend(canvas);
  root.classList.add('has-glass-lens');
  root.style.overflow = 'visible';

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let target = null;
  let active = false;
  let vertical = false;
  let pressed = false;
  let finger = -1;
  let byKey = false;
  let dragX = null;
  let dragY = null;
  let apart = false;
  let leaving = false;
  let holdTimer = 0;
  let graceTimer = 0;
  let fade = null;
  let color = [1, 1, 1];
  let surface = [1, 1, 1];

  const mx = { x: 0, v: 0 };
  const my = { x: 0, v: 0 };
  const mw = { x: 0, v: 0 };
  const mh = { x: 0, v: 0 };
  const mr = { x: 0, v: 0 };
  const press = { x: 0, v: 0 };
  const bud = { x: 1, v: 0 };
  const place = (b) => {
    mx.x = b.x; my.x = b.y; mw.x = b.w; mh.x = b.h;
    mr.x = b.r ?? Math.min(b.w, b.h) / 2;
    mx.v = my.v = mw.v = mh.v = mr.v = 0;
  };
  const options = () =>
    [...root.querySelectorAll('.category-tab')].map((el) => {
      const a = root.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      return { el, x: b.left - a.left + b.width / 2, y: b.top - a.top + b.height / 2, w: b.width, h: b.height };
    });
  const isColumn = (list) => list.length >= 2
    && Math.min(...list.map((o) => o.x + o.w / 2)) > Math.max(...list.map((o) => o.x - o.w / 2))
    && Math.max(...list.map((o) => o.y)) - Math.min(...list.map((o) => o.y)) > 0.5;
  const syncOrientation = () => {
    const attr = root.getAttribute('aria-orientation') ?? root.getAttribute('data-orientation');
    vertical = attr === 'vertical' || attr === 'horizontal' ? attr === 'vertical' : isColumn(options());
  };
  const clampGoal = (x, y, all, near, r) => {
    if (vertical) {
      const ys = all.map((o) => o.y);
      return { x: near.x, y: clamp(y, Math.min(...ys), Math.max(...ys)), w: near.w, h: near.h, r };
    }
    const xs = all.map((o) => o.x);
    return { x: clamp(x, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r };
  };
  const nearest = (x, y, list = options()) => {
    const col = vertical && isColumn(list);
    let best = null;
    let d = Infinity;
    for (const o of list) {
      const dd = vertical
        ? Math.abs(o.y - y) + (col ? 0 : Math.max(0, Math.abs(o.x - x) - o.w / 2) * 4)
        : Math.abs(o.x - x) + Math.abs(o.y - y) * 4;
      if (dd < d) { d = dd; best = o; }
    }
    return best;
  };
  const activeHighlight = () => root.querySelector('.category-tab.active .category-tab-highlight');
  const readColors = () => {
    const hl = activeHighlight();
    if (hl) {
      const c = engine.resolveColor(getComputedStyle(hl).backgroundColor);
      color = [c[0], c[1], c[2]];
    }
    const s = engine.resolveColor(surfaceColorOf(root.parentElement));
    surface = [s[0], s[1], s[2]];
  };
  refreshColorsRef = () => {
    readColors();
    if (active) {
      view.dirty = true;
      engine.wake();
    }
  };
  const stop = () => {
    active = false;
    press.x = press.v = 0;
    apart = leaving = false;
    bud.x = 1;
    bud.v = 0;
    fade?.cancel();
    fade = null;
    if (target) place(target);
    delete root.dataset.glassMoving;
    delete root.dataset.glassTraveling;
    root.querySelectorAll('.category-tab').forEach((tab) => tab.style.removeProperty('--lens'));
    view.dirty = true;
    engine.wake();
  };
  const start = () => {
    if (active || !target) return;
    place(target);
    active = true;
  };

  const skip = (el) => el.hasAttribute('data-lg-host') || el.hasAttribute('data-lg-skip');

  const view = {
    canvas,
    ctx,
    dirty: false,
    visible: true,
    button: false,
    pull: false,
    step: (dt, still) => {
      if (!active || !target) return false;
      if (still) { stop(); return false; }
      let goal = target;
      const dragging = dragX !== null || dragY !== null;
      const all = options();
      if (dragging) {
        const px = dragX ?? mx.x;
        const py = dragY ?? my.x;
        const near = nearest(px, py, all);
        if (near && all.length) goal = clampGoal(px, py, all, near, target.r);
      } else if (apart) goal = { x: mx.x, y: my.x, w: mw.x, h: mh.x, r: target.r };
      // The tab under the glass bubbles up a little: labels and icons stay crisp DOM and spring with it.
      for (const o of all) {
        const d = Math.abs(mx.x - o.x) / Math.max(o.w, 1);
        const bump = clamp(1 - d * 1.15, 0, 1);
        o.el.style.setProperty('--lens', (bump * bump * (3 - 2 * bump)).toFixed(3));
      }
      const spring = dragging ? SPRINGS.drag : SPRINGS.slide;
      const a = stepSpring(mx, goal.x, spring, dt);
      const b = stepSpring(my, goal.y, spring, dt);
      const c = stepSpring(mw, goal.w, spring, dt);
      const d = stepSpring(mh, goal.h, spring, dt);
      const f = goal.r !== null && stepSpring(mr, goal.r, spring, dt);
      const traveling = !dragging && Math.hypot(mx.x - goal.x, my.x - goal.y) > (vertical ? target.h : target.w) * 0.06;
      const open = pressed || traveling || apart;
      if (!open || leaving) delete root.dataset.glassTraveling;
      else if ('glassMoving' in root.dataset) root.dataset.glassTraveling = '';
      const e = stepSpring(press, open ? 1 : 0, SPRINGS.press, dt);
      const g = stepSpring(bud, leaving ? 0 : 1, SPRINGS.press, dt);
      if (leaving && bud.x < 0.02) { stop(); return false; }
      const moving = a || b || c || d || e || f || g;
      if (!moving && !pressed && !apart) stop();
      return moving;
    },
    lens: () => {
      if (!active || !target) return null;
      const s = clamp(bud.x, 0, 1.15);
      if (s < 0.02) return null;
      const p = clamp(press.x, -0.12, 1.15);
      const pc = clamp(press.x);
      const padX = 14;
      const tall = Math.max(target.h, mh.x);
      const padTop = Math.round(tall * 0.18 + 4);
      const padBottom = Math.round(tall * 0.42 + 10);
      const box = root.getBoundingClientRect();
      const unit = (mh.x / OPTION_UNITS) * OPTICS;
      const swell = 1 + TRAVEL_H * p;
      const hx = (mw.x / 2) * (1 + TRAVEL_W * p) * s;
      const hy = (mh.x / 2) * swell * s;
      const bevel = lerp(OPTION_UNITS * 0.34, 28, pc);
      const pill = target.r === null;
      const radius = pill ? 999 : Math.min(mr.x * swell * s, hx, hy);
      const themeDark = document.body.classList.contains('theme-dark');
      const width = root.offsetWidth + 2 * padX;
      const height = root.offsetHeight + padTop + padBottom;
      return {
        left: -padX - root.clientLeft,
        top: -padTop - root.clientTop,
        width,
        height,
        unit,
        cx: padX + mx.x,
        cy: padTop + my.x,
        hx,
        hy,
        radius,
        bodyX: 0,
        bevel: pill ? bevel : Math.min(bevel, (radius / unit) * 1.2),
        band: pill ? undefined : bevel * 0.35,
        shadow: 0.12 * lerp(0.55, 1, pc),
        shadowSoftness: 18 * lerp(0.6, 1, pc),
        shadowOffset: 8 * lerp(0.5, 1, pc),
        strength: pc,
        color,
        surface,
        edgeClear: 0.2,
        refraction: {
          paint: (back) => {
            const r = root.getBoundingClientRect();
            back.save();
            drawDom(back, document.body, {
              origin: { left: r.left - padX, top: r.top - padTop },
              region: {
                left: r.left - padX,
                top: r.top - padTop,
                right: r.right + padX,
                bottom: r.bottom + padBottom,
              },
              skip,
              onStale: () => {
                view.dirty = true;
                engine.wake();
              },
            });
            back.restore();
          },
          refract: lerp(2, 12, pc) * OPTICS,
          magnify: 0,
          dispersion: 0,
          blurCenter: 2.2,
          blurEdge: 2.6,
          frost: themeDark ? lerp(0.88, 0.76, pc) : lerp(0.9, 0.78, pc),
          blur: lerp(10, 14, pc),
          blurMix: 1,
        },
        cursorLight: true,
        pointerLight: true,
        screenX: box.left + mx.x,
        screenY: box.top + my.x,
      };
    },
    drawn: () => {
      if (!active || 'glassMoving' in root.dataset) return;
      root.dataset.glassMoving = '';
      root.dataset.glassTraveling = '';
    },
    lost: () => {
      clearTimeout(holdTimer);
      clearTimeout(graceTimer);
      pressed = false;
      finger = -1;
      dragX = dragY = null;
      stop();
    },
  };

  const measure = () => {
    const hl = activeHighlight();
    const el = hl?.parentElement;
    if (!hl || !el) return null;
    const a = root.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    if (b.width < 2 || b.height < 2) return null;
    readColors();
    const st = getComputedStyle(el);
    let r = cornerOf(hl, b.width, b.height);
    if (st.overflowX !== 'visible' || st.overflowY !== 'visible') r = Math.max(r, cornerOf(el, b.width, b.height));
    const w = b.width;
    const h = b.height;
    return { x: b.left - a.left + w / 2, y: b.top - a.top + h / 2, w, h, r: r >= Math.min(w, h) / 2 - 0.5 ? null : r };
  };
  const sync = (slide) => {
    const old = target;
    const next = measure();
    const same = !!next && !!old
      && Math.abs(next.x - old.x) < 0.5 && Math.abs(next.y - old.y) < 0.5
      && Math.abs(next.w - old.w) < 0.5 && Math.abs(next.h - old.h) < 0.5 && next.r === old.r;
    if (same) return;
    if (apart) {
      apart = leaving = false;
      clearTimeout(graceTimer);
      fade?.cancel();
      fade = null;
    }
    if (!slide || byKey || !next || !old || !view.visible || reduced.matches) {
      target = next;
      if (active && !pressed) stop();
      return;
    }
    start();
    target = next;
    root.dataset.glassMoving = '';
    root.dataset.glassTraveling = '';
    engine.wake();
  };
  syncRef = sync;
  sync(false);

  let downX = 0;
  let downY = 0;
  let moved = false;
  const localX = (e) => e.clientX - root.getBoundingClientRect().left;
  const localY = (e) => e.clientY - root.getBoundingClientRect().top;
  const appear = () => {
    holdTimer = 0;
    if (!pressed || active || !target || !view.visible) return;
    const all = options();
    if (!all.length) return;
    const x = dragX ?? downX;
    const y = dragY ?? downY;
    const near = nearest(x, y, all);
    if (!near) return;
    place(clampGoal(x, y, all, near, target.r));
    bud.x = bud.v = 0;
    press.x = 1;
    press.v = 0;
    apart = active = true;
    dragX = x;
    dragY = y;
    const hl = activeHighlight();
    fade = hl?.animate([{ opacity: getComputedStyle(hl).opacity }, { opacity: 0 }], { duration: 140, easing: 'ease-out', fill: 'both' }) ?? null;
    engine.wake();
  };
  const leave = () => {
    graceTimer = 0;
    if (!apart || pressed) return;
    leaving = true;
    fade?.reverse();
    engine.wake();
  };
  const onMove = (e) => {
    if (e.pointerId !== finger) return;
    const x = localX(e);
    const y = localY(e);
    if (!moved && Math.abs(vertical ? y - downY : x - downX) < 4) return;
    moved = true;
    if (vertical) dragY = y; else dragX = x;
    if (holdTimer) { clearTimeout(holdTimer); appear(); }
    engine.wake();
  };
  const onUp = (e) => {
    if (e.pointerId !== finger) return;
    finger = -1;
    removeEventListener('pointermove', onMove);
    removeEventListener('pointerup', onUp);
    removeEventListener('pointercancel', onUp);
    clearTimeout(holdTimer);
    holdTimer = 0;
    pressed = false;
    if (moved && (dragX !== null || dragY !== null) && e.type === 'pointerup') {
      const near = nearest(dragX ?? mx.x, dragY ?? my.x);
      if (near && !near.el.classList.contains('active')) near.el.click();
      else apart = false;
    }
    if (apart) {
      if (e.type === 'pointercancel') leave();
      else graceTimer = window.setTimeout(leave, GRACE);
    }
    dragX = dragY = null;
    engine.wake();
  };
  const onDown = (e) => {
    byKey = false;
    if (e.button !== 0 || finger !== -1 || reduced.matches || !target || !view.visible) return;
    const option = e.target instanceof Element ? e.target.closest('.category-tab') : null;
    if (!option) return;
    clearTimeout(holdTimer);
    clearTimeout(graceTimer);
    if (leaving) stop();
    syncOrientation();
    pressed = true;
    finger = e.pointerId;
    moved = false;
    downX = localX(e);
    downY = localY(e);
    const other = !active && !option.classList.contains('active') && !option.matches(':disabled, [aria-disabled="true"], [data-disabled]');
    if (other) holdTimer = window.setTimeout(appear, HOLD);
    else start();
    addEventListener('pointermove', onMove);
    addEventListener('pointerup', onUp);
    addEventListener('pointercancel', onUp);
    engine.wake();
  };
  const onKey = () => { byKey = true; };
  const onDragStart = (e) => { if (finger !== -1) e.preventDefault(); };

  root.addEventListener('pointerdown', onDown);
  root.addEventListener('keydown', onKey, { capture: true });
  root.addEventListener('dragstart', onDragStart);
  syncOrientation();
  const io = new IntersectionObserver(([entry]) => {
    view.visible = entry.isIntersecting;
    if (view.visible) engine.wake();
  });
  io.observe(root);
  const ro = new ResizeObserver(() => {
    syncOrientation();
    if (!active) sync(false);
    else { view.dirty = true; engine.wake(); }
  });
  ro.observe(root);
  const themeObserver = new MutationObserver(() => refreshColorsRef?.());
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  engine.add(view);

  rootEl = root;
  initialized = true;
  return true;
}

export function initGlassTabs(root) {
  return initTabs(root);
}

export function syncGlassTabs(slide = true) {
  syncRef?.(slide);
}
