/**
 * Tag boxes (D-90, D-92): the item editor's Tags box and a category's
 * suggested tags. Each is an input
 * with `data-known-tags` (the existing tag names, JSON) whose
 * `aria-describedby` names the element that holds its hint buttons.
 *
 * - While typing, existing tags matching the word being typed are offered.
 * - A tag that would be new but looks like an existing one (meteorite /
 *   meteorites, one letter off) gets a "Did you mean…?" button.
 *
 * Every list is A–Z (D-92). Clicking only changes the box: the form's own
 * Save button saves. Built with textContent (Trusted Types, no inline styles).
 */

/** The server matches tags by their address (slug), so compare those. */
const key = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** The tag order (D-92), same options as packages/core/src/tag-order.ts. */
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const az = (list: string[]) =>
  [...list].sort((a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0));

/** Edit distance, stopping early once it passes 1. */
function withinOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** "meteorite" vs "meteorites", "box" vs "boxes", or one typo apart. */
export function nearTag(typed: string, known: string): boolean {
  const a = key(typed);
  const b = key(known);
  if (!a || !b || a === b) return false;
  if (a === `${b}es` || b === `${a}es`) return true;
  return Math.min(a.length, b.length) >= 4 && withinOne(a, b);
}

const parseList = (raw: string | undefined): string[] => {
  try {
    const v = JSON.parse(raw ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

function attach(input: HTMLInputElement, hints: HTMLElement): void {
  const known = az(parseList(input.dataset['knownTags']));
  const knownKeys = new Set(known.map(key));
  const tokens = () => input.value.split(',').map((s) => s.trim());

  const setTokens = (list: string[]) => {
    input.value = list.filter(Boolean).join(', ');
    // Marks the section unsaved, like typing does.
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  };

  const button = (label: string, onClick: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'small';
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  };

  /** One row of hints: a short label, then its buttons. */
  const row = (text: string, buttons: HTMLButtonElement[]) => {
    const div = document.createElement('div');
    div.className = 'suggestions';
    const label = document.createElement('span');
    label.className = 'hint';
    label.textContent = text;
    div.appendChild(label);
    for (const b of buttons) div.appendChild(b);
    hints.appendChild(div);
  };

  const render = () => {
    hints.replaceChildren();
    const list = tokens();
    const chosen = new Set(list.map(key));
    const last = list[list.length - 1] ?? '';
    const lastKey = key(last);

    // 1. Existing tags matching the word being typed: those starting with it
    //    are picked first, then the 8 picked are shown A–Z.
    let offered = false;
    if (lastKey && !knownKeys.has(lastKey)) {
      const starts = known.filter((t) => !chosen.has(key(t)) && key(t).startsWith(lastKey));
      const inside = known.filter(
        (t) => !chosen.has(key(t)) && !key(t).startsWith(lastKey) && key(t).includes(lastKey),
      );
      const matches = az([...starts, ...inside].slice(0, 8));
      if (matches.length > 0) {
        offered = true;
        row(
          'Existing tags:',
          matches.map((m) => button(m, () => setTokens([...list.slice(0, -1), m, '']))),
        );
      }
    }

    // 2. New tags that look like existing ones.
    list.forEach((typed, index) => {
      const k = key(typed);
      if (!k || knownKeys.has(k)) return;
      if (offered && index === list.length - 1) return; // already offered above
      const near = known.find((t) => !chosen.has(key(t)) && nearTag(typed, t));
      if (!near) return;
      row(`“${typed}” would be a new tag. Did you mean:`, [
        button(near, () => {
          const next = [...list];
          next[index] = near;
          setTokens(next);
        }),
      ]);
    });
  };

  input.addEventListener('input', render);
  input.addEventListener('focus', render);
}

for (const el of Array.from(document.querySelectorAll('input[data-known-tags]'))) {
  const input = el as HTMLInputElement;
  const hints = document.getElementById(input.getAttribute('aria-describedby') ?? '');
  if (hints) attach(input, hints);
}
