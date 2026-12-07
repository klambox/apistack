import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

// The theme engine is a browser script; in Node it only defines its pure colour functions on globalThis.
type Color = {
  parseHex(s: string): number[] | null; toHex(rgb: number[]): string; contrast(a: number[], b: number[]): number; tune(hex: string, sat: number, dL: number): string;
  compute(base: Record<string, string>, look: Record<string, unknown>, mode: string, skin: string): Record<string, string>; validBg(hex: string, mode: string): boolean;
  faviconSvg(accent: string, muted: string): string;
  toOklch(rgb: number[]): number[]; fromOklch(lch: number[]): number[]; isNeutral(hex: string): boolean; SKINS: string[]; MONO_TINT: Record<string, Record<string, string>>;
};
let C: Color;
beforeAll(async () => {
  await import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), "web/js/theme.js")).href);
  C = (globalThis as unknown as { apistackColor: Color }).apistackColor;
});

const DARK = { bg: "#1a1d17", panel: "#232820", border: "#384033", "code-bg": "#141711", "output-bg": "#0f110d", "scroll-thumb": "#55604c", text: "#e6e9df", muted: "#98a08c", accent: "#8fb35a", "on-accent": "#141a0c", ok: "#4fbfa6", fail: "#e5645a", warning: "#d99a3d", "syn-key": "#b5d17f", "syn-str": "#d9b3a0", "syn-num": "#e0b872", "syn-kw": "#7fc8c0" };
const LIGHT = { bg: "#f4f5ec", panel: "#fdfdf8", border: "#dcdfcc", "code-bg": "#eceee0", "output-bg": "#e1e4d2", "scroll-thumb": "#b5bba2", text: "#20241a", muted: "#6b705c", accent: "#5a8530", "on-accent": "#fff", ok: "#1f8f78", fail: "#d43f34", warning: "#b3791f", "syn-key": "#4a6e24", "syn-str": "#9a5a3e", "syn-num": "#9a6a12", "syn-kw": "#17766d" };

describe("colour math", () => {
  it("reads 3-digit and 6-digit hex", () => {
    expect(C.parseHex("#fff")).toEqual([255, 255, 255]);
    expect(C.parseHex(" #1E1f24 ")).toEqual([30, 31, 36]);
    expect(C.parseHex("red")).toBeNull();
  });
  it("round-trips through OKLCH to the same hex", () => {
    for (const h of ["#1e1f24", "#8fb35a", "#ff2d55", "#ffffff", "#000000"]) expect(C.toHex(C.fromOklch(C.toOklch(C.parseHex(h)!)))).toBe(h);
  });
  it("writes nothing when nothing is customised", () => {
    expect(C.compute(DARK, {}, "dark", "matcha")).toEqual({});
    expect(C.compute(LIGHT, { sat: 0, bri: 0 }, "light", "matcha")).toEqual({});
    expect(C.compute(DARK, { glow: 5 }, "dark", "neon")).toEqual({});
  });
  it("leaves success, error and warning alone, however saturation is set", () => {
    for (const sat of [-60, 60]) {
      const out = C.compute(DARK, { sat, bri: 0 }, "dark", "ocean");
      expect(out["--ok"]).toBeUndefined(); expect(out["--fail"]).toBeUndefined(); expect(out["--warning"]).toBeUndefined();
      expect(out["--accent"]).toBeDefined();
    }
  });
  it("keeps text readable at the slider extremes in both modes", () => {
    for (const [base, mode] of [[DARK, "dark"], [LIGHT, "light"]] as const) {
      for (const bri of [-50, 50]) for (const sat of [-60, 60]) {
        const out = C.compute(base, { sat, bri }, mode, "matcha");
        const t = C.parseHex(base.text)!;
        expect(C.contrast(t, C.parseHex(out["--bg"] ?? base.bg)!)).toBeGreaterThanOrEqual(4.5);
        expect(C.contrast(t, C.parseHex(out["--panel"] ?? base.panel)!)).toBeGreaterThanOrEqual(4.5);
        // muted text (hints, labels) and the status colours used as chip text are guarded too
        const panel = C.parseHex(out["--panel"] ?? base.panel)!, bgc = C.parseHex(out["--bg"] ?? base.bg)!, m = C.parseHex(base.muted)!;
        expect(C.contrast(m, panel)).toBeGreaterThanOrEqual(4.5); expect(C.contrast(m, bgc)).toBeGreaterThanOrEqual(4.5);
        for (const k of ["ok", "fail", "warning"] as const) expect(C.contrast(C.parseHex(base[k])!, panel)).toBeGreaterThanOrEqual(3);
      }
    }
  });
  it("derives a surface family from a background pick and refuses unsuitable ones", () => {
    const out = C.compute(DARK, { bgDark: "#060b1c" }, "dark", "matcha");
    expect(out["--bg"]).toBe("#060b1c"); expect(out["--panel"]).toBeDefined(); expect(out["--code-bg"]).toBeDefined();
    expect(C.validBg("#ffffff", "dark")).toBe(false); expect(C.validBg("#060b1c", "dark")).toBe(true);
    expect(C.validBg("#101010", "light")).toBe(false); expect(C.validBg("#f6f1e3", "light")).toBe(true);
    // a dark pick is ignored in light mode's own slot
    expect(C.compute(LIGHT, { bgDark: "#060b1c" }, "light", "matcha")).toEqual({});
  });
  it("makes a custom accent readable: dark enough for white text in light mode, with matching text on it", () => {
    const light = C.compute(LIGHT, { accent: "yellow" }, "light", "neon");
    expect(C.contrast([255, 255, 255], C.parseHex(light["--accent"])!)).toBeGreaterThanOrEqual(4.5);
    const dark = C.compute(DARK, { accent: "#ffd60a" }, "dark", "neon");
    expect(dark["--on-accent"]).toBe("#14101f");
  });
  it("keeps the accent of Matcha and Ocean anchored, whatever is stored", () => {
    expect(C.compute(DARK, { accent: "#ff0000" }, "dark", "matcha")).toEqual({});
    expect(C.compute(DARK, { accent: "cyan" }, "dark", "ocean")).toEqual({});
  });
  it("sets the glow variables only on Neon, and 0 removes the glow", () => {
    expect(C.compute(DARK, { glow: 80 }, "dark", "matcha")).toEqual({});
    const off = C.compute(DARK, { glow: 0 }, "dark", "neon");
    expect(off["--glow-r"]).toBe("0.0px"); expect(off["--glow-a"]).toBe("0%"); expect(off["--glow-ta"]).toBe("0%");
    expect(C.compute(DARK, { glow: 80 }, "dark", "neon")["--glow-r"]).toBe("16.0px");
  });
});

