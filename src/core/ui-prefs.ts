import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./config.js";
import { writeAtomic } from "./atomic.js";

/**
 * Appearance choices (theme, named skin, per-skin colour tweaks, editor labels, text size, left panel width) kept in ONE per-user file, so they survive code updates,
 * are shared by every workspace (each workspace is its own browser origin, so localStorage could never do that) and can be read by a
 * person or an agent. Never put a token, a path or anything private here. View state (selected endpoint, folds) and held runs stay in
 * the browser. `APISTACK_CONFIG_DIR` moves the folder, which is how tests avoid the real one.
 */
export interface UiPrefs {
  version: 1;
  theme?: "dark" | "light";
  skin?: "matcha" | "ocean" | "honey" | "mono" | "neon";
  /** Per skin: accent (neon only), bgDark, bgLight (a preset name or a hex), sat, bri, glow. */
  look?: Record<string, Record<string, string | number>>;
  editorLabels?: boolean;
  /** Text size in percent, 90 to 150. Absent means the default, 120 (the middle of the range). */
  fontSize?: number;
  /** Width of the left panel in pixels, 220 to 600. Absent means the default, 300. */
  sideWidth?: number;
}

const SKINS = ["matcha", "ocean", "honey", "mono", "neon"];
export const uiPrefsFile = () => join(configDir(), "ui.json");

const colour = (v: unknown) => typeof v === "string" && (/^#[0-9a-fA-F]{6}$/.test(v) || /^#[0-9a-fA-F]{3}$/.test(v) || /^[a-z]{2,16}$/.test(v));
const num = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;

/** Keeps only known keys with sane values; anything else is dropped, never trusted. */
export function cleanUiPrefs(raw: unknown): UiPrefs {
  const out: UiPrefs = { version: 1 };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  if (r.theme === "dark" || r.theme === "light") out.theme = r.theme;
  if (typeof r.skin === "string" && SKINS.includes(r.skin)) out.skin = r.skin as UiPrefs["skin"];
  if (typeof r.editorLabels === "boolean") out.editorLabels = r.editorLabels;
  // Values outside the range (an older 80 to 140 scale) are brought into it rather than lost; the default itself is stored as nothing.
  if (num(r.fontSize, 50, 300)) { const v = Math.min(150, Math.max(90, Math.round(r.fontSize as number))); if (v !== 120) out.fontSize = v; }
  if (num(r.sideWidth, 0, 100_000)) { const v = Math.min(600, Math.max(220, Math.round(r.sideWidth as number))); if (v !== 300) out.sideWidth = v; }
  if (r.look && typeof r.look === "object") {
    const look: NonNullable<UiPrefs["look"]> = {};
    for (const s of SKINS) {
      const l = (r.look as Record<string, unknown>)[s];
      if (!l || typeof l !== "object") continue;
      const o = l as Record<string, unknown>, c: Record<string, string | number> = {};
      for (const k of ["accent", "bgDark", "bgLight"]) if (colour(o[k])) c[k] = o[k] as string;
      for (const k of ["sat", "bri"]) if (num(o[k], -100, 100)) c[k] = o[k] as number;
      if (num(o.glow, 0, 100)) c.glow = o.glow as number;
      if (Object.keys(c).length) look[s] = c;
    }
    if (Object.keys(look).length) out.look = look;
  }
  return out;
}

export function loadUiPrefs(): UiPrefs {
  try { return cleanUiPrefs(JSON.parse(readFileSync(uiPrefsFile(), "utf8"))); } catch { return { version: 1 }; }   // missing or corrupt: defaults
}

/** `patch` holds only the fields one page changed; null deletes a field. Merging here (not in the page) means two workspaces, each with a stale copy
 * of the others' settings, cannot overwrite one another's changes. */
export function saveUiPrefs(patch: unknown): UiPrefs {
  const cur = { ...loadUiPrefs() } as unknown as Record<string, unknown>, p = patch && typeof patch === "object" ? (patch as Record<string, unknown>) : {};
  for (const f of ["theme", "skin", "look", "editorLabels", "fontSize", "sideWidth"]) if (f in p) { if (p[f] === null) delete cur[f]; else cur[f] = p[f]; }
  const clean = cleanUiPrefs(cur);
  try {
    mkdirSync(configDir(), { recursive: true });
    writeAtomic(uiPrefsFile(), JSON.stringify(clean, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  } catch { /* read-only home: the browser copy still works for this session */ }
  return clean;
}
