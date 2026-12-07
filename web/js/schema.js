import { el, api, toast } from "./dom.js";

/** What real runs taught us, next to what is declared. Nothing here rewrites the declared schema until you promote it. */
export async function renderSchema(inner, { collection, ep, ctx, reloadPage }) {
  const view = await api(`/api/ui/observed?collection=${encodeURIComponent(collection)}&id=${encodeURIComponent(ep.id)}`).catch((e) => ({ error: e.message }));
  if (view.error) { inner.append(el("div", { class: "empty" }, view.error)); return; }
  // Integer-like keys (status codes) sort first in a JS object, so put the request body back in front.
  const keys = Object.keys(view.parts).sort((a, b) => (a === "request" ? -1 : b === "request" ? 1 : a.localeCompare(b)));
  inner.append(el("div", { class: "row" }, el("span", { class: "chip" }, `${view.runs.total} run(s), ${view.runs.by_ai} by the agent`)));
  if (!keys.length) { inner.append(el("div", { class: "empty" }, "Nothing learned yet. Run this endpoint from Request and Try (or let the agent run it) and the shape of its requests and responses shows up here.")); return; }
  let active = keys.includes("request") ? "request" : keys[0];
  const holder = el("div", { class: "sec" });
  const draw = () => {
    const p = view.parts[active];
    const missing = p.fields.filter((f) => f.declared === "missing" || f.declared === "type").length;
    const undeclared = p.declared === false;
    const promote = async (paths) => {
      try { const r = await api("/api/ui/observed/promote", { collection, id: ep.id, part: active, paths }); toast(`Promoted ${r.promoted} item(s) into the declared schema`, "ok"); await reloadPage(); }
      catch (e) { toast(e.message, "fail"); }
    };
    holder.replaceChildren(
      el("div", { class: "row" }, ...keys.map((k) => el("button", { type: "button", class: "chip" + (k === "request" ? "" : k.startsWith("2") ? " ok" : k.startsWith("5") ? " fail" : " warn"), "aria-pressed": String(k === active), onclick: () => { active = k; draw(); } }, k === "request" ? "Request body" : "Response " + k)),
        el("span", { class: "hint grow" }, `Learned from ${p.runs} run(s). Required means present every time so far. Production runs teach types only.`)),
      el("div", { class: "row" },
        undeclared ? el("span", { class: "chip warn" }, "Nothing declared for this part yet") : missing ? el("span", { class: "chip warn" }, `${missing} field(s) not in the declared schema yet`) : el("span", { class: "chip ok" }, "Matches the declared schema"),
        el("span", { class: "grow" }),
        p.diffs ? el("button", { type: "button", class: "primary", onclick: () => promote("all") }, `Promote all ${missing} field(s)`) : null),
      el("div", { class: "box scroll", style: "padding:0;max-height:520px" }, el("table", { class: "t" },
        el("thead", {}, el("tr", {}, ...["Field", "Types seen", "In runs", "Required", "Format", "Sample", "Declared", ""].map((h) => el("th", {}, h)))),
        el("tbody", {}, ...p.fields.map((f) => el("tr", {},
          el("td", { class: "mono" }, f.path), el("td", { class: "mono" }, f.types.join(" | ")), el("td", { class: "n" }, `${f.seen} of ${f.of}`), el("td", {}, f.required ? "yes" : "no"),
          el("td", { class: "muted" }, f.format ?? ""), el("td", { class: "mono muted" }, f.sample === undefined ? "" : String(f.sample)),
          el("td", {}, f.declared === "ok" ? el("span", { class: "chip ok" }, "ok") : f.declared === "undeclared" ? el("span", { class: "chip" }, "none") : el("span", { class: "chip warn" }, f.declared === "type" ? "type differs" : "missing")),
          el("td", {}, f.declared === "missing" || f.declared === "type" ? el("button", { type: "button", onclick: () => promote([f.promote_path ?? f.path]) }, "Promote") : null)))))));
  };
  draw();
  inner.append(holder);
}
