import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { arch, release, type as osType } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { writeAtomic } from "../atomic.js";
import { containsCredential, redactText } from "../redact.js";
import { toolVersion } from "../releases.js";
import { hashOf } from "./shared.js";
import type { Core } from "./core.js";

export const FEEDBACK_KINDS = ["bug", "idea", "question"] as const;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;
const MAX_BODY = 20_000, MAX_FILE = 100_000, MAX_FILES = 200;

export interface FeedbackNote { id: string; title: string; kind: string; created_at: string; tool?: string; os?: string; node?: string; body: string }

export const systemInfo = () => ({ tool: toolVersion(), os: `${osType()} ${release()} (${arch()})`, node: process.version });

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
/** The front matter block and the text after it. A block that is not a YAML mapping stays part of the text. */
function split(text: string): { meta: Record<string, unknown>; body: string } {
  const m = text.match(FRONT);
  let meta: Record<string, unknown> = {};
  if (m) { try { const p = parse(m[1]) as unknown; if (p && typeof p === "object" && !Array.isArray(p)) meta = p as Record<string, unknown>; } catch { /* shown as text */ } }
  return { meta, body: (m && Object.keys(meta).length ? text.slice(m[0].length) : text).trim() };
}

function checked(input: { title?: unknown; kind?: unknown; body?: unknown }): { title: string; kind: string; body: string } {
  const { title, kind, body } = input;
  if (typeof title !== "string" || !title.trim() || title.length > 150) throw new Error("title: one line, 1 to 150 characters");
  if (typeof kind !== "string" || !(FEEDBACK_KINDS as readonly string[]).includes(kind)) throw new Error(`kind: one of ${FEEDBACK_KINDS.join(", ")}`);
  if (typeof body !== "string" || !body.trim() || body.length > MAX_BODY) throw new Error(`body: Markdown, 1 to ${MAX_BODY} characters`);
  return { title: title.trim().replace(/\s+/g, " "), kind, body: body.trim() };
}

const newId = (now: Date) => `${now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}-${randomUUID().slice(0, 4)}`;

/**
 * Notes about the tool itself, one Markdown file each in <workspace>/feedback/, written by the person's AI or by the person, so
 * they can be sent to whoever maintains the tool. They are meant to leave the machine, so they are masked on the way in and again
 * on every read: a file may have been written directly, past the checks.
 */
export class Feedback {
  constructor(private core: Core) {}
  private dirPath() { return join(this.core.o.workspaceRoot, "feedback"); }

  /** Replaces what is known to be private here: stored logins, environment addresses and their host names, credential-like text. */
  private async masker(): Promise<{ mask: (s: string) => string; loginsChecked: boolean }> {
    const w = this.core.ws();
    const secrets: string[] = [];
    let loginsChecked = true;
    for (const c of w.collections) {
      try { secrets.push(...(await this.core.knownSecrets(w, c.meta.name))); } catch { loginsChecked = false; }
    }
    if (this.core.o.secrets.isLocked?.()) loginsChecked = false;
    const places: [string, string][] = [];
    for (const e of w.meta.environments) {
      if (!e.url) continue;
      places.push([e.url.replace(/\/+$/, ""), `<env:${e.id}>`]);
      try { const host = new URL(e.url).hostname; if (host.includes(".") && !/^[\d.]+$/.test(host)) places.push([host, `<env:${e.id}:host>`]); } catch { /* not a URL */ }
    }
    places.sort((a, b) => b[0].length - a[0].length);   // the longer address first, or its host would be replaced inside it
    const mask = (text: string) => {
      let out = redactText(text, secrets);
      out = out.replace(/\b(password|passwd|pwd|secret|client[_-]?secret|api[_-]?key|token)(\s*[:=]\s*)["']?[^\s"',;]{4,}["']?/gi, "$1$2[redacted]");
      for (const [from, to] of places) out = out.split(from).join(to);
      return out;
    };
    return { mask, loginsChecked };
  }

