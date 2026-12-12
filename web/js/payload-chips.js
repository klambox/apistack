/**
 * The rules for the chip list that need no page: how many are drawn, and where an arrow key goes. Pure, so they are tested without a
 * browser.
 */
export const PAGE = 300;   // chips drawn at a time; "Load more" adds as many again

/** The limit that has the chip at `index` drawn: the selected one is never left behind "Load more". */
export const pageLimit = (limit, index) => (index < limit ? limit : Math.ceil((index + 1) / PAGE) * PAGE);

/**
 * Where an arrow goes from chip `from`, among chips in reading order given by their boxes: the index, or null when there is nothing
 * that way. Left and right follow the order, so they run on into the next row; up and down take the nearest chip of the next row.
 */
export function neighbour(boxes, from, key) {
  if (!boxes[from]) return null;
  if (key === "ArrowLeft") return from > 0 ? from - 1 : null;
  if (key === "ArrowRight") return from < boxes.length - 1 ? from + 1 : null;
  const me = boxes[from], down = key === "ArrowDown";
  const other = boxes.map((b, i) => ({ i, dy: (b.top - me.top) * (down ? 1 : -1), dx: Math.abs(b.left + b.width / 2 - (me.left + me.width / 2)), top: b.top }))
    .filter((b) => b.dy > me.height / 2);
  if (!other.length) return null;
  const row = Math.min(...other.map((b) => b.dy));
  return other.filter((b) => b.dy < row + me.height / 2).sort((a, b) => a.dx - b.dx)[0].i;
}
