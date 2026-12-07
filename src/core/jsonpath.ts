/**
 * Minimal JSONPath: $.a.b, $.a[0].b, $['a-b']. Enough to extract tokens and ids.
 * Deliberately small: filters and wildcards are not supported, and an unsupported path throws
 * instead of silently returning nothing.
 */
export function jsonPath(data: unknown, path: string): unknown {
  if (!path.startsWith("$")) throw new Error(`Unsupported path "${path}": must start with $`);
  const re = /\.([A-Za-z0-9_-]+)|\[(\d+)\]|\['([^']+)'\]/y;
  let i = 1;
  let cur: unknown = data;
  while (i < path.length) {
    re.lastIndex = i;
    const m = re.exec(path);
    if (!m) throw new Error(`Unsupported path "${path}" near position ${i}`);
    i = re.lastIndex;
    const key = m[1] ?? m[3];
    if (cur === null || typeof cur !== "object") return undefined;
    if (key !== undefined) cur = (cur as Record<string, unknown>)[key];
    else cur = (cur as unknown[])[Number(m[2])];
  }
  return cur;
}
