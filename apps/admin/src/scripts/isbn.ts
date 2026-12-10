/**
 * The item editor's book lookup (ADM-14): by ISBN, or, for a book without
 * one, a search by title and author or Library of Congress number (Train 5)
 * that shows a few candidates to pick from. Both ask the admin Worker (which
 * asks Open Library), show what was found as ticked, editable choices (Open
 * Library is sometimes wrong, e.g. the author), and fill in only what the
 * owner keeps ticked, as corrected. Nothing is filled until the owner presses
 * Fill in. Built with DOM calls and textContent only (Trusted Types; the text
 * comes from another site).
 */

const CSRF_HEADER = 'x-cg-request';

interface Found {
  isbn: string;
  title: string;
  authors: string[];
  publisher: string;
  year: string;
}
interface Home {
  id: string;
  name: string;
}
interface Candidate {
  url: string;
  title: string;
  authors: string[];
  firstYear: string;
  publishers: string[];
  editions: number;
}
type Key = 'title' | 'authors' | 'publisher' | 'year' | 'isbn';
interface Choice {
  key: Key;
  label: string;
  value: string | string[];
  hint?: string;
}

const REASON: Record<string, string> = {
  not_an_isbn: "That isn't a valid ISBN: check the digits (10 or 13, the last may be X).",
  lookup_failed:
    "Open Library couldn't be reached or gave an answer I can't use. Try again later, or type the details yourself.",
  not_items_category: 'Choose one of this item’s categories; reload the page if they changed.',
  not_an_lccn:
    "That isn't a Library of Congress number: it looks like 63-16185 or 63016185 (sometimes with letters first).",
  search_needs_title: 'Type a title (or a Library of Congress number) first.',
};

