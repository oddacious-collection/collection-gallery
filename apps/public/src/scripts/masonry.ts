/**
 * Masonry that reads left to right (PUB-02, D-81) where the browser has no
 * native CSS grid lanes (Safari 26.4+ has them; Chrome and Firefox don't yet,
 * Dec 2026). Without this script the list stays as plain CSS columns.
 *
 * The list becomes a grid with 8 px rows, and each card spans as many rows
 * as its own height (plus the gap) needs, as a data-span attribute that the
 * stylesheet turns into a grid span. Covers have explicit width and
 * height, so a card's height is known before its image loads and nothing
 * jumps; the spans are recomputed when the list's width changes.
 *
 * No style attributes at all (the e2e page check requires none), no storage,
 * no cookies.
 */
const ROW = 8;
const MAX_SPAN = 128;
const GAP = 16;

function layout(list: HTMLElement): void {
  for (const li of Array.from(list.children)) {
    if (!(li instanceof HTMLElement)) continue;
    const card = li.firstElementChild;
    if (!(card instanceof HTMLElement)) continue;
    const height = card.getBoundingClientRect().height;
    const span = Math.min(MAX_SPAN, Math.max(1, Math.ceil((height + GAP) / ROW)));
    li.dataset['span'] = String(span);
  }
}

const lists = Array.from(document.querySelectorAll('[data-masonry]')).filter(
  (el): el is HTMLElement => el instanceof HTMLElement,
);
if (lists.length > 0 && !CSS.supports('display', 'grid-lanes')) {
  for (const list of lists) {
    list.classList.add('masonry-js');
    layout(list);
    let width = list.clientWidth;
    new ResizeObserver(() => {
      if (list.clientWidth === width) return;
      width = list.clientWidth;
      layout(list);
    }).observe(list);
  }
}
