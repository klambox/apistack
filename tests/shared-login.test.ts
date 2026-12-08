import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { secretAccount } from "../src/core/secrets.js";
import { fixture, PASSWORD, TOKEN_VALUE, type Fixture } from "./helpers.js";

let f: Fixture; let wsName = "";
beforeAll(async () => {
  f = await fixture();
  wsName = parse(readFileSync(join(f.ws, "apistack.yaml"), "utf8")).name;
});
afterAll(async () => { await f.close(); });

const file = (name: string) => join(f.ws, "collections", name, "collection.yaml");
const original = new Map<string, string>();
/** A second collection whose login is the pet shop's: same method and address unless the test changes the prefix. */
function second(o: { share?: boolean; prefix?: string } = {}) {
  const dir = join(f.ws, "collections", "orders", "endpoints");
  mkdirSync(dir, { recursive: true });
  writeFileSync(file("orders"), `schema_version: 1\nname: orders\nbase_path: ${o.prefix ?? "/v1"}\n${o.share === false ? "" : "share_login: true\n"}default_auth_profile: staff\nauth_profiles:\n  staff:\n    type: login_endpoint\n    login_endpoint: auth.login\n`);
  writeFileSync(join(dir, "auth.login.yaml"), "schema_version: 1\nid: auth.login\nmethod: POST\npath: /auth/login\nrole: login\nrequires_human: true\n");
}
const share = (on: boolean) => f.ui("/api/ui/collections/update", { name: "petstore", patch: { share_login: on } });
const status = async (collection: string, env = "dev") => (await f.ui("/api/ui/auth-status")).json.find((r: any) => r.collection === collection && r.env === env);
const login = (collection = "petstore", profile = "shop-user", env = "dev") => f.ui("/api/ui/login", { collection, profile, env, fields: { username: "alice", password: PASSWORD } });
const account = (collection: string, profile: string, env = "dev") => secretAccount(wsName, collection, profile, env);

beforeEach(async () => {
  if (!original.has("petstore")) original.set("petstore", readFileSync(file("petstore"), "utf8"));
  writeFileSync(file("petstore"), original.get("petstore")!);
  for (const [c, p] of [["petstore", "shop-user"], ["orders", "staff"]]) for (const e of ["dev", "staging"]) await f.secrets.delete(account(c, p, e));
  second();
  await share(true);
});

describe("shared login", () => {
  it("covers every collection that opted in and logs in at the same address", async () => {
    const r = await login();
    expect(r.json.ok).toBe(true);
    expect(await status("orders")).toMatchObject({ status: "logged_in", shared_with: ["petstore"] });
    expect((await status("petstore")).shared_with).toEqual(["orders"]);
    expect((await status("orders", "staging")).status).toBe("not_logged_in");
    // Nothing was copied, and no token reaches the page.
    expect(await f.secrets.get(account("orders", "staff"))).toBeUndefined();
    expect(JSON.stringify((await f.ui("/api/ui/collections")).json)).not.toContain(TOKEN_VALUE);
  });

  it("needs both sides to opt in", async () => {
    second({ share: false });
    await login();
    expect(await status("orders")).toMatchObject({ status: "not_logged_in" });
    expect((await status("orders")).shared_with).toBeUndefined();
    second();
    await share(false);
    expect((await status("orders")).status).toBe("not_logged_in");
    expect(readFileSync(file("petstore"), "utf8")).not.toContain("share_login");
  });

  it("does not share when the login address differs", async () => {
    second({ prefix: "/v2" });
    await login();
    expect((await status("orders")).status).toBe("not_logged_in");
  });

  it("stops when the flag is turned off, leaving the owner logged in", async () => {
    await login();
    await share(false);
    expect((await status("orders")).status).toBe("not_logged_in");
    expect((await status("petstore")).status).toBe("logged_in");
  });

  it("never hands over a token obtained at another address", async () => {
    // orders gets its token elsewhere, then its login is edited to point where petstore's does.
    second({ prefix: "/v2" });
    await f.ui("/api/ui/secret", { collection: "orders", profile: "staff", env: "dev", value: "elsewhere-token-5555" });
    second();
    expect((await status("petstore")).status).toBe("not_logged_in");
    expect((await status("orders")).status).toBe("logged_in");
    // Logging out of petstore does not delete what was never shared.
    await f.ui("/api/ui/logout", { collection: "petstore", profile: "shop-user", env: "dev" });
    expect(await f.secrets.get(account("orders", "staff"))).toBeDefined();
  });

  it("does not share a token stored without its address", async () => {
    await f.secrets.set(account("petstore", "shop-user"), JSON.stringify({ value: "old-token", obtained_at: new Date().toISOString() }));
    expect((await status("petstore")).status).toBe("logged_in");
    expect((await status("orders")).status).toBe("not_logged_in");
  });

  it("uses the newest token, sends it, and keeps the others masked", async () => {
    await login();
    const mine = JSON.parse((await f.secrets.get(account("petstore", "shop-user")))!);
    await f.secrets.set(account("orders", "staff"), JSON.stringify({ ...mine, value: "older-token-424242", obtained_at: "2020-01-01T00:00:00.000Z" }));
    await f.ui("/api/ui/collections/update", { name: "orders", patch: { base_path: "/v1" } });
    writeFileSync(join(f.ws, "collections", "orders", "endpoints", "pets.get.yaml"), "schema_version: 1\nid: pets.get\nmethod: GET\npath: /pets/7\nrequires_human: false\nsafety: read\n");
    f.up.setPetBody({ id: 7, note: `${TOKEN_VALUE} older-token-424242` });
    const run = await f.ui("/api/ui/run", { collection: "orders", endpoint: "pets.get", env: "dev" });
    expect(f.up.hits.at(-1)?.auth).toBe(`Bearer ${TOKEN_VALUE}`);
    expect(JSON.stringify(run.json)).not.toContain(TOKEN_VALUE);
    expect(JSON.stringify(run.json)).not.toContain("older-token-424242");
  });

  it("logs the whole group out", async () => {
    await login();
    await login("orders", "staff");
    await f.ui("/api/ui/logout", { collection: "orders", profile: "staff", env: "dev" });
    expect((await status("petstore")).status).toBe("not_logged_in");
    expect((await status("orders")).status).toBe("not_logged_in");
  });

  it("only takes the default profile of a collection", async () => {
    writeFileSync(file("orders"), readFileSync(file("orders"), "utf8") + "  admin:\n    type: login_endpoint\n    login_endpoint: auth.login\n");
    await login();
    const rows = (await f.ui("/api/ui/auth-status")).json.filter((r: any) => r.collection === "orders" && r.env === "dev");
    expect(rows.find((r: any) => r.profile === "staff").status).toBe("logged_in");
    expect(rows.find((r: any) => r.profile === "admin").status).toBe("not_logged_in");
  });

  it("can be set when a collection is made", async () => {
    const r = await f.ui("/api/ui/collections/create", { title: "Stock", share_login: true });
    expect(r.status).toBe(200);
    expect(readFileSync(file("stock"), "utf8")).toContain("share_login: true");
    expect((await f.ui("/api/ui/collections/update", { name: "stock", patch: { share_login: "yes" } })).status).toBe(400);
  });
});
