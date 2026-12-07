import { el } from "./dom.js";

// The name beside the mark, drawn two ways; CSS shows one per skin. The neon skin gets tube letters (one stroke, round caps, like
// the pills of the mark). They are paths, not a font, so they look the same on every system. Units: baseline 13, x-height top 5.
const GLYPHS = {
  a: [8, "M4 5a4 4 0 1 1 0 8a4 4 0 1 1 0-8zM8 5V13"], p: [8, "M4 5a4 4 0 1 1 0 8a4 4 0 1 1 0-8zM0 5V17"], i: [0, "M0 5V13M0 1.8h.01"],
  s: [6, "M5.6 6C5 5.3 4.1 5 3 5C1.5 5 .4 5.8 .4 7S1.5 8.7 3 9S5.7 9.8 5.7 11S4.5 13 3 13C1.7 13 .6 12.6 0 11.8"],
  t: [5, "M1.5 2V10.4C1.5 12 2.5 13 4 13H4.8M0 5H4.6"], c: [6.8, "M6.83 6.17A4 4 0 1 0 6.83 11.83"], k: [6, "M0 1.5V13M5.5 5L0 10M2.2 8L6 13"],
};
// Space between neighbours, set by eye: round letters sit closer than two straight stems or the word looks loose.
const GAPS = { ap: 2.7, pi: 2.8, is: 2.6, st: 1.7, ta: 1.9, ac: 2.7, ck: 2.3 };
const NS = "http://www.w3.org/2000/svg";
const SCALE = 1.15;   // fixed like the mark: it is a logo, so the text size setting does not move it

function tubes(word, lit) {
  const svg = document.createElementNS(NS, "svg");
  let x = 0;
  [...word].forEach((ch, i) => {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", GLYPHS[ch][1]); path.setAttribute("transform", `translate(${x.toFixed(2)} 0)`);
    if (i < lit) path.setAttribute("class", "lit");
    svg.append(path);
    x += GLYPHS[ch][0] + (GAPS[ch + word[i + 1]] ?? 0);
  });
  const width = x + 1.6;
  svg.setAttribute("viewBox", `-.8 0 ${width.toFixed(2)} 18`); svg.setAttribute("width", (width * SCALE).toFixed(1)); svg.setAttribute("height", (18 * SCALE).toFixed(1));
  svg.setAttribute("class", "wm-tubes"); svg.setAttribute("aria-hidden", "true");
  return svg;
}

export const wordmark = () => el("span", { class: "brand-name", "aria-hidden": "true" },
  el("span", { class: "wm-text" }, el("b", {}, "api"), el("span", {}, "stack")), tubes("apistack", 3));
