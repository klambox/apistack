import type { Endpoint, LoadedWorkspace } from "./types.js";

export interface Hit {
  collection: string;
  endpoint: Endpoint;
  score: number;
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\u0111/g, "d");

function tokens(s: string): string[] {
  return fold(s).split(/[^a-z0-9]+/).filter(Boolean);
}

/** Small in-memory ranking. A derived index can replace it later without changing callers. */
export function search(ws: LoadedWorkspace, query: string, limit = 10): Hit[] {
  const q = tokens(query);
  if (!q.length) return [];
  const hits: Hit[] = [];
  for (const c of ws.collections) {
    for (const e of c.endpoints) {
      const fields: [string, number][] = [
        [e.id, 4],
        [e.path, 3],
        [e.summary ?? "", 3],
        [(e.tags ?? []).join(" "), 2],
        [e.method, 1],
        [e.description ?? "", 1],
        [e.notes ?? "", 1],
      ];
      let score = 0;
      for (const t of q) {
        let matched = false;
        for (const [text, w] of fields) {
          if (fold(text).includes(t)) {
            score += w;
            matched = true;
          }
        }
        if (!matched) {
          score = 0;
          break; // every query word must match somewhere
        }
      }
      if (score > 0) hits.push({ collection: c.meta.name, endpoint: e, score });
    }
  }
  return hits.sort((a, b) => b.score - a.score || a.endpoint.id.localeCompare(b.endpoint.id)).slice(0, limit);
}