async function post(
  url: string,
  body: unknown,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', [CSRF_HEADER]: '1' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

function problem(status: number, data: Record<string, unknown>): string {
  if (status === 403) return 'Your session has expired. Reload the page to sign in again.';
  const reasons = [
    ...(typeof data['reason'] === 'string' ? [data['reason']] : []),
    ...(Array.isArray(data['reasons']) ? (data['reasons'] as string[]) : []),
  ];
  return (
    reasons.map((r) => REASON[r] ?? r).join(' ') || 'Something went wrong. Nothing was changed.'
  );
}

/** Appends children (text becomes a text node, never markup). */
function add(parent: Node, ...kids: Array<Node | string>): void {
  for (const k of kids) parent.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = '',
  attrs: Record<string, string> = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/**
 * Shows `choices` in `result` as ticked, editable fields (empty ones are
 * offered to type in), the category the book fields go on, and Fill in.
 */
function showChoices(
  result: HTMLElement,
  itemId: string,
  intro: string,
  choices: Choice[],
  homes: Home[],
  say: (text: string, ok: boolean) => void,
): void {
  const base = `/api/items/${encodeURIComponent(itemId)}/isbn`;
  const prefix = result.dataset['prefix'] ?? 'isbn';
  result.replaceChildren();
  add(result, el('p', intro));
  const list = el('ul', '', { class: 'isbn-found' });
  const boxes: Array<{ key: Key; check: HTMLInputElement; input: HTMLInputElement }> = [];
  for (const c of choices) {
    const li = el('li');
    const id = `${prefix}-${c.key}-${itemId}`;
    const check = el('input', '', {
      type: 'checkbox',
      'aria-label': `Fill in ${c.label}`,
    });
    check.checked = true;
    const label = el('label', c.label, { for: id });
    const field = el('input', '', {
      id,
      type: 'text',
      autocomplete: 'off',
      maxlength: c.key === 'year' ? '4' : c.key === 'isbn' ? '20' : '500',
      ...(c.key === 'year' ? { inputmode: 'numeric' } : {}),
    });
    field.value = Array.isArray(c.value) ? c.value.join('; ') : c.value;
    add(li, check, label, field);
    const hint = c.key === 'authors' ? 'Several? Separate them with ;' : (c.hint ?? '');
    if (hint) add(li, el('span', hint, { class: 'hint' }));
    add(list, li);
    boxes.push({ key: c.key, check, input: field });
  }
  add(result, list);

  const hasFields = choices.some((c) => c.key !== 'title');
  let select: HTMLSelectElement | null = null;
  if (hasFields) {
    const id = `${prefix}-home-${itemId}`;
    add(result, el('label', 'Book fields go on the category', { for: id }));
    select = el('select', '', { id });
    for (const h of homes) add(select, el('option', h.name, { value: h.id }));
    add(result, select);
    add(
      result,
      el(
        'p',
        'Authors, Publisher, Year and ISBN are public fields, made the first time and then reused; its subcategories get them too.',
        { class: 'hint' },
      ),
    );
  }
  const fill = el('button', 'Fill in', { type: 'button', class: 'primary' });
  const actions = el('div', '', { class: 'actions' });
  add(actions, fill);
  add(result, actions);
  result.hidden = false;

  fill.addEventListener('click', () => {
    const body: Record<string, unknown> = { categoryId: select?.value ?? homes[0]?.id ?? '' };
    let any = false;
    for (const b of boxes) {
      if (!b.check.checked) continue;
      const text = b.input.value.trim();
      if (b.key === 'authors') {
        const names = text
          .split(';')
          .map((n) => n.trim())
          .filter((n) => n !== '');
        if (names.length === 0) continue;
        body[b.key] = names;
      } else {
        if (text === '') continue;
        if (b.key === 'year' && !/^\d{4}$/.test(text)) {
          say('The year needs four digits, like 1973.', false);
          b.input.focus();
          return;
        }
        body[b.key] = text;
      }
      any = true;
    }
    if (!any) {
      say(
        'Nothing is ticked (or everything ticked is empty), so there is nothing to fill in.',
        false,
      );
      return;
    }
    void (async () => {
      fill.disabled = true;
      fill.setAttribute('aria-busy', 'true');
      try {
        const r = await post(`${base}/fill`, body);
        if (!r.ok) {
          say(problem(r.status, r.data), false);
          return;
        }
        window.location.reload();
      } catch {
        say('Network error. Nothing was changed; try again.', false);
      } finally {
        fill.disabled = false;
        fill.removeAttribute('aria-busy');
      }
    })();
  });
}

for (const box of document.querySelectorAll<HTMLElement>('[data-isbn]')) {
  const itemId = box.dataset['isbn'] ?? '';
  const input = box.querySelector<HTMLInputElement>('[data-isbn-input]');
  const look = box.querySelector<HTMLButtonElement>('[data-isbn-look]');
  const message = box.querySelector<HTMLElement>('[data-isbn-message]');
  const result = box.querySelector<HTMLElement>('[data-isbn-result]');
  if (!input || !look || !message || !result) continue;
  const base = `/api/items/${encodeURIComponent(itemId)}/isbn`;
  const say = (text: string, ok: boolean) => {
    message.textContent = text;
    message.classList.toggle('error', !ok);
  };

  const lookup = () => {
    const isbn = input.value.trim();
    if (!isbn) {
      say('Type an ISBN first.', false);
      return;
    }
    void (async () => {
      look.disabled = true;
      look.setAttribute('aria-busy', 'true');
      result.hidden = true;
      say('Asking Open Library…', true);
      try {
        const r = await post(base, { isbn });
        if (!r.ok) {
          say(problem(r.status, r.data), false);
          return;
        }
        const found = r.data['found'] as Found | null;
        const homes = (r.data['homes'] as Home[] | undefined) ?? [];
        if (!found) {
          say("Open Library doesn't know that ISBN. Type the details yourself.", false);
          return;
        }
        if (homes.length === 0) {
          say(
            'Found it, but the item has no category yet. Add it to a category (such as Books) first: the book fields live on a category.',
            false,
          );
          return;
        }
        say('', true);
        const choices: Choice[] = [
          { key: 'title', label: 'Title', value: found.title },
          { key: 'authors', label: 'Authors', value: found.authors },
          { key: 'publisher', label: 'Publisher', value: found.publisher },
          { key: 'year', label: 'Year', value: found.year },
          { key: 'isbn', label: 'ISBN', value: found.isbn },
        ];
        showChoices(
          result,
          itemId,
          'Open Library has this. Correct anything that’s wrong, and untick anything you don’t want:',
          choices.filter((c) => (Array.isArray(c.value) ? c.value.length > 0 : c.value !== '')),
          homes,
          say,
        );
      } catch {
        say('Network error. Try again.', false);
      } finally {
        look.disabled = false;
        look.removeAttribute('aria-busy');
      }
    })();
  };
  look.addEventListener('click', lookup);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      lookup();
    }
  });
}

// ------------------------------------------------------------------ search by title (Train 5)

/** "by A and B · first published 1963 · 42 editions, from Putnam, Ace…" */
function summary(c: Candidate): string {
  const parts: string[] = [];
  if (c.authors.length > 0) parts.push(`by ${c.authors.join(', ')}`);
  if (c.firstYear) parts.push(`first published ${c.firstYear}`);
  if (c.editions > 0) {
    const from = c.publishers.length > 0 ? `, from ${c.publishers.join(', ')}` : '';
    const more = c.editions > c.publishers.length && c.publishers.length > 0 ? ' and others' : '';
    parts.push(`${c.editions} edition${c.editions === 1 ? '' : 's'}${from}${more}`);
  }
  return parts.join(' · ');
}

