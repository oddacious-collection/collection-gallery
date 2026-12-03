/**
 * The item editor's ISBN lookup (ADM-14): asks the admin Worker (which asks
 * Open Library), shows what was found as ticked, editable choices (Open
 * Library is sometimes wrong, e.g. the author), and fills in only what the
 * owner keeps ticked, as corrected. Built with DOM calls and textContent only
 * (Trusted Types; the text comes from another site).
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

const REASON: Record<string, string> = {
  not_an_isbn: "That isn't a valid ISBN: check the digits (10 or 13, the last may be X).",
  lookup_failed:
    "Open Library couldn't be reached or gave an answer I can't use. Try again later, or type the details yourself.",
  not_items_category: 'Choose one of this item’s categories; reload the page if they changed.',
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

  const show = (found: Found, homes: Home[]) => {
    result.replaceChildren();
    const choices: Array<{ key: keyof Found; label: string; value: string | string[] }> = [
      { key: 'title', label: 'Title', value: found.title },
      { key: 'authors', label: 'Authors', value: found.authors },
      { key: 'publisher', label: 'Publisher', value: found.publisher },
      { key: 'year', label: 'Year', value: found.year },
      { key: 'isbn', label: 'ISBN', value: found.isbn },
    ].filter((c) => (Array.isArray(c.value) ? c.value.length > 0 : c.value !== '')) as Array<{
      key: keyof Found;
      label: string;
      value: string | string[];
    }>;
    add(
      result,
      el(
        'p',
        'Open Library has this. Correct anything that’s wrong, and untick anything you don’t want:',
      ),
    );
    const list = el('ul', '', { class: 'isbn-found' });
    const boxes: Array<{ key: keyof Found; check: HTMLInputElement; input: HTMLInputElement }> = [];
    for (const c of choices) {
      const li = el('li');
      const id = `isbn-${c.key}-${itemId}`;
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
      if (c.key === 'authors') {
        add(li, el('span', 'Several? Separate them with ;', { class: 'hint' }));
      }
      add(list, li);
      boxes.push({ key: c.key, check, input: field });
    }
    add(result, list);

    const hasFields = choices.some((c) => c.key !== 'title');
    let select: HTMLSelectElement | null = null;
    if (hasFields) {
      const id = `isbn-home-${itemId}`;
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
        show(found, homes);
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
