/**
 * The number at the right of a sidebar row. Which number it is stays the person's choice (Settings, Appearance), because the two meanings
 * are different questions: "history" counts the run results this browser holds (an endpoint's own, and a folder's total below it),
 * "items" counts what is inside a folder (every endpoint below it, however deep). An endpoint has no items, so it shows nothing in that mode.
 * Zero shows nothing in both, so a quiet list stays quiet. Pure, so it is tested without a page.
 */
export const COUNTER_MODES = ["history", "items"];
const parentOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/** eps: [{ id, folder }]; heldFor(id) -> number of held run results. Returns { folder: Map(path -> n), endpoint: Map(id -> n) }, zeros left out. */
export function counts(eps, heldFor, mode) {
  const folder = new Map(), endpoint = new Map();
  for (const e of eps) {
    const n = mode === "items" ? 1 : heldFor(e.id);
    if (!n) continue;
    if (mode !== "items") endpoint.set(e.id, n);
    for (let p = e.folder ?? ""; p; p = parentOf(p)) folder.set(p, (folder.get(p) ?? 0) + n);
  }
  return { folder, endpoint };
}

/** The tooltip says which number it is, because the digit alone cannot. */
export function countTip(kind, mode, n) {
  if (mode === "items") return `${n} endpoint${n === 1 ? "" : "s"} in this folder, including its subfolders`;
  return `${n} held run result${n === 1 ? "" : "s"} ${kind === "folder" ? "in this folder, including its subfolders" : "of this endpoint (all environments)"}`;
}
