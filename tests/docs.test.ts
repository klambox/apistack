import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixture, PASSWORD, TOKEN_VALUE, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(async () => { f = await fixture(); });
afterAll(async () => { await f.close(); });

const login = (env: string, collection = "petstore") => f.ui("/api/ui/login", { collection, profile: "shop-user", env, fields: { username: "alice", password: PASSWORD } });
const runUi = (endpoint: string, env: string, input?: unknown, collection = "petstore") => f.ui("/api/ui/run", { collection, endpoint, env, input });
const observedFile = (id: string, collection = "petstore") => join(f.ws, "collections", collection, "observed", `${id}.json`);

describe("credentials are per environment", () => {
  it("a dev login does not unlock staging", async () => {
    expect((await login("dev")).json.ok).toBe(true);
    const status = (await f.ui("/api/ui/auth-status")).json as { env: string; status: string }[];
    expect(status.find((s) => s.env === "dev")?.status).toBe("logged_in");
    expect(status.find((s) => s.env === "staging")?.status).toBe("not_logged_in");
    const r = await f.agent("/api/agent/run", { collection: "petstore", endpoint: "pets.list", env: "staging", input: { query: { limit: 1 } } });
    expect(r.json.status).toBe("needs_login");
  });
});

describe("schema learned from runs", () => {
  it("learns types, presence and samples, and never keeps a secret", async () => {
    f.up.setPetBody({ id: 7, name: "Rex", born: "2024-05-01", owner: { id: "11111111-2222-3333-4444-555555555555" } });
    expect((await runUi("pets.get", "dev", { path_params: { petId: 7 } })).status).toBe(200);
    f.up.setPetBody({ id: 7, name: "Rex", born: "2024-05-01", tag: null, owner: { id: "11111111-2222-3333-4444-555555555555" } });
    await runUi("pets.get", "dev", { path_params: { petId: 7 } });

    const view = (await f.ui("/api/ui/observed?collection=petstore&id=pets.get")).json;
    const rows = view.parts["200"].fields as { path: string; seen: number; of: number; required: boolean; format?: string; types: string[]; sample?: unknown }[];
    const by = (p: string) => rows.find((r) => r.path === p)!;
    expect(by("name")).toMatchObject({ seen: 2, of: 2, required: true, types: ["string"], sample: "Rex" });
    expect(by("tag")).toMatchObject({ seen: 1, of: 2, required: false, types: ["null"] });
    expect(by("born").format).toBe("date");
    expect(by("owner.id").format).toBe("uuid");
    const text = readFileSync(observedFile("pets.get"), "utf8");
    expect(text).not.toContain(TOKEN_VALUE);
  });

  it("learns from a request body only when the call succeeded", async () => {
    await runUi("pets.create", "dev", { body: { name: "Max", tag: "dog" } });
    const obs = JSON.parse(readFileSync(observedFile("pets.create"), "utf8"));
    expect(obs.request.node.props.name.n).toBe(1);
    expect(obs.runs.total).toBe(1);
  });

  it("keeps no sample values for production runs", async () => {
    await login("production");
    await runUi("pets.list", "production", { query: { limit: 1 } });
    const text = readFileSync(observedFile("pets.list"), "utf8");
    expect(text).not.toContain("samples");
    expect(text).not.toContain("leak-me-999");
  });

  it("shows declared and observed apart, and promote copies only what the human picks", async () => {
    const before = (await f.ui("/api/ui/observed?collection=petstore&id=pets.get")).json.parts["200"];
    expect(before.diffs).toBeGreaterThan(0);
    const missing = before.fields.filter((r: { declared: string }) => r.declared === "missing").map((r: { path: string }) => r.path);
    expect(missing).toContain("owner");

    const res = await f.ui("/api/ui/observed/promote", { collection: "petstore", id: "pets.get", part: "200", paths: ["owner"] });
    expect(res.json.promoted).toBe(1);
    const src = readFileSync(join(f.ws, "collections/petstore/endpoints/pets.get.yaml"), "utf8");
    expect(src).toContain("owner");
    expect(src).not.toContain("born");
    const after = (await f.ui("/api/ui/observed?collection=petstore&id=pets.get")).json.parts["200"];
    expect(after.diffs).toBeLessThan(before.diffs);

    await f.ui("/api/ui/observed/promote", { collection: "petstore", id: "pets.get", part: "200", paths: "all" });
    expect((await f.ui("/api/ui/observed?collection=petstore&id=pets.get")).json.parts["200"].diffs).toBe(0);
    expect((await f.agent("/api/workspace")).json.problems).toEqual([]);
  });

  it("validates a payload against the declared schema", async () => {
    const bad = (await f.ui("/api/ui/validate", { collection: "petstore", id: "pets.create", part: "request", value: { tag: 3 } })).json;
    expect(bad.source).toBe("declared");
    expect(bad.problems.length).toBeGreaterThan(0);
    expect((await f.ui("/api/ui/validate", { collection: "petstore", id: "pets.create", part: "request", value: { name: "ok" } })).json.problems).toEqual([]);
  });

  it("remembers the last input without any credential", async () => {
    const last = (await f.ui("/api/ui/last-run?collection=petstore&id=pets.create&env=dev")).json;
    expect(last.input).toMatchObject({ body: { name: "Max" } });
  });
});

