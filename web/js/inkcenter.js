/**
 * Fonts do not sit in the middle of their line: Segoe UI on Windows puts capitals about 0.06em low, others less or not at all, so a
 * centred line in a pill still looks off. This measures the UI font of this machine and tells the CSS how far, as --ink-low (in em,
 * positive = low). No number written in the CSS would suit every platform.
 */
export function inkOffset(m) {
  const low = (m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 - m.actualBoundingBoxAscent / 2;
  return Number.isFinite(low) ? Math.max(-0.12, Math.min(0.12, low / 100)) : 0;   // measured at 100px
}
export function centerInk() {
  try {
    const root = document.documentElement;
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = "100px " + getComputedStyle(root).getPropertyValue("--font-ui");
    root.style.setProperty("--ink-low", inkOffset(ctx.measureText("H")).toFixed(3));
  } catch { /* no canvas: pills keep even padding */ }
}