// The real palettes: read every theme block from the stylesheet so a new or edited theme is checked automatically.
const css = readFileSync(join(process.cwd(), "web/css/app.css"), "utf8");
function block(skin: string, mode: "dark" | "light"): Record<string, string> {
  const sel = mode === "light" ? `:root[data-skin="${skin}"][data-theme="light"]` : `:root[data-skin="${skin}"]`;
  const start = css.indexOf(sel + " {"); if (start < 0) throw new Error("no block for " + sel);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  // --on-accent defaults to white in :root when a theme does not set it.
  return { "on-accent": "#fff", ...Object.fromEntries([...body.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{3,6})/g)].map((m) => [m[1], m[2]])) };
}
describe("every theme, both modes", () => {
  it("lists the five themes", () => { expect([...C.SKINS].sort()).toEqual(["honey", "matcha", "mono", "neon", "ocean"]); });
  for (const skin of ["honey", "matcha", "mono", "neon", "ocean"]) for (const mode of ["dark", "light"] as const) {
    it(`${skin} ${mode}: complete, readable, and still readable at the slider extremes`, () => {
      const base = block(skin, mode);
      for (const k of ["bg", "panel", "border", "code-bg", "output-bg", "scroll-thumb", "text", "muted", "accent", "on-accent", "ok", "fail", "warning", "syn-key", "syn-str", "syn-num", "syn-kw"]) expect(C.parseHex(base[k]), `${skin} ${mode} --${k}`).not.toBeNull();
      const ratio = (a: string, b: string) => C.contrast(C.parseHex(a)!, C.parseHex(b)!);
      expect(ratio(base.text, base.bg)).toBeGreaterThanOrEqual(7);
      expect(ratio(base.muted, base.panel)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(base["on-accent"], base.accent)).toBeGreaterThanOrEqual(4.5);
      for (const k of ["ok", "fail", "warning"]) expect(ratio(base[k], base.panel), `${skin} ${mode} ${k}`).toBeGreaterThanOrEqual(3);
      // status colours stay apart from the accent and from each other (they carry meaning)
      const hue = (h: string) => C.toOklch(C.parseHex(h)!)[2];
      const apart = (a: string, b: string) => { const d = Math.abs(hue(a) - hue(b)) % 360; return Math.min(d, 360 - d); };
      if (skin !== "mono") { expect(apart(base.accent, base.ok)).toBeGreaterThan(25); expect(apart(base.ok, base.fail)).toBeGreaterThan(25); }
      for (const bri of [-50, 50]) for (const sat of skin === "mono" ? [0, 50, 100] : [-60, 60]) {
        const out = C.compute(base, { sat, bri }, mode, skin);
        const panel = C.parseHex(out["--panel"] ?? base.panel)!, bgc = C.parseHex(out["--bg"] ?? base.bg)!;
        for (const k of ["text", "muted"]) for (const s of [panel, bgc]) expect(C.contrast(C.parseHex(base[k])!, s)).toBeGreaterThanOrEqual(4.5);
        for (const k of ["ok", "fail", "warning"]) expect(C.contrast(C.parseHex(base[k])!, panel)).toBeGreaterThanOrEqual(3);
      }
      expect(C.compute(base, {}, mode, skin)).toEqual({});
    });
  }
  it("Mono is pure grey by default, in every colour it has", () => {
    for (const mode of ["dark", "light"] as const) {
      const base = block("mono", mode);
      for (const k of ["bg", "panel", "border", "code-bg", "output-bg", "scroll-thumb", "text", "muted", "accent", "ok", "fail", "warning", "syn-key", "syn-str", "syn-num", "syn-kw", "env-blue", "env-teal", "env-green", "env-orange", "env-red", "env-purple", "env-pink", "env-grey"]) expect(C.isNeutral(base[k]), `mono ${mode} --${k}`).toBe(true);
    }
  });
  it("Mono Saturation blends every status and syntax colour from grey toward its tint, and 0 writes nothing", () => {
    for (const mode of ["dark", "light"] as const) {
      const base = block("mono", mode);
      expect(C.compute(base, { sat: 0 }, mode, "mono")).toEqual({});
      const half = C.compute(base, { sat: 50 }, mode, "mono"), full = C.compute(base, { sat: 100 }, mode, "mono");
      for (const k of Object.keys(C.MONO_TINT[mode])) {
        const chroma = (o: Record<string, string>) => C.toOklch(C.parseHex(o["--" + k])!)[1];
        expect(chroma(half)).toBeGreaterThan(0.005); expect(chroma(full)).toBeGreaterThan(chroma(half));
      }
      // surfaces and the accent are never coloured by it
      for (const k of ["--bg", "--panel", "--accent", "--on-accent"]) expect(full[k]).toBeUndefined();
      // beyond the range is clamped, below it is the default
      expect(C.compute(base, { sat: 500 }, mode, "mono")).toEqual(full);
      expect(C.compute(base, { sat: -40 }, mode, "mono")).toEqual({});
    }
  });
  it("Mono accepts only neutral background greys", () => {
    expect(C.isNeutral("#141414")).toBe(true); expect(C.isNeutral("#060b1c")).toBe(false);
    const base = block("mono", "dark");
    expect(C.compute(base, { bgDark: "#060b1c" }, "dark", "mono")).toEqual({});
    expect(C.compute(base, { bgDark: "#141414" }, "dark", "mono")["--bg"]).toBe("#141414");
  });
});

