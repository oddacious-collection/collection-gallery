/**
 * The category picker shows what a tick implies (Train 1 lane A). An item is
 * also listed in every parent of its categories, so:
 * - an unticked category above a ticked one shows a greyed "✓ via Pallasites";
 * - a ticked category with a ticked category below it shows a gentle note,
 *   with a button to untick it (ticking both changes nothing for visitors).
 * Nothing is unticked automatically. Works on any nested list of
 * `categoryIds` checkboxes (`CategoryChecks.astro`, and boxes the item
 * editor's "+ New category" adds later). The hints are tied to their
 * checkbox with `aria-describedby`, and a change a tick makes is announced
 * in a polite status line. DOM is built with createElement/textContent only
 * (Trusted Types).
 */

const BOX = 'input[type="checkbox"][name="categoryIds"]';
let ids = 0;

/** The checkbox of this list entry itself (not one of its subcategories'). */
function ownBox(li: Element): HTMLInputElement | null {
  for (const child of Array.from(li.children)) {
    if (child instanceof HTMLLabelElement) {
      const box = child.querySelector<HTMLInputElement>(BOX);
      if (box) return box;
    }
  }
  return null;
}

function nameOf(box: HTMLInputElement): string {
  return box.closest('label')?.textContent?.trim() ?? '';
}

/** Ticked categories anywhere below this entry, nearest first. */
function tickedBelow(li: Element): HTMLInputElement[] {
  return Array.from(li.querySelectorAll<HTMLInputElement>(`:scope ul ${BOX}`)).filter(
    (b) => b.checked,
  );
}

/** Ticked categories above this entry. */
function tickedAbove(li: Element): HTMLInputElement[] {
  const out: HTMLInputElement[] = [];
  for (let p = li.parentElement?.closest('li'); p; p = p.parentElement?.closest('li')) {
    const box = ownBox(p);
    if (box?.checked) out.push(box);
  }
  return out;
}

/** "Pallasites", "Pallasites and Irons", "Pallasites, Irons and 2 more". */
function names(boxes: HTMLInputElement[]): string {
  const list = boxes.map(nameOf);
  if (list.length <= 2) return list.join(' and ');
  return `${list.slice(0, 2).join(', ')} and ${list.length - 2} more`;
}

/** The hint element of an entry, made on first use and tied to its checkbox. */
function hintFor(li: Element, box: HTMLInputElement): HTMLElement {
  let hint = Array.from(li.children).find(
    (c): c is HTMLElement => c instanceof HTMLElement && c.dataset['categoryVia'] !== undefined,
  );
  if (!hint) {
    // A line under the name (the label is a flex row).
    hint = document.createElement('p');
    hint.dataset['categoryVia'] = '';
    hint.id = `category-via-${++ids}`;
    hint.className = 'hint category-via';
    hint.hidden = true;
    const label = box.closest('label');
    label?.parentNode?.insertBefore(hint, label.nextSibling);
    const described = (box.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
    box.setAttribute('aria-describedby', [...described, hint.id].join(' '));
  }
  return hint;
}

/** Redraws every entry's hint; returns the notes now shown (for announcing). */
function draw(root: Element): Map<string, string> {
  const notes = new Map<string, string>();
  for (const li of Array.from(root.querySelectorAll('li'))) {
    const box = ownBox(li);
    if (!box) continue;
    const below = tickedBelow(li);
    const existing = Array.from(li.children).find(
      (c): c is HTMLElement => c instanceof HTMLElement && c.dataset['categoryVia'] !== undefined,
    );
    if (below.length === 0) {
      if (existing) {
        existing.hidden = true;
        existing.replaceChildren();
      }
      continue;
    }
    const hint = hintFor(li, box);
    hint.hidden = false;
    hint.replaceChildren();
    if (!box.checked) {
      const tick = document.createElement('span');
      tick.setAttribute('aria-hidden', 'true');
      tick.textContent = '✓ ';
      const said = document.createElement('span');
      said.className = 'visually-hidden';
      said.textContent = 'Included ';
      hint.appendChild(tick);
      hint.appendChild(said);
      hint.appendChild(document.createTextNode(`via ${names(below)}`));
      continue;
    }
    const text = `Already included via ${names(below)}, so this tick isn't needed.`;
    notes.set(box.value, `${nameOf(box)}: ${text}`);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'small';
    button.dataset['categoryUntick'] = box.value;
    button.textContent = `Untick ${nameOf(box)}`;
    hint.appendChild(document.createTextNode(`${text} `));
    hint.appendChild(button);
  }
  return notes;
}

function init(root: HTMLElement): void {
  if (root.dataset['categoryChecksReady'] !== undefined) return;
  root.dataset['categoryChecksReady'] = '';
  const status = document.createElement('p');
  status.className = 'visually-hidden';
  status.setAttribute('role', 'status');
  root.parentNode?.insertBefore(status, root.nextSibling);
  let shown = draw(root);

  const redraw = (changed: HTMLInputElement | null) => {
    const before = shown;
    shown = draw(root);
    if (!changed) return;
    const fresh = [...shown].filter(([id]) => !before.has(id)).map(([, note]) => note);
    const li = changed.closest('li');
    const parents: HTMLInputElement[] = [];
    for (let p = li?.parentElement?.closest('li'); p; p = p.parentElement?.closest('li')) {
      const box = ownBox(p);
      if (box && !box.checked) parents.push(box);
    }
    const said: string[] = [];
    if (changed.checked && parents.length > 0 && li && tickedAbove(li).length === 0) {
      said.push(`${nameOf(changed)} ticked; the item also shows in ${names(parents)}.`);
    }
    said.push(...fresh);
    status.textContent = said.join(' ');
  };

  root.addEventListener('change', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.matches(BOX)) redraw(target);
  });
  root.addEventListener('click', (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>(
      'button[data-category-untick]',
    );
    if (!button) return;
    const box = Array.from(root.querySelectorAll<HTMLInputElement>(BOX)).find(
      (b) => b.value === button.dataset['categoryUntick'],
    );
    if (!box) return;
    box.checked = false;
    // As if unticked by hand: the form is marked unsaved, tag suggestions follow.
    box.dispatchEvent(new Event('change', { bubbles: true }));
    box.focus();
    status.textContent = `${nameOf(box)} unticked; the item still shows there through its subcategories.`;
  });
  // Boxes added later (the item editor's "+ New category") are drawn too.
  // Only new checkboxes count: the hints drawn here must not redraw (a loop).
  new MutationObserver((records) => {
    const added = records.some((r) =>
      Array.from(r.addedNodes).some(
        (n) => n instanceof Element && (n.matches(BOX) || n.querySelector(BOX) !== null),
      ),
    );
    if (added) shown = draw(root);
  }).observe(root, { childList: true, subtree: true });
}

/** Every outermost list of category checkboxes on the page. */
function roots(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-category-checks], [data-category-root]'),
  ).filter((el) => !el.parentElement?.closest('[data-category-checks], [data-category-root]'));
}

roots().forEach(init);
