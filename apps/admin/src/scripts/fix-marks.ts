/**
 * "Needs fixing" marks (components/FixMark.astro): saves a mark or its note,
 * and ticks it off, at once, without reloading the page, so the review
 * scroll keeps its place. Works on cards added later ("Load more"): every
 * listener is on the document.
 *
 * Markup contract:
 *
 *   <section data-fix-mark data-item-id="ID" data-marked="0|1">
 *     <span data-fix-badge hidden>Needs fixing</span>
 *     <form data-fix-form>
 *       <textarea name="note"></textarea>
 *       <button type="submit" data-fix-save>…</button>
 *       <button type="button" data-fix-clear hidden>Fixed</button>
 *       <p data-fix-status role="status"></p>
 *     </form>
 *   </section>
 *
 * Text is set with textContent only (Trusted Types). Ctrl+Enter (⌘+Enter)
 * in the note saves it.
 */

const CSRF_HEADER = 'x-cg-request';

function partsOf(box: HTMLElement) {
  return {
    note: box.querySelector<HTMLTextAreaElement>('textarea[name="note"]'),
    save: box.querySelector<HTMLButtonElement>('[data-fix-save]'),
    clear: box.querySelector<HTMLButtonElement>('[data-fix-clear]'),
    badge: box.querySelector<HTMLElement>('[data-fix-badge]'),
    status: box.querySelector<HTMLElement>('[data-fix-status]'),
  };
}

function show(box: HTMLElement, marked: boolean): void {
  const p = partsOf(box);
  box.dataset['marked'] = marked ? '1' : '0';
  if (p.badge) p.badge.hidden = !marked;
  if (p.clear) p.clear.hidden = !marked;
  if (p.save) {
    p.save.textContent = marked ? 'Save note' : 'Mark as needing a fix';
    p.save.classList.toggle('primary', !marked);
  }
}

function say(box: HTMLElement, text: string, ok: boolean): void {
  const status = partsOf(box).status;
  if (!status) return;
  status.textContent = text;
  status.classList.toggle('error', !ok);
}

async function send(box: HTMLElement, method: 'PUT' | 'DELETE'): Promise<void> {
  const id = box.dataset['itemId'];
  const p = partsOf(box);
  if (!id) return;
  const busy = method === 'PUT' ? p.save : p.clear;
  busy?.setAttribute('aria-busy', 'true');
  try {
    const res = await fetch(`/api/items/${encodeURIComponent(id)}/fix`, {
      method,
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', [CSRF_HEADER]: '1' },
      body: method === 'PUT' ? JSON.stringify({ note: p.note?.value ?? '' }) : null,
    });
    if (!res.ok) {
      say(
        box,
        res.status === 403
          ? 'Your session has expired. Reload the page to sign in again.'
          : res.status === 404
            ? 'Not found. The item may have been deleted.'
            : res.status === 400
              ? 'Please check the note: at most 500 characters.'
              : 'Something went wrong. Nothing was changed.',
        false,
      );
      return;
    }
    if (method === 'PUT') {
      const wasMarked = box.dataset['marked'] === '1';
      show(box, true);
      say(box, wasMarked ? 'Note saved.' : 'Marked as needing a fix.', true);
    } else {
      show(box, false);
      if (p.note) p.note.value = '';
      say(box, 'Fixed: the mark is gone.', true);
      // The button that had focus is now hidden: keep the keyboard nearby.
      p.save?.focus();
    }
  } catch {
    say(box, 'Network error. Nothing was changed; try again.', false);
  } finally {
    busy?.removeAttribute('aria-busy');
  }
}

document.addEventListener('submit', (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-fix-form')) return;
  event.preventDefault();
  const box = form.closest<HTMLElement>('[data-fix-mark]');
  if (box) void send(box, 'PUT');
});

document.addEventListener('click', (event) => {
  const button = (event.target as Element | null)?.closest('[data-fix-clear]');
  if (!(button instanceof HTMLButtonElement)) return;
  event.preventDefault();
  const box = button.closest<HTMLElement>('[data-fix-mark]');
  if (box) void send(box, 'DELETE');
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
  const note = event.target;
  if (!(note instanceof HTMLTextAreaElement)) return;
  const form = note.closest<HTMLFormElement>('form[data-fix-form]');
  if (!form) return;
  event.preventDefault();
  form.requestSubmit();
});