describe("editing endpoints", () => {
  it("saves with the file hash, leaves a notice for the agent and refuses a stale save", async () => {
    const got = (await f.ui("/api/ui/endpoint?collection=petstore&id=pets.list")).json;
    const edited = { ...got.endpoint, summary: "List pets (edited)" };
    const saved = await f.ui("/api/ui/endpoint/save", { collection: "petstore", endpoint: edited, base_hash: got.hash });
    expect(saved.status).toBe(200);
    expect(saved.json.problems).toEqual([]);
    expect(readFileSync(join(f.ws, "collections/petstore/endpoints/pets.list.yaml"), "utf8")).toContain("List pets (edited)");
    const notices = readdirSync(join(f.ws, "inbox")).map((n) => readFileSync(join(f.ws, "inbox", n), "utf8"));
    expect(notices.some((n) => n.includes("endpoint.edited"))).toBe(true);

    // The agent changes the file meanwhile; the human's older copy must not overwrite it.
    writeFileSync(join(f.ws, "collections/petstore/endpoints/pets.list.yaml"), readFileSync(join(f.ws, "collections/petstore/endpoints/pets.list.yaml"), "utf8") + "notes: agent note\n");
    const stale = await f.ui("/api/ui/endpoint/save", { collection: "petstore", endpoint: edited, base_hash: saved.json.hash });
    expect(stale.status).toBe(500);
    expect(stale.json.error).toContain("changed on disk");
  });

  it("returns schema problems instead of writing an invalid endpoint", async () => {
    const got = (await f.ui("/api/ui/endpoint?collection=petstore&id=pets.get")).json;
    const r = await f.ui("/api/ui/endpoint/save", { collection: "petstore", endpoint: { ...got.endpoint, method: "FETCH" }, base_hash: got.hash });
    expect(r.json.problems.length).toBeGreaterThan(0);
  });

  it("creates an endpoint that needs a human by default", async () => {
    await f.ui("/api/ui/endpoint/create", { collection: "petstore", id: "pets.update", method: "PUT", path: "/v1/pets/{petId}" });
    const ep = (await f.ui("/api/ui/endpoint?collection=petstore&id=pets.update")).json.endpoint;
    expect(ep).toMatchObject({ requires_human: true, safety: "write", status: "draft" });
  });

  it("refuses ids and names that could leave the folder", async () => {
    expect((await f.ui("/api/ui/endpoint?collection=petstore&id=..%2F..%2Fapistack")).status).toBeGreaterThanOrEqual(400);
    expect((await f.ui("/api/ui/collections/create", { name: "../evil" })).status).toBe(500);
  });
});

