import { el, store } from "./dom.js";

/**
 * The handle on the left panel's right edge. Drag it, or focus it and use the arrow keys; double-click or Home puts the default back.
 * The width is saved with the appearance (prefs.js), so it survives a change of port. The CSS also caps it (45% of the window, less with
 * the Watch panel docked), so a width saved on a wide screen never squeezes the page on a smaller one.
 */
const MIN = 220, MAX = 600, DEFAULT = 300;

export function buildSideResizer(body, side) {
  const grip = el("div", { class: "side-grip", role: "separator", tabindex: "0", "aria-orientation": "vertical", "aria-label": "Width of the left panel",
    "aria-valuemin": String(MIN), "aria-valuemax": String(MAX), title: "Drag to resize the left panel; double-click for the default width" });
  const clamp = (w) => Math.min(MAX, Math.max(MIN, Math.round(w)));
  // The same caps as --side-col in the CSS.
  const limit = () => Math.min(MAX, Math.max(MIN, Math.floor(body.classList.contains("watch-docked") && innerWidth >= 1200 ? innerWidth - 860 : innerWidth * 0.45)));
  const shown = () => Math.round(side.getBoundingClientRect().width);
  function apply(w) {
    if (w === DEFAULT) body.style.removeProperty("--side-w"); else body.style.setProperty("--side-w", w + "px");
    grip.setAttribute("aria-valuenow", String(w));
  }
  function save(w) {
    if (w !== DEFAULT) store.set("sideWidth", w);
    else { try { localStorage.removeItem("apistack.sideWidth"); } catch { /* storage blocked */ } }
  }
  const set = (w) => { const v = Math.min(limit(), clamp(w)); apply(v); save(v); };
  const saved = store.get("sideWidth", DEFAULT);
  apply(typeof saved === "number" ? clamp(saved) : DEFAULT);

  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const x = e.clientX, from = shown();
    let w = from, moved = false;
    grip.setPointerCapture(e.pointerId);
    grip.classList.add("drag"); document.body.classList.add("resizing");
    const move = (ev) => { if (ev.clientX !== x) moved = true; w = Math.min(limit(), clamp(from + ev.clientX - x)); apply(w); };
    const up = () => {
      grip.removeEventListener("pointermove", move); grip.removeEventListener("lostpointercapture", up);
      grip.classList.remove("drag"); document.body.classList.remove("resizing");
      if (moved) save(w);   // a plain click must not overwrite a saved width that the window is currently capping
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("lostpointercapture", up);   // fires after release and after a cancel
  });
  grip.addEventListener("dblclick", () => set(DEFAULT));
  grip.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 50 : 10;
    const to = e.key === "ArrowLeft" ? shown() - step : e.key === "ArrowRight" ? shown() + step : e.key === "Home" ? DEFAULT : e.key === "End" ? MAX : null;
    if (to === null) return;
    e.preventDefault(); set(to);
  });
  body.append(grip);
}
