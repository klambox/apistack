import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanUiPrefs, uiPrefsFile } from "../src/core/ui-prefs.js";
import { startServer, type Running } from "../src/server/index.js";
import { SAMPLE } from "./helpers.js";

let dir: string, srv: Running;
beforeAll(async () => { dir = mkdtempSync(join(tmpdir(), "apistack-ui-")); process.env.APISTACK_CONFIG_DIR = dir; srv = await startServer({ workspace: SAMPLE }); });
afterAll(async () => { await srv.close(); delete process.env.APISTACK_CONFIG_DIR; rmSync(dir, { recursive: true, force: true }); });
const put = (body: unknown) => fetch(srv.url + "/api/ui/ui-prefs", { method: "PUT", headers: { "x-apistack-token": srv.uiToken, "content-type": "application/json" }, body: JSON.stringify(body) });

describe("font size pref", () => {
  it("keeps 90 to 150 as a whole percentage, treats 120 as the default, and drops nonsense", () => {
    expect(cleanUiPrefs({ fontSize: 130 }).fontSize).toBe(130);
    expect(cleanUiPrefs({ fontSize: 120 }).fontSize).toBeUndefined();   // the default is stored as nothing
    expect(cleanUiPrefs({ fontSize: 90 }).fontSize).toBe(90);
    expect(cleanUiPrefs({ fontSize: 80 }).fontSize).toBe(90);           // outside the range is brought into it
    expect(cleanUiPrefs({ fontSize: 160 }).fontSize).toBe(150);
    expect(cleanUiPrefs({ fontSize: "big" }).fontSize).toBeUndefined();
    expect(cleanUiPrefs({ fontSize: 112.4 }).fontSize).toBe(112);
  });
});

describe("side width pref", () => {
  it("keeps 220 to 600 pixels, treats 300 as the default, and drops nonsense", () => {
    expect(cleanUiPrefs({ sideWidth: 420 }).sideWidth).toBe(420);
    expect(cleanUiPrefs({ sideWidth: 300 }).sideWidth).toBeUndefined();
    expect(cleanUiPrefs({ sideWidth: 10 }).sideWidth).toBe(220);
    expect(cleanUiPrefs({ sideWidth: 5000 }).sideWidth).toBe(600);
    expect(cleanUiPrefs({ sideWidth: "wide" }).sideWidth).toBeUndefined();
  });
});

describe("appearance file", () => {
  it("is defaults when nothing is saved, and the boot script says so", async () => {
    expect(existsSync(uiPrefsFile())).toBe(false);
    expect(await (await fetch(srv.url + "/ui-prefs.js")).text()).toBe('globalThis.__apistackPrefs={"version":1};');
  });
  it("saves a valid choice to the per-user file and serves it back", async () => {
    const r = await put({ theme: "light", skin: "neon", look: { neon: { accent: "#ff2bd6", glow: 5 }, honey: { bri: -5 } }, editorLabels: true });
    expect(r.status).toBe(200);
    expect(JSON.parse(readFileSync(uiPrefsFile(), "utf8"))).toMatchObject({ version: 1, skin: "neon", look: { neon: { accent: "#ff2bd6", glow: 5 } } });
    expect(await (await fetch(srv.url + "/ui-prefs.js")).text()).toContain('"skin":"neon"');
  });
  it("saves the font size through the server and a reset removes it", async () => {
    await put({ fontSize: 115 });
    expect(JSON.parse(readFileSync(uiPrefsFile(), "utf8")).fontSize).toBe(115);
    expect(await (await fetch(srv.url + "/ui-prefs.js")).text()).toContain('"fontSize":115');
    await put({ sideWidth: 400 });
    expect(JSON.parse(readFileSync(uiPrefsFile(), "utf8")).sideWidth).toBe(400);
    await put({ fontSize: null, sideWidth: null });
    expect(JSON.parse(readFileSync(uiPrefsFile(), "utf8")).fontSize).toBeUndefined();
  });
  it("merges fields from different pages instead of overwriting them", async () => {
    await put({ theme: "dark", skin: "honey" });
    await put({ editorLabels: true });
    await put({ skin: null });
    expect(JSON.parse(readFileSync(uiPrefsFile(), "utf8"))).toMatchObject({ theme: "dark", editorLabels: true });
    expect(JSON.parse(readFileSync(uiPrefsFile(), "utf8")).skin).toBeUndefined();
  });
  it("needs the UI token", async () => {
    expect((await fetch(srv.url + "/api/ui/ui-prefs", { method: "PUT", body: "{}" })).status).toBe(401);
  });
  it("drops unknown keys and bad values, and never stores anything else", () => {
    const c = cleanUiPrefs({ theme: "blue", skin: "nope", token: "SECRET", look: { neon: { accent: "red;}</style>", glow: 900, sat: 3, evil: 1 }, bogus: { sat: 1 } }, editorLabels: "yes" });
    expect(c).toEqual({ version: 1, look: { neon: { sat: 3 } } });
    expect(cleanUiPrefs(null)).toEqual({ version: 1 });
  });
  it("survives a corrupt file", async () => {
    writeFileSync(uiPrefsFile(), "{not json");
    expect(await (await fetch(srv.url + "/ui-prefs.js")).text()).toBe('globalThis.__apistackPrefs={"version":1};');
  });
});
