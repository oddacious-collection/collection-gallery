/**
 * The Suggest tags button (components/SuggestTags.astro), in the item editor
 * and the review queue. Sends the form's current title and description (so
 * unsaved edits count) and the "Include photo" choice (ticked by default when
 * the item has a photo); shows the answer as chips. A tag chip adds the tag
 * to the Tags box, a category chip ticks the category; both mark the form
 * unsaved like typing does, and nothing is saved until the owner saves. A tag
 * that doesn't exist yet says "new tag" on its chip, one in the trash
 * "restores from trash", in text a screen reader reads as part of the button.
 * Chips the form already has are left out. Built with
 * textContent only (Trusted Types, no inline styles).
 */
const CSRF = { 'x-cg-request': '1' };
/** Must match SUGGEST_DESCRIPTION_MAX and TITLE_MAX (packages/core). */
const DESCRIPTION_MAX = 5000;
const TITLE_MAX = 200;
const UNAVAILABLE = 'Suggestions aren’t available right now. Everything else works as usual.';

interface Answer {
  available?: boolean;
  tags?: unknown;
  categories?: unknown;
  photo?: unknown;
}

type TagState = 'existing' | 'new' | 'restore';
/** The words on a chip after the tag's name. */
const MARK: Record<TagState, string> = {
  existing: '',
  new: 'new tag',
  restore: 'restores from trash',
};

const tagsOf = (v: unknown): Array<{ name: string; state: TagState }> =>
  Array.isArray(v)
    ? v.flatMap((t: unknown) => {
        const o = t as { name?: unknown; state?: unknown } | null;
        return o &&
          typeof o.name === 'string' &&
          typeof o.state === 'string' &&
          Object.hasOwn(MARK, o.state)
          ? [{ name: o.name, state: o.state as TagState }]
          : [];
      })
    : [];

const categoriesOf = (v: unknown): Array<{ id: string; path: string }> =>
  Array.isArray(v)
    ? v.flatMap((c: unknown) => {
        const o = c as { id?: unknown; path?: unknown } | null;
        return o && typeof o.id === 'string' && typeof o.path === 'string'
          ? [{ id: o.id, path: o.path }]
          : [];
      })
    : [];

const field = <T extends Element>(selector: string) => document.querySelector<T>(selector);

/** The category's checkbox on this page (null if it isn't here). */
const categoryBox = (id: string) =>
  Array.from(document.querySelectorAll<HTMLInputElement>('input[name="categoryIds"]')).find(
    (b) => b.value === id,
  ) ?? null;

function tagList(input: HTMLInputElement): string[] {
  return input.value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function attach(box: HTMLElement): void {
  const itemId = box.dataset['suggest'] ?? '';
  const run = box.querySelector<HTMLButtonElement>('[data-suggest-run]');
  const photo = box.querySelector<HTMLInputElement>('[data-suggest-photo]');
  const message = box.querySelector<HTMLElement>('[data-suggest-message]');
  const chips = box.querySelector<HTMLElement>('[data-suggest-chips]');
  if (!itemId || !run || !message || !chips) return;
  const tagsInput = () => field<HTMLInputElement>('input[name="tags"]');
  const say = (text: string, ok = true) => {
    message.textContent = text;
    message.classList.toggle('error', !ok);
  };

  const chip = (label: string, onClick: () => void, mark = '') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'small';
    b.textContent = `+ ${label}`;
    if (mark) {
      // Visible, and part of the button's name for a screen reader.
      b.append(' ');
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = mark;
      b.appendChild(badge);
    }
    b.addEventListener('click', () => {
      onClick();
      b.hidden = true;
    });
    return b;
  };
  const row = (label: string, buttons: HTMLButtonElement[]) => {
    if (buttons.length === 0) return;
    const div = document.createElement('div');
    div.className = 'suggestions';
    const span = document.createElement('span');
    span.className = 'hint';
    span.textContent = label;
    div.appendChild(span);
    for (const b of buttons) div.appendChild(b);
    chips.appendChild(div);
  };

  const show = (answer: Answer) => {
    chips.replaceChildren();
    const input = tagsInput();
    const have = new Set((input ? tagList(input) : []).map((t) => t.toLowerCase()));
    const tags = tagsOf(answer.tags).filter((t) => !have.has(t.name.toLowerCase()));
    const cats = categoriesOf(answer.categories).filter((c) => {
      const b = categoryBox(c.id);
      return b !== null && !b.checked;
    });
    row(
      'Tags:',
      tags.map(({ name, state }) =>
        chip(
          name,
          () => {
            const target = tagsInput();
            if (!target) return;
            const list = tagList(target);
            if (!list.some((t) => t.toLowerCase() === name.toLowerCase())) list.push(name);
            target.value = list.join(', ');
            // Marks the form unsaved and redraws the other tag hints, like typing.
            target.dispatchEvent(new Event('input', { bubbles: true }));
          },
          MARK[state],
        ),
      ),
    );
    row(
      'Categories:',
      cats.map((c) =>
        chip(c.path, () => {
          const b = categoryBox(c.id);
          if (!b || b.checked) return;
          b.checked = true;
          b.dispatchEvent(new Event('change', { bubbles: true }));
        }),
      ),
    );
    if (tags.length + cats.length === 0) {
      say('No new suggestions for this item.');
    } else {
      say(
        `Click a suggestion to add it; nothing is saved until you save.${answer.photo === true ? ' (The photo was included.)' : ''}`,
      );
    }
  };

  run.addEventListener('click', () => {
    const title = field<HTMLInputElement>('input[name="title"]')?.value ?? '';
    const description = field<HTMLTextAreaElement>('textarea[name="description"]')?.value ?? '';
    run.disabled = true;
    box.setAttribute('aria-busy', 'true');
    chips.replaceChildren();
    say('Asking… (a few seconds)');
    void (async () => {
      try {
        const res = await fetch(`/api/items/${encodeURIComponent(itemId)}/suggest`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { ...CSRF, 'content-type': 'application/json' },
          body: JSON.stringify({
            title: title.slice(0, TITLE_MAX),
            description: description.slice(0, DESCRIPTION_MAX),
            includePhoto: photo?.checked === true && photo.getAttribute('aria-disabled') !== 'true',
          }),
        });
        if (res.status === 403) {
          say('Your session has expired. Reload the page to sign in again.', false);
          return;
        }
        const data = (await res.json().catch(() => ({}))) as Answer;
        if (!res.ok || data.available !== true) {
          say(UNAVAILABLE, false);
          return;
        }
        show(data);
      } catch {
        say(UNAVAILABLE, false);
      } finally {
        run.disabled = false;
        box.removeAttribute('aria-busy');
      }
    })();
  });
}

for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-suggest]'))) attach(el);
