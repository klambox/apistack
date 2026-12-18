import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearMemoFiles, memoFile } from "../src/core/memofile.js";

describe("memoFile", () => {
  const dir = mkdtempSync(join(tmpdir(), "apistack-memo-"));
  afterEach(() => clearMemoFiles());

  /** A file last changed long ago, so it is outside the window in which a matching stamp is not trusted. */
  const old = (name: string, text: string) => {
    const f = join(dir, name);
    writeFileSync(f, text);
    const past = new Date(Date.now() - 60_000);
    utimesSync(f, past, past);
    return f;
  };

  it("parses an unchanged file once and hands every caller the same frozen copy", () => {
    const f = old("a.json", '{"n":1}');
    let parses = 0;
    const make = (t: string) => { parses++; return JSON.parse(t) as { n: number }; };
    const first = memoFile(f, make), second = memoFile(f, make);
    expect(parses).toBe(1);
    expect(second).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
  });

  it("parses again when the file changes, even to text of the same length", () => {
    const f = old("b.json", '{"n":1}');
    const make = (t: string) => JSON.parse(t) as { n: number };
    expect(memoFile(f, make).n).toBe(1);
    writeFileSync(f, '{"n":2}');
    expect(memoFile(f, make).n).toBe(2);
  });

  it("does not keep a file that is gone", () => {
    const f = old("c.json", "{}");
    memoFile(f, (t) => t);
    rmSync(f);
    expect(() => memoFile(f, (t) => t)).toThrow();
  });
});

