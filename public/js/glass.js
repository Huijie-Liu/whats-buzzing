// The optional Liquid Glass UI module shares one WebGL2 context. Only the
// drawing layers belong to it. Buzz keeps its own buttons, inputs and focus.
const solid = matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)");
const desktop = matchMedia("(hover: hover) and (pointer: fine)");
const roots = new Map();
let kit;

// GlassInput and GlassDialog (including the GlassCard defaults it inherits).
// The news beneath a long brief needs more frost than the short demo dialog.
const field = {
  swell: false, tint: 0.74, blur: 3.5,
  optics: {
    outlineColor: "#000000", outlineAlpha: 0.13, outlineWidth: 0.85,
    inner: 0.25, reflection: 0.25, caustic: 0.25, rim: 0.75, mirror: 0,
    saturation: 2, shadow: 1.74, shadowSoftness: 4.17, shadowOffset: 1.82, shadowFlush: true,
  },
};
const dialog = {
  swell: false, tint: 0.6, blur: 10.25,
  optics: {
    bendMode: "radial", bendDepth: 0.7, bendCurve: 12, saturation: 1.5,
    frostMix: 0.98, frostEdge: 1.15, dispersion: 0, light: 0, mirror: 0, cursorLight: false, shadow: 0,
    borderColor: "#000000", borderAlpha: 0.08, borderWidth: 0.3, outlineWidth: 0.1,
    dark: { tintColor: "#000000", borderColor: "#ffffff", borderAlpha: 0.79,
      outlineColor: "#000000", outlineAlpha: 0.17 },
  },
};
const brief = {
  ...dialog, tint: 0.95, blur: 18,
  optics: {
    ...dialog.optics, frostMix: 1, frostEdge: 1, borderAlpha: 0, borderWidth: 0.95,
    dark: { ...dialog.optics.dark, tint: 0.86, tintColor: "#282828", borderAlpha: 0.45 },
  },
};
const action = {
  blur: 4, tint: 0.72,
  optics: {
    mirror: 0, rim: 1.15, caustic: 1.1, reflection: 1.05,
    borderColor: "#ffffff", borderAlpha: 0.82, borderWidth: 1.1,
    outlineColor: "#000000", outlineAlpha: 0.14, outlineWidth: 1,
    dark: { borderAlpha: 0.38, outlineAlpha: 0.38 },
  },
};

// Keep the track stationary while the independent lens slides over the labels.
const track = {
  ...action, swell: false, pull: false, blur: 12, tint: 0.76,
  optics: { ...action.optics, cursorLight: true, saturation: 1.6, frostMix: 0.96 },
};

export function syncGlass(host) {
  const root = roots.get(host);
  if (!root) return;
  const { h, render, GlassLayer, GlassLens } = kit;
  let props;
  switch (host.dataset.glass) {
    case "track": props = track; break;
    case "lens": {
      // Reread the highlight colour after switching themes, even at rest.
      const value = document.documentElement.style.colorScheme + host.querySelector(".active")?.dataset.group;
      render(h(GlassLens, { value, orientation: "horizontal" }), root);
      return;
    }
    case "dialog": props = host.classList.contains("summary-card") ? brief : dialog; break;
    case "field":
      props = { ...field, droplet: host.classList.contains("has-value") ? "apart" : "merged" };
      break;
    default:
      props = host.classList.contains("glass-action")
        ? { ...action, pulse: host.dataset.pulse }
        : { optics: { mirror: 0 } };
  }
  render(h(GlassLayer, props), root);
}

export function mountGlass(container) {
  if (!kit || solid.matches) return;
  for (const host of container.querySelectorAll("[data-glass]")) {
    if (host.dataset.glass === "track" && !desktop.matches) continue;
    if (roots.has(host)) continue;
    // A persistent fragment owns just this slot, even when news or a
    // streaming brief replaces its siblings.
    const slot = document.createElement("canvas");
    host.prepend(slot);
    host.dataset.glassHost = "";
    roots.set(host, kit.createRootFragment(host, slot));
    syncGlass(host);
  }
}

function removeLayer(host) {
  const root = roots.get(host);
  if (!root) return;
  kit.render(null, root);
  delete host.dataset.glassHost;
  roots.delete(host);
}

export function unmountGlass(container) {
  for (const host of roots.keys()) {
    if (container.contains(host)) removeLayer(host);
  }
}

async function applyPreference() {
  if (solid.matches || !window.ResizeObserver || !window.IntersectionObserver) {
    unmountGlass(document);
    return;
  }
  try {
    const module = await import("./vendor/liquid-glass.js");
    if (solid.matches || !module.getGlassEngine()) return;
    if (!kit) {
      // Keep the spring response without a white flash over the icons.
      for (const glow of [module.GLOW, module.GLOW_SMALL]) {
        Object.assign(glow, { amount: 0, stack: 0, select: 0, halo: 0 });
      }
      module.LIGHT.on = false;
      const style = document.createElement("style");
      style.textContent = module.GLASS_CSS;
      document.head.append(style);
      kit = module;
    }
    mountGlass(document);
  } catch (error) {
    unmountGlass(document);
    console.warn("Liquid Glass unavailable, using CSS", error);
  }
}

export function initGlass(feed) {
  desktop.addEventListener("change", () => {
    // Removing the track must not tear down the nested touch lens.
    if (desktop.matches) mountGlass(document);
    else removeLayer(document.querySelector('[data-glass="track"]'));
  });
  solid.addEventListener("change", applyPreference);
  void applyPreference();

  // The engine already follows scroll and resize. Streaming stories, image
  // reveals and translations can also replace the backdrop at rest. Take
  // one fresh sample after a batch, without a permanent animation loop.
  let timer;
  const refresh = () => {
    if (!roots.size) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      for (const host of roots.keys()) {
        if (host.hasAttribute("data-glass-ready")) host.dispatchEvent(new Event("glass-measure"));
      }
    }, 240);
  };
  new MutationObserver(refresh).observe(feed, {
    subtree: true, childList: true, attributes: true, attributeFilter: ["class"],
  });
}