describe("patching an endpoint", () => {
  const file = () => join(f.ws, "collections/petstore/endpoints/pets.create.yaml");
  const patch = (body: unknown, hash: string) => f.ui("/api/ui/endpoint/patch", { collection: "petstore", id: "pets.create", ...(body as object), base_hash: hash });
  const hashNow = async () => (await f.ui("/api/ui/endpoint?collection=petstore&id=pets.create")).json.hash as string;

  it("changes only the named keys and keeps comments elsewhere", async () => {
    writeFileSync(file(), "# keep me\n" + readFileSync(file(), "utf8").replace(/^summary:.*$/m, "summary: Old # trailing note"));
    const r = await patch({ patch: { description: "Edited description" } }, await hashNow());
    expect(r.json.problems).toEqual([]);
    const text = readFileSync(file(), "utf8");
    expect(text).toContain("# keep me");
    expect(text).toContain("# trailing note");
    expect(text).toContain("Edited description");
    expect(r.json.changed).toEqual(["description"]);
    const again = await patch({ patch: { description: "Edited description", summary: "Old" } }, r.json.hash);
    expect(again.json.changed).toEqual([]);
  });

  it("removes a key with null, refuses id changes, invalid results and a stale hash", async () => {
    expect((await patch({ patch: { description: null } }, await hashNow())).json.problems).toEqual([]);
    expect(readFileSync(file(), "utf8")).not.toContain("Edited description");
    expect((await patch({ patch: { id: "other" } }, await hashNow())).status).toBe(500);
    expect((await patch({ patch: { method: "FETCH" } }, await hashNow())).json.problems.length).toBeGreaterThan(0);
    expect((await patch({ patch: { notes: "x" } }, "0000")).status).toBe(500);
  });
});

describe("collections", () => {
  it("are ordered by the human and can borrow another collection's login", async () => {
    await f.ui("/api/ui/collections/create", { name: "petstore-v2", environment: "dev" });
    const dir = join(f.ws, "collections/petstore-v2");
    mkdirSync(join(dir, "endpoints"), { recursive: true });
    const colFile = join(dir, "collection.yaml");
    writeFileSync(colFile, readFileSync(colFile, "utf8") + "default_auth_profile: shop-user\nauth_profiles:\n  shop-user:\n    type: login_endpoint\n    auth_from: petstore/shop-user\n    apply: { in: header, name: Authorization, prefix: \"Bearer \" }\n");
    copyFileSync(join(f.ws, "collections/petstore/endpoints/pets.list.yaml"), join(dir, "endpoints/pets.list.yaml"));
    expect((await f.agent("/api/workspace")).json.problems).toEqual([]);

    const r = await f.agent("/api/agent/run", { collection: "petstore-v2", endpoint: "pets.list", env: "dev", input: { query: { limit: 1 } } });
    expect(r.json.status).toBe("done");
    expect((await login("dev", "petstore-v2")).json).toMatchObject({ ok: false, message: expect.stringContaining("petstore/shop-user") });

    await f.ui("/api/ui/collections/reorder", { names: ["petstore-v2", "petstore"] });
    const list = (await f.ui("/api/ui/collections")).json;
    expect(list.collections.map((c: { name: string }) => c.name)).toEqual(["petstore-v2", "petstore"]);
    expect(list.collections[0]).toMatchObject({ environment: "dev" });
    expect(JSON.stringify(list)).not.toContain(TOKEN_VALUE);
  });

  it("reports a problem when a login is borrowed from something that does not exist", async () => {
    const colFile = join(f.ws, "collections/petstore-v2/collection.yaml");
    writeFileSync(colFile, readFileSync(colFile, "utf8").replace("petstore/shop-user", "nowhere/none"));
    expect((await f.agent("/api/workspace")).json.problems.join("\n")).toContain("does not exist");
    expect(existsSync(colFile)).toBe(true);
  });
});

