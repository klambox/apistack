// How a collection's endpoints are ordered in the sidebar. Plain functions with no DOM, so tests can import them.

/** A to Z by id, numbers in order (v2 before v10), ignoring case and accents. */
export const byId = (a, b) => a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: "base" });

/**
 * Splits endpoints into the pinned ones (flat, A to Z, whatever folder they are in) and the rest grouped by their folder, each A to Z.
 * Unpinning needs no bookkeeping: the folder is where the file is, so the endpoint simply reappears there.
 * isPinned(id) says whether an endpoint is pinned.
 */
export function layout(endpoints, isPinned) {
  const pinned = endpoints.filter((e) => isPinned(e.id)).sort(byId);
  const byFolder = new Map();
  for (const e of endpoints) {
    if (isPinned(e.id)) continue;
    const f = e.folder ?? "";
    if (!byFolder.has(f)) byFolder.set(f, []);
    byFolder.get(f).push(e);
  }
  for (const list of byFolder.values()) list.sort(byId);
  return { pinned, byFolder };
}

/** Folder paths directly under `parent`, A to Z. */
export function childFolders(all, parent) {
  const parentOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  return [...all].filter((x) => parentOf(x) === parent).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}
