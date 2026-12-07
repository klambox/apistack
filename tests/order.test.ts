import { describe, expect, it } from "vitest";
// @ts-expect-error a browser module with no types
import { byId, layout, childFolders } from "../web/js/order.js";

const ep = (id: string, folder = "") => ({ id, folder });
const ids = (l: { id: string }[]) => l.map((e) => e.id);

describe("sidebar order", () => {
  it("sorts A to Z by id, numbers in order, ignoring case", () => {
    expect(ids([ep("b.x"), ep("A.y"), ep("v10.z"), ep("v2.z"), ep("a.b")].sort(byId))).toEqual(["a.b", "A.y", "b.x", "v2.z", "v10.z"]);
  });
  it("groups by folder, each A to Z, with nothing pinned", () => {
    const { pinned, byFolder } = layout([ep("z.1"), ep("a.1"), ep("m.1", "auth"), ep("b.1", "auth")], () => false);
    expect(pinned).toEqual([]);
    expect(ids(byFolder.get(""))).toEqual(["a.1", "z.1"]);
    expect(ids(byFolder.get("auth"))).toEqual(["b.1", "m.1"]);
  });
  it("lifts pinned endpoints out of their folders into one flat A to Z list", () => {
    const eps = [ep("z.top"), ep("m.deep", "auth/v2"), ep("b.auth", "auth"), ep("c.auth", "auth")];
    const { pinned, byFolder } = layout(eps, (id: string) => id === "z.top" || id === "m.deep" || id === "c.auth");
    expect(ids(pinned)).toEqual(["c.auth", "m.deep", "z.top"]);   // A to Z, parent folders do not matter
    expect(ids(byFolder.get("auth"))).toEqual(["b.auth"]);
    expect(byFolder.get("auth/v2")).toBeUndefined();
    expect(byFolder.get("")).toBeUndefined();
  });
  it("puts an unpinned endpoint back in its own folder and re-sorts it", () => {
    const eps = [ep("a.one", "auth"), ep("c.one", "auth"), ep("b.one", "auth")];
    const pinnedB = layout(eps, (id: string) => id === "b.one");
    expect(ids(pinnedB.byFolder.get("auth"))).toEqual(["a.one", "c.one"]);
    const none = layout(eps, () => false);
    expect(ids(none.byFolder.get("auth"))).toEqual(["a.one", "b.one", "c.one"]);
  });
  it("lists child folders A to Z", () => {
    expect(childFolders(["b", "a", "a/x", "a/c", "B2"], "")).toEqual(["a", "b", "B2"]);
    expect(childFolders(["a/y", "a/x", "a/x/z"], "a")).toEqual(["a/x", "a/y"]);
  });
});