describe("environments", () => {
  const hash = async () => (await f.ui("/api/ui/collections")).json.environments_hash as string;
  const save = async (environments: unknown[]) => f.ui("/api/ui/environments/save", { environments, base_hash: await hash() });
  const current = async () => (await f.ui("/api/ui/collections")).json.environments as { id: string; name: string; url?: string; hidden?: boolean }[];

  it("lets the human rename, add and hide, and a rename keeps the stored token", async () => {
    await login("dev");
    const envs = await current();
    const renamed = envs.map((e) => (e.id === "dev" ? { ...e, name: "Local dev" } : e));
    const r = await save([...renamed, { name: "QA Árvíz", url: f.up.url, color: "purple" }]);
    expect(r.status).toBe(200);
    const after = await current();
    expect(after.find((e) => e.id === "dev")?.name).toBe("Local dev");
    expect(after.find((e) => e.name === "QA Árvíz")?.id).toBe("qa-arviz");
    const status = (await f.ui("/api/ui/auth-status")).json as { collection: string; env: string; status: string }[];
    expect(status.find((s) => s.collection === "petstore" && s.env === "dev")?.status).toBe("logged_in");
  });

  it("refuses a list made from an older copy of the file and leaves the file and logins alone", async () => {
    await login("dev");
    const stale = await hash(), envs = await current();
    const file = join(f.ws, "apistack.yaml");
    writeFileSync(file, readFileSync(file, "utf8") + "# edited by someone else\n");
    const before = readFileSync(file, "utf8");
    const r = await f.ui("/api/ui/environments/save", { environments: envs.filter((e) => e.id !== "dev"), base_hash: stale });
    expect(r.status).not.toBe(200);
    expect(JSON.stringify(r.json)).toContain("changed on disk");
    expect(readFileSync(file, "utf8")).toBe(before);
    const status = (await f.ui("/api/ui/auth-status")).json as { env: string; status: string }[];
    expect(status.some((s) => s.env === "dev" && s.status === "logged_in")).toBe(true);
    expect((await f.ui("/api/ui/environments/save", { environments: envs })).status).not.toBe(200);   // no hash at all
    expect((await save(envs)).status).toBe(200);
  });

  it("hiding keeps credentials and the run path, removing deletes the credentials", async () => {
    const envs = await current();
    await save(envs.map((e) => (e.id === "dev" ? { ...e, hidden: true } : e)));
    expect((await current()).find((e) => e.id === "dev")?.hidden).toBe(true);
    expect((await runUi("pets.list", "dev", { query: { limit: 1 } })).status).toBe(200);
    await save((await current()).filter((e) => e.id !== "qa-arviz").map((e) => ({ ...e, hidden: false })));
    const bad = await save((await current()).map((e) => ({ ...e, hidden: true })));
    expect(bad.status).toBe(500);
    expect(bad.json.error).toContain("at least one");
    await save((await current()).filter((e) => e.id !== "staging"));
    expect((await current()).some((e) => e.id === "staging")).toBe(false);
  });

  it("refuses a collection that targets an environment which does not exist", async () => {
    expect((await f.ui("/api/ui/collections/create", { name: "ghost", environment: "nowhere" })).status).toBe(500);
  });
});

describe("pasting a token", () => {
  const jwt = (exp: number) => `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`;
  const status = async () => ((await f.ui("/api/ui/auth-status")).json as { collection: string; env: string; status: string }[]).find((s) => s.collection === "petstore" && s.env === "production")?.status;

  it("stores it for that environment only and the agent sees status, never the value", async () => {
    const r = await f.ui("/api/ui/secret", { collection: "petstore", profile: "shop-user", env: "production", value: jwt(Math.floor(Date.now() / 1000) + 3600) });
    expect(r.status).toBe(200);
    expect(r.json.expires_at).toBeTruthy();
    expect(await status()).toBe("logged_in");
    const seen = JSON.stringify((await f.agent("/api/agent/auth-status")).json);
    expect(seen).not.toContain("h.");
  });

  it("an expired JWT shows as expired, and minutes override the claim", async () => {
    await f.ui("/api/ui/secret", { collection: "petstore", profile: "shop-user", env: "production", value: jwt(1) });
    expect(await status()).toBe("expired");
    const r = await f.ui("/api/ui/secret", { collection: "petstore", profile: "shop-user", env: "production", value: "plain-token", expires_in_minutes: 5 });
    expect(Date.parse(r.json.expires_at) - Date.now()).toBeGreaterThan(4 * 60_000);
  });

  it("can be shown back only by the human, and every look is audited", async () => {
    await f.ui("/api/ui/secret", { collection: "petstore", profile: "shop-user", env: "production", value: "show-me-123" });
    expect((await f.ui("/api/ui/settings")).json.storage.can_reveal).toBe(true);
    const r = await f.ui("/api/ui/token/reveal", { collection: "petstore", profile: "shop-user", env: "production" });
    expect(r.json.value).toBe("show-me-123");
    expect((await f.agent("/api/ui/token/reveal", { collection: "petstore", profile: "shop-user", env: "production" })).status).toBe(401);
    expect(readFileSync(join(f.ws, "audit.log"), "utf8")).toContain("token_revealed");
    expect(readFileSync(join(f.ws, "audit.log"), "utf8")).not.toContain("show-me-123");
  });

  it("is refused for a profile that borrows another collection's login", async () => {
    const r = await f.ui("/api/ui/secret", { collection: "petstore-v2", profile: "shop-user", env: "dev", value: "x" });
    expect(r.status).toBe(500);
  });
});

