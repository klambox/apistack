import { el } from "./dom.js";
import { createEditor } from "./editor.js";

/**
 * Every read-only JSON on the page goes through here (a documented response, an example, the body in an approval), so they look and behave like
 * the Payload editor: the same colours, fold gutter, find and copy. The text is shown as given. Nothing is reformatted or linted.
 */
export function jsonViewer(value, { max = 320 } = {}) {
  const wrap = el("div", { class: "sec" });
  createEditor(wrap, { doc: typeof value === "string" ? value : JSON.stringify(value, null, 2), readOnly: true, json: "auto", maxHeight: max });
  return wrap;
}
