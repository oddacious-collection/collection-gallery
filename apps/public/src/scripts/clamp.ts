/**
 * Long descriptions in a feed (D-181): the first three lines, then a
 * Show more button that opens the rest in place (Show less closes it).
 *
 * The server marks a feed item's description with `data-clamp` and an id;
 * nothing else. Without JavaScript the class below is never added, so the
 * whole text shows. The button is added only where the text runs past three
 * lines, and is checked again when the width changes (a phone turned
 * sideways, zoom), so a short description looks exactly as before.
 *
 * Screen readers read the whole description either way (line-clamp only
 * clips what is drawn, the usual behaviour); the button's aria-expanded
 * says whether the rest is shown. No animation, no storage.
 */

const CLAMPED = 'is-clamped';
const OPEN = 'is-open';
const buttons = new WeakMap<HTMLElement, HTMLButtonElement>();

const isOpen = (prose: HTMLElement) => prose.classList.contains(OPEN);

/**
 * Collapsed: clamp, then see whether the last line of text ends below the
 * box. If not, the clamp comes off again (the text keeps its usual spacing)
 * and there is no button. A range measures the text itself, so paragraph
 * margins don't count as overflow.
 */
function check(prose: HTMLElement): void {
  const button = buttons.get(prose);
  if (!button || isOpen(prose)) return;
  prose.classList.add(CLAMPED);
  const range = document.createRange();
  range.selectNodeContents(prose);
  const cut = range.getBoundingClientRect().bottom > prose.getBoundingClientRect().bottom + 1;
  prose.classList.toggle(CLAMPED, cut);
  button.hidden = !cut;
}

function setOpen(prose: HTMLElement, open: boolean): void {
  const button = buttons.get(prose);
  if (!button) return;
  prose.classList.toggle(OPEN, open);
  button.setAttribute('aria-expanded', String(open));
  button.textContent = open ? 'Show less' : 'Show more';
  if (!open) {
    check(prose);
    // Closing a long text from below can leave the button above the screen.
    button.scrollIntoView({ block: 'nearest' });
  }
}

const sized = new ResizeObserver((entries) => {
  for (const e of entries) check(e.target as HTMLElement);
});

export function initClamps(root: Document | HTMLElement): void {
  root.querySelectorAll<HTMLElement>('[data-clamp]').forEach((prose) => {
    if (buttons.has(prose) || !prose.id) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'more-toggle';
    button.setAttribute('aria-controls', prose.id);
    button.setAttribute('aria-expanded', 'false');
    button.textContent = 'Show more';
    button.hidden = true;
    prose.insertAdjacentElement('afterend', button);
    buttons.set(prose, button);
    button.addEventListener('click', () => setOpen(prose, !isOpen(prose)));
    // A keyboard visitor tabbing to a link inside the cut-off text, or the
    // browser's find bringing hidden words into view: open the text, so the
    // focus or the match is never out of sight. Some browsers scroll the
    // clipped box itself to show it (scrollTop > 0); that is undone.
    const reveal = (target: EventTarget | null) => {
      if (isOpen(prose) || button.hidden) return;
      const below =
        target instanceof Element &&
        target.getBoundingClientRect().bottom > prose.getBoundingClientRect().bottom + 1;
      if (!below && prose.scrollTop === 0) return;
      prose.scrollTop = 0;
      setOpen(prose, true);
    };
    prose.addEventListener('focusin', (e) => reveal(e.target));
    prose.addEventListener('scroll', () => reveal(null), { passive: true });
    sized.observe(prose);
    check(prose);
  });
}

// A heading font arriving late can rewrap the text.
void document.fonts?.ready.then(() =>
  document.querySelectorAll<HTMLElement>('[data-clamp]').forEach(check),
);
