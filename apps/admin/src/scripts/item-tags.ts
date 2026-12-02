/**
 * The item editor's Tags box (D-90): while typing, existing tags that match
 * the word being typed are offered as buttons; a tag that would be new but
 * looks like an existing one (meteorite / meteorites, one letter off) gets a
 * "Did you mean…?" button. Clicking one only changes the box; Save tags saves.
 * Elements are built with textContent (Trusted Types, no inline styles).
 */
const input = document.querySelector('input[data-known-tags]') as HTMLInputElement | null;
const hints = document.querySelector('[data-tag-hints]') as HTMLElement | null;

/** The server matches tags by their address (slug), so compare those. */
const key = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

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

if (input && hints) {
  let known: string[] = [];
  try {
    known = JSON.parse(input.dataset['knownTags'] ?? '[]') as string[];
  } catch {
    known = [];
  }
  const knownKeys = new Set(known.map(key));
  const tokens = () => input.value.split(',').map((s) => s.trim());

  const setTokens = (list: string[]) => {
    input.value = list.filter(Boolean).join(', ');
    // Marks the Tags section unsaved, like typing does.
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

    // 1. Existing tags matching the word being typed.
    let offered = false;
    if (lastKey && !knownKeys.has(lastKey)) {
      const matches = known
        .filter((t) => !chosen.has(key(t)) && key(t).includes(lastKey))
        // Tags that start with what's typed come first.
        .sort((x, y) => Number(!key(x).startsWith(lastKey)) - Number(!key(y).startsWith(lastKey)))
        .slice(0, 6);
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
