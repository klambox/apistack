// The theme engine. A classic script (not a module) so it runs before first paint, right after theme-init.js and the stylesheet.
//
// The CSS blocks in app.css stay the one source of the default palettes. This script only writes INLINE overrides on the root element
// for what the user changed in Settings, Appearance, per theme (matcha, ocean, neon) and per mode (dark, light):
//   accent colour (neon only), background colour, saturation and brightness (matcha, ocean), glow (neon).
// With nothing changed it writes nothing at all, so the hand-tuned defaults are exactly what the CSS says.
//
// The colour math is plain functions with no DOM access, attached to globalThis.apistackColor, so tests can import this file in Node.
// This file is also the one sanctioned place for hex colours outside :root in app.css: the preset tables below.
(() => {
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  // ---------- colour math ----------
  /** "#rgb" or "#rrggbb" to [r, g, b] (0 to 255), or null. getComputedStyle returns whatever was authored, so both shapes occur. */
  function parseHex(s) {
    let v = String(s ?? "").trim();
    const short = /^#([0-9a-f]{3})$/i.exec(v);
    if (short) v = "#" + [...short[1]].map((c) => c + c).join("");
    const m = /^#([0-9a-f]{6})$/i.exec(v);
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const toHex = (rgb) => "#" + rgb.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0")).join("");
  const norm = (s) => { const p = parseHex(s); return p ? toHex(p) : null; };
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const gam = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  const relLum = (rgb) => { const [r, g, b] = rgb.map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const mix = (a, b, t) => a.map((v, i) => v * (1 - t) + b[i] * t);

  /** OKLCH is used for saturation and brightness because equal steps look equal across hues, unlike HSL. */
  function toOklch(rgb) {
    const [r, g, b] = rgb.map(lin);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return [L, Math.hypot(a, bb), (Math.atan2(bb, a) * 180) / Math.PI];
  }
  function fromOklchRaw([L, C, H]) {
    const a = C * Math.cos((H * Math.PI) / 180), b = C * Math.sin((H * Math.PI) / 180);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [gam(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), gam(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), gam(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
  }
  /** Back to sRGB; a colour outside the gamut loses chroma until it fits, so the hue stays put. */
  function fromOklch(lch) {
    let [L, C, H] = lch;
    for (let i = 0; i < 16; i++) {
      const rgb = fromOklchRaw([L, C, H]);
      if (rgb.every((v) => v >= -0.5 && v <= 255.5)) return rgb;
      C *= 0.9;
    }
    return fromOklchRaw([L, 0, H]);
  }
  /** Scales chroma by (1 + sat/100) and moves lightness by dL. */
  function tune(hex, sat, dL) {
    const rgb = parseHex(hex); if (!rgb) return hex;
    const [L, C, H] = toOklch(rgb);
    return toHex(fromOklch([clamp(L + dL, 0, 1), C * (1 + sat / 100), H]));
  }
  /** Panel, border and the code/output wells, derived from one background colour so a custom background still looks like a family. */
  function derive(bgHex, mode) {
    const bg = parseHex(bgHex), W = [255, 255, 255], K = [0, 0, 0];
    if (mode === "light") return { bg: bgHex, panel: toHex(mix(bg, W, 0.65)), border: toHex(mix(bg, K, 0.12)), "code-bg": toHex(mix(bg, K, 0.045)), "output-bg": toHex(mix(bg, K, 0.1)), "scroll-thumb": toHex(mix(bg, K, 0.22)) };
    return { bg: bgHex, panel: toHex(mix(bg, W, 0.07)), border: toHex(mix(bg, W, 0.17)), "code-bg": toHex(mix(bg, K, 0.35)), "output-bg": toHex(mix(bg, K, 0.65)), "scroll-thumb": toHex(mix(bg, W, 0.32)) };
  }
  /** A typed background must suit the fixed text colour: dark for dark mode, pale for light mode. */
  function validBg(hex, mode) {
    const rgb = parseHex(hex); if (!rgb) return false;
    const l = relLum(rgb);
    return mode === "light" ? l >= 0.5 : l <= 0.12;
  }

  // ---------- presets ----------
  const PALETTE = {
    accent: [["pink", "Hot pink", "#ff2bd6"], ["red", "Neon red", "#ff2d55"], ["orange", "Orange", "#ff7a1a"], ["yellow", "Yellow", "#ffd60a"], ["lime", "Lime", "#9dff1a"], ["green", "Green", "#00f07f"], ["cyan", "Cyan", "#1ae6ff"], ["blue", "Blue", "#3d7bff"], ["violet", "Violet", "#9b5cff"]],
    bgDark: [["black", "Black", "#050505"], ["charcoal", "Charcoal", "#121214"], ["navy", "Midnight navy", "#060b1c"], ["teal", "Deep teal", "#041517"], ["forest", "Forest", "#06130c"], ["espresso", "Espresso", "#140c06"], ["wine", "Wine", "#170610"], ["violet", "Deep violet", "#0a0716"]],
    bgLight: [["white", "White", "#fafafa"], ["silver", "Silver", "#eceeef"], ["mist", "Mist blue", "#eaf1f6"], ["mint", "Mint", "#e8f3ec"], ["ivory", "Ivory", "#f6f1e3"], ["sand", "Sand", "#f1e9dc"], ["blush", "Blush", "#f8ecee"], ["lavender", "Lavender", "#eeeafa"]],
  };
  // Mono keeps to neutral greys: its own background presets, and a typed colour must have (almost) no chroma.
  PALETTE.mono = {
    bgDark: [["black", "Black", "#050505"], ["coal", "Coal", "#101010"], ["graphite", "Graphite", "#141414"]],
    bgLight: [["white", "White", "#fafafa"], ["silver", "Silver", "#ececec"], ["stone", "Stone", "#dcdcdc"]],
  };
  // Mono is grey by default (the CSS values). Its Saturation slider (0..100) blends every status and syntax colour from that grey toward the tint below:
  // lightness moves toward the tint's, chroma and hue come from it. At 0 nothing is written, so the default is exactly the CSS.
  const MONO_SAT_RANGE = [0, 100];
  const MONO_TINT = {
    dark: { ok: "#4ade80", fail: "#f87171", warning: "#fbbf24", "syn-key": "#7dd3fc", "syn-str": "#f9a8d4", "syn-num": "#fde047", "syn-kw": "#86efac", "env-blue": "#5b8def", "env-teal": "#3fb2a8", "env-green": "#5fae6a", "env-orange": "#e0903d", "env-red": "#e5645a", "env-purple": "#a07be0", "env-pink": "#e078b0", "env-grey": "#8a8f9c" },
    light: { ok: "#15803d", fail: "#b91c1c", warning: "#a16207", "syn-key": "#0369a1", "syn-str": "#be185d", "syn-num": "#a16207", "syn-kw": "#15803d", "env-blue": "#3b6fd4", "env-teal": "#1f8f86", "env-green": "#3a8c46", "env-orange": "#b86b17", "env-red": "#d43f34", "env-purple": "#7a54c4", "env-pink": "#c24f8d", "env-grey": "#6b7280" },
  };
  function colourize(greyHex, tintHex, s) {
    if (!s) return greyHex;
    const g = toOklch(parseHex(greyHex)), t = toOklch(parseHex(tintHex)), k = s / 100;
    return toHex(fromOklch([g[0] * (1 - k) + t[0] * k, t[1] * k, t[2]]));
  }
  const isNeutral = (hex) => { const rgb = parseHex(hex); return !!rgb && toOklch(rgb)[1] < 0.03; };
  const SKINS = ["matcha", "ocean", "honey", "mono", "neon"];
  const resolve = (v, table) => { if (!v) return null; const hit = table.find((r) => r[0] === v); return norm(hit ? hit[2] : v); };

  // ---------- compute ----------
  const SURF = ["bg", "panel", "border", "code-bg", "output-bg", "scroll-thumb"];
  // Status colours (ok, fail, warning) are left alone on purpose: scaled down they would all go grey and stop meaning anything.
  const COLOR = ["accent", "syn-key", "syn-str", "syn-num", "syn-kw"];
  const ENV = ["blue", "teal", "green", "orange", "red", "purple", "pink", "grey"].map((n) => "env-" + n);   // apistack's environment label colours; a tool without them just reads nothing
  const TOKENS = [...SURF, ...COLOR, "ok", "fail", "warning", "on-accent", "text", "muted", ...ENV];
  const SAT_RANGE = [-60, 60], BRI_RANGE = [-50, 50], GLOW_DEFAULT = 5;
  const AA = 4.5;

  /** base: token -> hex at the CSS defaults. look: the user's settings for this theme. Returns only the tokens that differ from base. */
  function compute(base, look, mode, skin) {
    const t = {};
    for (const k of TOKENS) t[k] = norm(base[k]);
    // Neon has the Glow slider instead of Saturation. Mono's Saturation is different (a blend from grey, handled just below).
    const sat = skin === "neon" || skin === "mono" ? 0 : look.sat || 0, bri = skin === "neon" ? 0 : look.bri || 0;
    if (skin === "mono") {
      const ms = clamp(look.sat || 0, MONO_SAT_RANGE[0], MONO_SAT_RANGE[1]);
      if (ms) for (const [k, tint] of Object.entries(MONO_TINT[mode])) if (t[k]) t[k] = colourize(t[k], tint, ms);
    }
    const bgTable = skin === "mono" ? PALETTE.mono : PALETTE;
    const bg = resolve(mode === "light" ? look.bgLight : look.bgDark, mode === "light" ? bgTable.bgLight : bgTable.bgDark);
    if (bg && validBg(bg, mode) && (skin !== "mono" || isNeutral(bg))) Object.assign(t, derive(bg, mode));
    // Matcha and Ocean keep their signature accent (that is what makes them those themes); only Neon lets the accent be picked.
    const acc = skin === "neon" ? resolve(look.accent, PALETTE.accent) : null;
    if (acc) t.accent = acc;
    if (sat || bri) {
      for (const k of SURF) if (t[k]) t[k] = tune(t[k], sat, (bri / 100) * 0.16);
      for (const k of COLOR) if (t[k]) t[k] = tune(t[k], sat, (bri / 100) * 0.2);
    }
    const text = parseHex(t.text), muted = parseHex(t.muted);
    const surfChanged = SURF.some((k) => t[k] !== norm(base[k]));
    if (surfChanged && text) {
      // Brightness and background picks must never walk the surfaces toward the text colours. Muted text carries every hint and label,
      // so it is guarded too; the status colours are chip text and keep a lower floor (3) against the panel.
      const status = ["ok", "fail", "warning"].map((k) => parseHex(t[k])).filter(Boolean);
      for (let i = 0; i < 60; i++) {
        const ok = [t.bg, t.panel].every((h) => { const bgc = parseHex(h); return contrast(text, bgc) >= AA && (!muted || contrast(muted, bgc) >= AA); })
          && status.every((c) => contrast(c, parseHex(t.panel)) >= 3);
        if (ok) break;
        for (const k of SURF) t[k] = tune(t[k], 0, mode === "light" ? 0.01 : -0.01);
      }
    }
    if (t.accent !== norm(base.accent)) {
      // Dark: the accent stays visible against the background. Light: it stays dark enough to carry white text.
      for (let i = 0; i < 40; i++) {
        const a = parseHex(t.accent);
        if (mode === "light" ? contrast(a, [255, 255, 255]) >= AA : contrast(a, parseHex(t.bg)) >= 3) break;
        t.accent = tune(t.accent, 0, mode === "light" ? -0.02 : 0.02);
      }
      const a = parseHex(t.accent);
      t["on-accent"] = contrast([255, 255, 255], a) >= contrast([20, 16, 31], a) ? "#ffffff" : "#14101f";
    }
    const out = {};
    for (const k of TOKENS) if (k !== "text" && t[k] && t[k] !== norm(base[k])) out["--" + k] = t[k];
    if (skin === "neon" && typeof look.glow === "number" && look.glow !== GLOW_DEFAULT) {
      const g = clamp(look.glow, 0, 100);
      // At 5 (the default) these equal the CSS fallbacks (1px at 5%, focus 6%, tab .8px, logo .25px, wordmark 2px); 0 removes the glow entirely.
      out["--glow-r"] = (g / 5).toFixed(1) + "px"; out["--glow-a"] = g + "%"; out["--glow-fa"] = Math.min(100, Math.round((g * 35) / 30)) + "%";
      out["--glow-t"] = (g / 6).toFixed(1) + "px"; out["--glow-ta"] = (g > 0 ? 100 : 0) + "%"; out["--glow-l"] = (g / 20).toFixed(2) + "px";
      out["--glow-w"] = (g <= 5 ? g * 0.4 : 2 + ((g - 5) * 6) / 95).toFixed(2) + "px";   // the wordmark: 2px at the default, 8px at most
    }
    return out;
  }

  /** The tab icon: the logo's three pills, the top one in the accent colour and the other two muted, so it matches the header mark in every skin and mode. */
  function faviconSvg(accent, muted) {
    const pill = (d, c) => `<path d="${d}" stroke="${c}"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">`
      + pill("M8 7h18a2 2 0 0 1 0 4H8a2 2 0 0 1 0-4z", accent) + pill("M6 14h14a2 2 0 0 1 0 4H6a2 2 0 0 1 0-4z", muted) + pill("M10 21h16a2 2 0 0 1 0 4H10a2 2 0 0 1 0-4z", muted) + "</svg>";
  }

  globalThis.apistackColor = { faviconSvg, MONO_TINT, MONO_SAT_RANGE, colourize, isNeutral, SKINS, parseHex, toHex, contrast, relLum, tune, derive, validBg, compute, mix, toOklch, fromOklch, PALETTE, SAT_RANGE, BRI_RANGE, GLOW_DEFAULT };

  if (typeof document === "undefined") return;   // Node (tests): the pure functions above are all that is needed.

  // ---------- settings store ----------
  const KEY = "apistack.look";
  const read = (k) => { try { const v = localStorage.getItem(k); return v === null ? null : JSON.parse(v); } catch { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } };
  let LOOK = read(KEY) ?? {};
  // One-time move from the two preview keys (Neon only) into the per-theme store.
  const oldAccent = read("apistack.accent"), oldBg = read("apistack.bg");
  if (oldAccent !== null || oldBg !== null) {
    const n = (LOOK.neon ??= {});
    if (oldAccent && oldAccent !== "red") n.accent = oldAccent;
    if (oldBg && oldBg !== "violet") n.bgDark = oldBg;
    write(KEY, LOOK);
    try { localStorage.removeItem("apistack.accent"); localStorage.removeItem("apistack.bg"); } catch { /* ignore */ }
  }

  // ---------- apply ----------
  const root = document.documentElement;
  let owned = [];   // inline properties this script set last time
  function clear() { for (const p of owned) root.style.removeProperty(p); owned = []; }
  const mode = () => (root.dataset.theme === "light" ? "light" : "dark");
  const skin = () => root.dataset.skin || "matcha";
  /** The default tokens of the current theme and mode, read from the stylesheet with our overrides removed. */
  function readBase() {
    const cs = getComputedStyle(root);
    return Object.fromEntries(TOKENS.map((k) => [k, cs.getPropertyValue("--" + k)]));
  }
  /** A browser tab cannot see our CSS variables, so the icon is rewritten with the current colours after every theme change. */
  let iconKey = "";
  function syncFavicon() {
    const link = document.querySelector('link[rel="icon"]');
    if (!link) return;
    const cs = getComputedStyle(root);
    const accent = norm(cs.getPropertyValue("--accent")), muted = norm(cs.getPropertyValue("--muted"));
    if (!accent || !muted || accent + muted === iconKey) return;
    iconKey = accent + muted;
    link.type = "image/svg+xml";
    link.href = "data:image/svg+xml," + encodeURIComponent(faviconSvg(accent, muted));
  }
  function apply() { applyLook(); syncFavicon(); }
  function applyLook() {
    clear();
    const look = LOOK[skin()];
    // Mono at Saturation 0 has no colour at all, so indicators fall back to textures (see the mono-textures block in the CSS).
    root.toggleAttribute("data-flat", skin() === "mono" && !(look && look.sat > 0));
    if (!look || !Object.keys(look).length) return;
    const out = compute(readBase(), look, mode(), skin());
    for (const [p, v] of Object.entries(out)) { root.style.setProperty(p, v); owned.push(p); }
  }
  // Every caller that flips data-theme or data-skin (the header button, Settings, first paint) is covered by watching the attributes.
  // The observer ignores `style`, so our own writes cannot loop.
  new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ["data-theme", "data-skin"] });

  globalThis.apistackTheme = {
    PALETTE, SKINS, SAT_RANGE, MONO_SAT_RANGE, BRI_RANGE, GLOW_DEFAULT,
    look: (s = skin()) => ({ ...(LOOK[s] ?? {}) }),
    /** Merges a patch into this theme's settings (undefined removes a key). persist=false is for slider drags: apply now, save on release. */
    set(patch, persist = true, s = skin()) {
      const cur = { ...(LOOK[s] ?? {}) };
      for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete cur[k]; else cur[k] = v; }
      if (Object.keys(cur).length) LOOK[s] = cur; else delete LOOK[s];
      if (persist) write(KEY, LOOK);
      apply();
    },
    save() { write(KEY, LOOK); },
    reset(s = skin()) { delete LOOK[s]; write(KEY, LOOK); apply(); },
    validBg, isNeutral,
  };
  apply();
})();