for (const box of document.querySelectorAll<HTMLElement>('[data-book-search]')) {
  const itemId = box.dataset['bookSearch'] ?? '';
  const title = box.querySelector<HTMLInputElement>('[data-book-title]');
  const author = box.querySelector<HTMLInputElement>('[data-book-author]');
  const lccn = box.querySelector<HTMLInputElement>('[data-book-lccn]');
  const go = box.querySelector<HTMLButtonElement>('[data-book-go]');
  const message = box.querySelector<HTMLElement>('[data-book-message]');
  const list = box.querySelector<HTMLElement>('[data-book-candidates]');
  const result = box.querySelector<HTMLElement>('[data-book-result]');
  if (!title || !author || !lccn || !go || !message || !list || !result) continue;
  const say = (text: string, ok: boolean) => {
    message.textContent = text;
    message.classList.toggle('error', !ok);
  };

  const pick = (c: Candidate, homes: Home[], button: HTMLButtonElement) => {
    for (const b of list.querySelectorAll('[aria-pressed]'))
      b.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    const others =
      c.publishers.length > 0
        ? `Open Library lists publishers of its editions, such as ${c.publishers.join(', ')}: type your copy’s.`
        : 'Type your copy’s publisher, if you want it.';
    showChoices(
      result,
      itemId,
      `From “${c.title}”. Check each against your copy, correct anything that’s wrong, and untick anything you don’t want:`,
      [
        { key: 'title', label: 'Title', value: c.title },
        { key: 'authors', label: 'Authors', value: c.authors },
        {
          key: 'year',
          label: 'Year',
          value: c.firstYear,
          hint: 'The year it was first published: change it to your copy’s.',
        },
        { key: 'publisher', label: 'Publisher', value: '', hint: others },
      ].filter((ch) => ch.key !== 'authors' || ch.value.length > 0) as Choice[],
      homes,
      say,
    );
    result.querySelector<HTMLInputElement>('input[type="text"]')?.focus();
  };

  const search = () => {
    const body = {
      title: title.value.trim(),
      author: author.value.trim(),
      lccn: lccn.value.trim(),
    };
    if (!body.title && !body.lccn) {
      say(REASON['search_needs_title'] ?? '', false);
      title.focus();
      return;
    }
    void (async () => {
      go.disabled = true;
      go.setAttribute('aria-busy', 'true');
      list.hidden = true;
      result.hidden = true;
      say('Asking Open Library…', true);
      try {
        const r = await post(`/api/items/${encodeURIComponent(itemId)}/isbn/search`, body);
        if (!r.ok) {
          say(problem(r.status, r.data), false);
          return;
        }
        const found = (r.data['candidates'] as Candidate[] | undefined) ?? [];
        const homes = (r.data['homes'] as Home[] | undefined) ?? [];
        if (found.length === 0) {
          say(
            body.lccn
              ? 'Open Library has no book with that Library of Congress number. Try the title instead, or type the details yourself.'
              : 'Open Library found no book like that. Try fewer words, another spelling, or just the surname; or type the details yourself.',
            false,
          );
          return;
        }
        if (homes.length === 0) {
          say(
            'Found some, but the item has no category yet. Add it to a category (such as Books) first: the book fields live on a category.',
            false,
          );
          return;
        }
        list.replaceChildren();
        for (const c of found) {
          const li = el('li');
          const head = el('p');
          add(head, el('strong', c.title));
          const line = summary(c);
          if (line) add(head, el('br'), line);
          const actions = el('div', '', { class: 'actions' });
          const use = el('button', 'Use this one', {
            type: 'button',
            class: 'small',
            'aria-pressed': 'false',
            'aria-label': `Use this one: ${c.title}`,
          });
          const page = el('a', 'See it on Open Library', {
            href: c.url,
            target: '_blank',
            rel: 'noopener noreferrer',
            class: 'small',
          });
          add(actions, use, page);
          add(li, head, actions);
          add(list, li);
          use.addEventListener('click', () => pick(c, homes, use));
        }
        list.hidden = false;
        say(
          `${found.length} suggestion${found.length === 1 ? '' : 's'} from Open Library. Pick the one that matches your copy: nothing is filled in until you press Fill in.`,
          true,
        );
      } catch {
        say('Network error. Try again.', false);
      } finally {
        go.disabled = false;
        go.removeAttribute('aria-busy');
      }
    })();
  };
  go.addEventListener('click', search);
  for (const field of [title, author, lccn]) {
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        search();
      }
    });
  }
}
