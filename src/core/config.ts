import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeAtomic } from "./atomic.js";
import { canonicalWorkspace, workspaceFile } from "./workspace-key.js";

/**
 * Per-user settings. They live outside every workspace on purpose: the agent edits workspace files, and a choice
 * like "where tokens are kept" must not be something it can change by editing one. `APISTACK_CONFIG_DIR` moves
 * the folder, which is how tests and the demo avoid touching the real one.
 */
export interface UserSettings {
  recent_workspaces: string[];
  /** Where tokens are kept. Absent means the system keychain. */
  token_store?: "keychain" | "vault" | "memory";
}

export const configDir = () => process.env.APISTACK_CONFIG_DIR ?? (process.platform === "win32" ? join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "apistack") : join(homedir(), ".config", "apistack"));
export const vaultFile = () => join(configDir(), "vault.json");
const file = () => join(configDir(), "settings.json");

export function loadSettings(): UserSettings {
  try {
    const raw = JSON.parse(readFileSync(file(), "utf8")) as Partial<UserSettings>;
    return { recent_workspaces: Array.isArray(raw.recent_workspaces) ? raw.recent_workspaces.filter((p) => typeof p === "string").slice(0, 10) : [], ...(raw.token_store === "vault" || raw.token_store === "memory" ? { token_store: raw.token_store } : {}) };
  } catch { return { recent_workspaces: [] }; }
}

export function saveSettings(s: UserSettings): void {
  try { mkdirSync(configDir(), { recursive: true }); writeAtomic(file(), JSON.stringify({ version: 1, ...s }, null, 2), { encoding: "utf8", mode: 0o600 }); } catch { /* read-only home: recents are a convenience */ }
}

export function rememberWorkspace(path: string): void {
  const s = loadSettings();
  const mine = canonicalWorkspace(path);
  // Move files written under an older spelling of this folder before that spelling leaves the list.
  for (const folder of ["watch", "variables"]) workspaceFile(configDir(), folder, mine, ".json", () => [path, ...s.recent_workspaces]);
  saveSettings({ ...s, recent_workspaces: [mine, ...s.recent_workspaces.filter((p) => canonicalWorkspace(p) !== mine)].slice(0, 10) });
}