  private files(): string[] {
    const dir = this.dirPath();
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith(".md") && ID.test(f.slice(0, -3))).filter((f) => {
      try { const s = lstatSync(join(dir, f)); return s.isFile() && s.size <= MAX_FILE; } catch { return false; }   // a link could point anywhere
    }).sort().reverse().slice(0, MAX_FILES);
  }

  private read(file: string): FeedbackNote {
    const path = join(this.dirPath(), file);
    const text = readFileSync(path, "utf8");
    const { meta, body } = split(text);
    const s = (k: string) => (typeof meta[k] === "string" ? (meta[k] as string) : undefined);
    return {
      id: file.slice(0, -3), body,
      title: s("title") ?? body.match(/^#{1,6}\s+(.+)$/m)?.[1] ?? file.slice(0, -3),
      kind: (FEEDBACK_KINDS as readonly string[]).includes(s("kind") ?? "") ? s("kind")! : "note",
      created_at: s("created_at") ?? lstatSync(path).mtime.toISOString(),
      tool: s("tool"), os: s("os"), node: s("node"),
    };
  }

  async humanFeedbackNotes(): Promise<{ notes: FeedbackNote[]; logins_checked: boolean }> {
    const { mask, loginsChecked } = await this.masker();
    const notes = this.files().flatMap((f) => { try { const n = this.read(f); return [{ ...n, title: mask(n.title), body: mask(n.body) }]; } catch { return []; } });
    notes.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return { notes, logins_checked: loginsChecked };
  }

  private save(id: string, meta: Record<string, unknown>, body: string): void {
    mkdirSync(this.dirPath(), { recursive: true });
    writeAtomic(join(this.dirPath(), `${id}.md`), `---\n${stringify(meta)}---\n\n${body}\n`, "utf8");
  }

  private roomForOne(): void {
    if (this.files().length >= MAX_FILES) throw new Error(`There are already ${MAX_FILES} feedback files. Delete some first.`);
  }

  /** The one thing an agent can write here. The file name is made by the server; nothing it sends goes into a path. */
  async agentWriteFeedback(input: { title?: unknown; kind?: unknown; body?: unknown }): Promise<{ id: string; file: string }> {
    const note = checked(input);
    if (containsCredential(note.title) || containsCredential(note.body)) throw new Error("The text looks like it contains a credential. Remove it and use a placeholder.");
    this.roomForOne();
    const { mask } = await this.masker();
    const now = new Date(), id = newId(now);
    this.save(id, { title: mask(note.title), kind: note.kind, created_at: now.toISOString(), ...systemInfo() }, mask(note.body));
    this.core.audit.write({ type: "feedback_written", actor: "agent", id });
    return { id, file: `feedback/${id}.md` };
  }

  /** The note as its file has it, for editing. The hash lets a later save notice that the file changed meanwhile. */
  humanFeedbackSource(id: string): { id: string; title: string; kind: string; body: string; hash: string } {
    const file = `${id}.md`;
    if (!this.files().includes(file)) throw new Error("No such feedback note.");
    const text = readFileSync(join(this.dirPath(), file), "utf8");
    const n = this.read(file);
    return { id, title: n.title, kind: n.kind, body: split(text).body, hash: hashOf(text) };
  }

  /**
   * The person's own note, new or edited. Kept exactly as typed: it is their text, and it is masked like any other note when it
   * is shown or copied. An edit keeps what the file recorded about when and where it was first written.
   */
  humanSaveFeedback(input: { id?: unknown; title?: unknown; kind?: unknown; body?: unknown; base_hash?: unknown }): { id: string } {
    const note = checked(input);
    const now = new Date();
    let id: string, meta: Record<string, unknown>;
    if (input.id === undefined) {
      this.roomForOne();
      id = newId(now);
      meta = { title: note.title, kind: note.kind, created_at: now.toISOString(), ...systemInfo() };
    } else {
      id = String(input.id);
      if (!this.files().includes(`${id}.md`)) throw new Error("No such feedback note.");
      const text = readFileSync(join(this.dirPath(), `${id}.md`), "utf8");
      if (hashOf(text) !== input.base_hash) throw new Error("The file changed on disk since you opened it. Nothing was saved.");
      const old = split(text).meta;
      meta = { ...old, title: note.title, kind: note.kind, created_at: old.created_at ?? this.read(`${id}.md`).created_at, updated_at: now.toISOString() };
    }
    this.save(id, meta, note.body);
    this.core.audit.write({ type: "feedback_saved", actor: "human", id });
    return { id };
  }

  /** Moves the files to .trash, like other deletions here. */
  humanDeleteFeedback(ids: string[]): { deleted: number } {
    const present = new Set(this.files().map((f) => f.slice(0, -3)));
    const trash = join(this.core.o.workspaceRoot, ".trash", "feedback");
    let deleted = 0;
    for (const id of ids) {
      if (!present.has(id)) continue;
      const path = join(this.dirPath(), `${id}.md`);
      mkdirSync(trash, { recursive: true });
      writeAtomic(join(trash, `${id}.${Date.now()}.md`), readFileSync(path, "utf8"), "utf8");
      rmSync(path);
      deleted++;
    }
    this.core.audit.write({ type: "feedback_deleted", actor: "human", count: deleted });
    return { deleted };
  }
}
