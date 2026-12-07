import { el } from "./dom.js";

// A small, safe reader for the Markdown an AI writes. Everything becomes DOM text nodes: no HTML from the file is ever parsed,
// no links or images are made, and anything not understood is shown as the characters it is.

/** `code` and **bold** inside one line. */
export const inline = (text) => text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).filter(Boolean).map((p) =>
  p.length > 2 && p.startsWith("`") && p.endsWith("`") ? el("code", {}, p.slice(1, -1))
    : p.length > 4 && p.startsWith("**") && p.endsWith("**") ? el("b", {}, p.slice(2, -2))
      : p);

/** Headings, ordered and unordered lists, fenced code and paragraphs. */
export function markdown(source) {
  const out = el("div", { class: "md" });
  const lines = String(source).replace(/\r\n?/g, "\n").split("\n");
  let list = null, para = [];
  const flush = () => { if (para.length) out.append(el("p", {}, ...inline(para.join(" ")))); para = []; list = null; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      flush();
      const code = [];
      while (++i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i]);
      out.append(el("pre", {}, el("code", {}, code.join("\n"))));
      continue;
    }
    const head = line.match(/^(#{1,6})\s+(.*)$/);
    if (head) { flush(); out.append(el(head[1].length <= 2 ? "h3" : "h4", {}, ...inline(head[2]))); continue; }
    const item = line.match(/^\s*(?:([-*+])|\d{1,3}[.)])\s+(.*)$/);
    if (item) {
      const tag = item[1] ? "ul" : "ol";
      if (para.length) flush();
      if (!list || list.tagName.toLowerCase() !== tag) { list = el(tag, {}); out.append(list); }
      list.append(el("li", {}, ...inline(item[2])));
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    if (list && /^\s+/.test(line)) { list.lastElementChild.append(" ", ...inline(line.trim())); continue; }
    list = null;
    para.push(line.trim());
  }
  flush();
  return out;
}