describe("Mono indicators", () => {
  const flat = css.slice(css.indexOf("/* mono-textures:start */"), css.indexOf("/* mono-textures:end */"));
  it("textures every status dot the same way, and nothing else (no chips, badges, env dots or borders)", () => {
    expect(flat).toContain(":root[data-flat] .dot.warn"); expect(flat).toContain(":root[data-flat] .dot.fail");
    for (const sel of [".chip", ".st-", ".badge", ".m.", ".env-dot"]) expect(flat, sel).not.toContain(`data-flat] ${sel}`);
    // fine textures: a thin ring and a hairline slash
    expect(flat).toMatch(/calc\(50% - \.7px\)/);
  });
  it("every indicator in the page source carries a tooltip", () => {
    const src = (f: string) => readFileSync(join(process.cwd(), "web/js", f), "utf8");
    expect(src("dom.js")).toContain('"data-tip"');
    for (const f of ["sidebar.js", "auth.js", "settings.js"]) expect(src(f), f).not.toMatch(/class: "dot " \+/);   // dots go through dot(), which adds the tip
  });
});

describe("favicon", () => {
  it("draws the accent on the top pill and the muted colour on the other two", () => {
    const svg = C.faviconSvg("#8fb35a", "#98a08c");
    expect(svg.match(/stroke="#8fb35a"/g)).toHaveLength(1);
    expect(svg.match(/stroke="#98a08c"/g)).toHaveLength(2);
    expect(svg.startsWith("<svg")).toBe(true);
  });
});
