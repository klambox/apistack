import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MemorySecretStore } from "../src/core/secrets.js";
import { startServer, stablePortFor, STABLE_PORT_BASE, STABLE_PORT_SPAN } from "../src/server/index.js";
import { SAMPLE } from "./helpers.js";

const copy = () => { const d = mkdtempSync(join(tmpdir(), "apistack-port-")); cpSync(SAMPLE, d, { recursive: true }); return d; };
const portOf = (url: string) => Number(new URL(url).port);

describe("stable port", () => {
  it("is derived from the workspace path: same path same port, always inside the reserved range", () => {
    const a = stablePortFor("/tmp/some/workspace");
    expect(stablePortFor("/tmp/some/workspace")).toBe(a);
    expect(stablePortFor("/tmp/some/workspace/")).toBe(a);
    for (const p of ["/a", "/b", "/c/d", "/srv/x/y"]) { const n = stablePortFor(p); expect(n).toBeGreaterThanOrEqual(STABLE_PORT_BASE); expect(n).toBeLessThan(STABLE_PORT_BASE + STABLE_PORT_SPAN); }
  });
  it("gives the same address after a restart, and the next free one when the port is taken", async () => {
    const ws = copy();
    const first = await startServer({ workspace: ws, port: "stable", secrets: new MemorySecretStore() });
    const p1 = portOf(first.url);
    expect(p1).toBeGreaterThanOrEqual(STABLE_PORT_BASE);
    // The same workspace again while the first is still running: the preferred port is busy, so it moves on instead of failing.
    const second = await startServer({ workspace: ws, port: "stable", secrets: new MemorySecretStore() });
    expect(portOf(second.url)).not.toBe(p1);
    await second.close();
    await first.close();
    // After a restart the workspace is back on its own port.
    const again = await startServer({ workspace: ws, port: "stable", secrets: new MemorySecretStore() });
    expect(portOf(again.url)).toBe(p1);
    await again.close();
  });
});
