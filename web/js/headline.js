/**
 * Keeps the two lines of the left panel's head level with the lines beside it: under the collection bar and under the endpoint header. The
 * heights come from text, so they change with the text size, the platform's fonts and a header that wraps; a number written in the CSS would only fit one of those.
 */
export function alignHeadLine(side, main) {
  // The header's left block takes the panel's width, so it follows a resize.
  const top = document.querySelector("header.top");
  if (top) new ResizeObserver(() => { const w = side.getBoundingClientRect().width; if (w) top.style.setProperty("--head-side", w + "px"); }).observe(side);
  const narrow = matchMedia("(max-width:820px)");   // the panel is a drawer there: nothing to line up with
  let queued = false;
  const watched = new WeakSet();
  const ro = new ResizeObserver(() => queue());
  function sync() {
    queued = false;
    const head = side.querySelector(".side-head"), bar = main.querySelector(".bar"), ep = main.querySelector(".ep-head");
    if (!head) return;
    for (const e of [bar, ep]) if (e && !watched.has(e)) { watched.add(e); ro.observe(e); }   // both are rebuilt with each page
    const [first, second] = head.children;
    first.style.height = second.style.height = "";
    if (!bar || !ep || narrow.matches || !ep.offsetHeight) return;
    // Each row follows its neighbour only if that is close to its own size: no giant row when the page header wraps over several lines.
    const level = (row, bottom) => {
      const h = bottom - row.getBoundingClientRect().top;
      if (h >= row.offsetHeight - 8 && h <= row.offsetHeight + 90) row.style.height = h + "px";
    };
    level(first, bar.getBoundingClientRect().bottom);
    level(second, ep.getBoundingClientRect().bottom - (head.offsetHeight - head.clientHeight));   // the head's own line sits below the row
  }
  function queue() { if (!queued) { queued = true; requestAnimationFrame(sync); } }
  ro.observe(main);
  new MutationObserver(queue).observe(main, { childList: true, subtree: true });
  narrow.addEventListener("change", queue);
  addEventListener("resize", queue);
  queue();
}
