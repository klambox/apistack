import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

export const ENGINE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export interface Release { version: string; date: string; summary: string; breaking: boolean; changes: string[]; agent_actions?: string[] }

/** Shipped with the code and never fetched: what an agent is told to do must not be changeable from outside. */
export const releases = (): Release[] => parse(readFileSync(join(ENGINE_DIR, "instructions", "releases.yaml"), "utf8")) as Release[];

export const toolVersion = (): string => (JSON.parse(readFileSync(join(ENGINE_DIR, "package.json"), "utf8")) as { version: string }).version;

/** Plain x.y.z order. */
export function compareVersions(a: string, b: string): number {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return Math.sign(d); }
  return 0;
}

/** Newer than `since` and not newer than the running version. Without `since`, every one. */
export const releasesSince = (since?: string, upTo = toolVersion()): Release[] =>
  releases().filter((r) => compareVersions(r.version, upTo) <= 0 && (!since || compareVersions(r.version, since) > 0));

export const releasesText = (list: Release[]): string =>
  list.map((r) => [`${r.version} (${r.date})${r.breaking ? " BREAKING" : ""}: ${r.summary}`, ...r.changes.map((c) => `  - ${c}`),
    ...(r.agent_actions?.length ? ["  To do:", ...r.agent_actions.map((a) => `  * ${a}`)] : [])].join("\n")).join("\n\n") || "no release notes for that range";