describe("static files", () => {
  it("stay inside web/", async () => {
    const res = await fetch(f.srv.url + "/js/..%2f..%2fpackage.json");
    expect(res.status).toBe(404);
  });
});

describe("promote on files that use YAML anchors", () => {
  it("still writes a valid endpoint", async () => {
    const f2 = join(f.ws, "collections/petstore/endpoints/pets.anchor.yaml");
    writeFileSync(f2, `schema_version: 1
id: pets.anchor
method: GET
path: /v1/pets/{petId}
requires_human: false
safety: read
responses:
  "200": { description: ok, schema: &s { type: object, properties: { id: { type: integer } } } }
  "404": { description: gone, schema: *s }
`);
    await login("dev");
    f.up.setPetBody({ id: 7, name: "Rex" });
    await runUi("pets.get", "dev", { path_params: { petId: 7 } });
    // Learn on the anchored endpoint by copying the observation across.
    const obs = JSON.parse(readFileSync(observedFile("pets.get"), "utf8"));
    mkdirSync(join(f.ws, "collections/petstore/observed"), { recursive: true });
    writeFileSync(observedFile("pets.anchor"), JSON.stringify({ ...obs, endpoint: "pets.anchor" }));
    const r = await f.ui("/api/ui/observed/promote", { collection: "petstore", id: "pets.anchor", part: "200", paths: "all" });
    expect(r.status).toBe(200);
    const problems = (await f.agent("/api/workspace")).json.problems as string[];
    expect(problems.filter((p) => p.includes("pets.anchor"))).toEqual([]);
    expect(readFileSync(f2, "utf8")).toContain("name");
  });
});

describe("the agent and learned schema", () => {
  it("can read it, cannot promote, and sees no credential in it", async () => {
    const r = await f.agent("/api/agent/observed?collection=petstore&id=pets.get");
    expect(r.status).toBe(200);
    expect(r.json.parts["200"].fields.length).toBeGreaterThan(0);
    expect(JSON.stringify(r.json)).not.toContain(TOKEN_VALUE);
    expect((await f.agent("/api/ui/observed/promote", { collection: "petstore", id: "pets.get", part: "200", paths: "all" })).status).toBe(401);
  });
});

// Last on purpose: opening another workspace closes this server.
describe("opening another workspace", () => {
  const open = (path: string, create?: boolean) => f.ui("/api/ui/workspace/open", { path, create });

  it("refuses a missing folder, a folder inside the engine repo and a non-empty folder that is not a workspace", async () => {
    expect((await open(join(f.ws, "nope"))).status).toBe(400);
    expect((await open(join(__dirname, ".."))).status).toBe(500);
    const busy = mkdtempSync(join(tmpdir(), "apistack-busy-"));
    writeFileSync(join(busy, "notes.txt"), "x");
    const r = await open(busy);
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("not an apistack workspace");
  });

  it("asks before creating in an empty folder, then opens it on a new server and closes the old one", async () => {
    const empty = mkdtempSync(join(tmpdir(), "apistack-new-"));
    const ask = await open(empty);
    expect(ask.json.status).toBe("needs_create");
    expect(existsSync(join(empty, "apistack.yaml"))).toBe(false);
    const done = await open(empty, true);
    expect(done.json.status).toBe("opened");
    expect(done.json.url).not.toBe(f.srv.url);
    expect(existsSync(join(empty, "apistack.yaml"))).toBe(true);
    const html = await (await fetch(done.json.url + "/")).text();
    expect(html).toContain("apistack-token");
    await new Promise((r) => setTimeout(r, 1200));
    await expect(fetch(f.srv.url + "/api/health")).rejects.toThrow();
  });
});
