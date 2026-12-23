/**
 * Sends admin forms and action buttons to the JSON API (SEC-04).
 *
 * Plain HTML forms can't add the custom CSRF header, so every admin write goes
 * through here. Markup contract:
 *
 *   <form data-api="/api/items/ID" data-method="PATCH" data-then="reload">
 *     <input name="title" />                          string
 *     <input name="purchasePriceCents" data-type="cents" />   "12.50" → 1250, "" → null
 *     <input name="openToParting" type="checkbox" data-type="bool" />
 *     <input name="purchaseDate" data-type="nullable" />      "" → null
 *     <input name="tags" data-type="list" />                  "a, b" → ["a","b"]
 *     <input name="categoryIds" type="checkbox" value="ID" data-type="checks" />
 *     <input name="FIELD_ID" data-type="multi" /> (repeated)   all non-empty → ["a","b"]
 *     <textarea name="options" data-type="lines" />           one per line → [...], "" → null
 *     <p data-api-message role="status"></p>
 *   </form>
 *
 *   <button data-api="/api/items/ID/status" data-method="POST"
 *           data-body='{"status":"public"}' data-then="reload"
 *           data-confirm="Publish now?">Publish</button>
 *
 * data-then: "reload", "redirect:/path/{id}" ({id} and {slug} come from the
 * response) or "none". Messages are set with textContent only (Trusted Types).
 *
 * Every refusal says why where it was pressed (D-161, why.ts): in the
 * form's own `[data-api-message]`, else right next to the pressed control,
 * and the server's field issues under the fields themselves.
 */

import { block, clearFieldErrors, reveal, sayNextTo, showFieldIssues, type Issue } from './why.ts';

const CSRF_HEADER = 'x-cg-request';

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

function valueOf(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): Json {
  const type = el.dataset['type'] ?? 'string';
  if (type === 'bool') return (el as HTMLInputElement).checked;
  const raw = el.value;
  switch (type) {
    case 'nullable':
      return raw.trim() === '' ? null : raw.trim();
    case 'int':
      return raw.trim() === '' ? null : Number.parseInt(raw, 10);
    case 'cents': {
      const t = raw.trim().replace(/[$,\s]/g, '');
      if (t === '') return null;
      const n = Number(t);
      return Number.isFinite(n) ? Math.round(n * 100) : NaN;
    }
    case 'lines': {
      const lines = raw
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      return lines.length ? lines : null;
    }
    case 'list':
      return raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    default:
      return raw;
  }
}

function formBody(form: HTMLFormElement): Record<string, Json> {
  const body: Record<string, Json> = {};
  for (const el of Array.from(form.elements)) {
    if (
      !(
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement
      ) ||
      !el.name ||
      el.disabled
    ) {
      continue;
    }
    if (el.dataset['type'] === 'multi') {
      const list = (body[el.name] as Json[] | undefined) ?? [];
      if (el.value.trim()) list.push(el.value.trim());
      body[el.name] = list;
      continue;
    }
    if (el.dataset['type'] === 'checks') {
      const list = (body[el.name] as Json[] | undefined) ?? [];
      if ((el as HTMLInputElement).checked) list.push(el.value);
      body[el.name] = list;
      continue;
    }
    body[el.name] = valueOf(el);
  }
  return body;
}

const REASONS: Record<string, string> = {
  needs_category: 'add at least one category',
  needs_media: 'add at least one photo',
  wishlist: 'wishlist items can never be public',
  in_trash: 'restore it from the trash first',
  has_children: 'it has subcategories',
  has_items: 'items are still in it',
  cycle: "a category can't go inside itself or its own subcategories",
  order_mismatch: 'the photo list changed; reload the page',
  values_dont_convert: "some values don't fit the new type",
  several_values_in_use: 'some items have several values in this field',
  has_values: 'items hold values in it; retire it instead',
  confirm_count: 'the number of items changed; reload the page and try again',
  unknown_or_retired_field: 'that field is retired or was deleted; reload the page',
  tag_exists: 'another tag already has that name (rename it on the Tags page to combine them)',
  tag_in_trash: 'a tag with that name is in the trash; restore it on the Tags page first',
  not_in_trash: 'it is not in the trash',
  not_wishlist: 'only a wishlist entry can be marked as got',
  send_failed:
    "the email couldn't be sent (Cloudflare's sending is in beta). Nothing was sent; your text is still here, so try again later",
  replies_off: "replying from the site isn't set up yet",
  linked_to_grant: 'it is kept with the permission grant made from it',
  already_granted: 'a grant was already recorded from this message; reload the page',
  nothing_to_change: 'nothing was changed',
  already_withdrawn:
    'this grant is already withdrawn; reinstate it first to record a different withdrawal',
  photo_not_in_category:
    "that photo's item isn't in this category any more, or it was deleted; reload the page",
  not_items_photo: "a chosen photo isn't on this item any more; reload the page",
  photos_need_item: 'photos can only be chosen for an item',
  unknown_item: 'that item was deleted',
  unknown_message: 'that message was deleted',
  unknown_provenance_event: 'that provenance event was deleted; reload the page',
  limiter_unreachable: "the visitor's limit couldn't be reached; try again in a moment",
  no_previous_captions: 'there are no previous captions any more; reload the page',
  search_engines_live_only: 'only the live site tells search engines anything',
  search_engines_told_today:
    'search engines were sent every page less than a day ago, and sending it all again so soon counts as spam there; try again tomorrow',
  search_engines_refused:
    "the search engines' service didn't take the list; nothing on the site changed, so try again later",
  not_in_queue: "it isn't waiting in the queue any more; reload the page",
  queue_no_schedule: 'save the schedule first',
  already_public: 'it is already public',
  not_a_draft: 'only a draft can wait in the queue; press Back to draft first',
  captions_missing: "the captions file is missing from storage (it's in the backup; ask for help)",
};

function describeError(
  status: number,
  data: Record<string, unknown>,
  form: HTMLFormElement | null = null,
): string {
  const code = typeof data['error'] === 'string' ? data['error'] : '';
  const reasons = Array.isArray(data['reasons']) ? (data['reasons'] as string[]) : [];
  const reason = typeof data['reason'] === 'string' ? [data['reason']] : [];
  const words = [...reasons, ...reason].map((r) => REASONS[r] ?? r);
  if (code === 'slug_taken') return 'That URL name is already used by another entry.';
  if (code === 'cannot_publish') return `Can't publish yet: ${words.join('; ')}.`;
  if (code === 'conflict') {
    const examples = Array.isArray(data['examples'])
      ? ` (for example: ${(data['examples'] as string[]).map((e) => `"${e}"`).join(', ')})`
      : '';
    return `Can't do that: ${words.join('; ')}${examples}.`;
  }
  if (code === 'not_found') return 'Not found. It may have been deleted.';
  if (code === 'invalid') {
    // Each issue under its own field (and all of them in the message).
    if (Array.isArray(data['issues']) && data['issues'].length > 0) {
      return showFieldIssues(form, data['issues'] as Issue[]);
    }
    return `Not saved: ${words.join('; ') || 'the server refused what was sent'}. Check the form and try again.`;
  }
  return status === 403
    ? 'Your session has expired. Reload the page to sign in again.'
    : 'Something went wrong. Nothing was changed.';
}

/**
 * Shows a result in the form's (or scope's) own message box, else right next
 * to the pressed control. A refusal is moved to (scrolled to and focused),
 * unless a field it marked already has the focus.
 */
function showMessage(scope: Element | null, text: string, ok: boolean, pressed?: Element): void {
  const target = scope?.querySelector<HTMLElement>('[data-api-message]');
  if (!target) {
    const at = pressed ?? scope;
    if (at instanceof HTMLElement) sayNextTo(at, text, ok);
    return;
  }
  target.textContent = text;
  target.classList.toggle('error', !ok);
  if (!ok && !scope?.contains(document.activeElement?.closest('[aria-invalid]') ?? null)) {
    reveal(target);
  }
}

function fill(template: string, data: Record<string, unknown>): string {
  return template.replace(/\{(id|slug)\}/g, (_, key: string) =>
    encodeURIComponent(String(data[key] ?? '')),
  );
}

/** "Saved.", plus the server's note if it sent one. */
function savedText(data: Record<string, unknown>): string {
  return typeof data['note'] === 'string' ? `Saved. ${data['note']}` : 'Saved.';
}

async function request(
  url: string,
  method: string,
  body: Record<string, Json> | null,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', [CSRF_HEADER]: '1' },
    body: body === null ? null : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

// ------------------------------------------------------------------ unsaved changes
//
// Typing in or ticking a field of an API form marks it "dirty" until it is
// saved. In the item editor (the page with the save bar), anything that
// reloads or leaves the page first saves every other
// dirty form, so an edit in one card is never lost (or blocks a reload) when
// another card is saved, a photo is moved or the item is published. Only
// leaving by a link, Back or closing the tab with unsaved changes asks first.

const dirtyForms = (): HTMLFormElement[] =>
  Array.from(document.querySelectorAll<HTMLFormElement>('form[data-api][data-dirty]'));

function formLabel(form: HTMLFormElement): string {
  return (
    form.dataset['label'] ??
    form.querySelector('h2')?.textContent?.trim() ??
    // A form in a folded panel (the Categories page): the panel's title.
    form.closest('details')?.querySelector('summary')?.textContent?.trim() ??
    form.querySelector('label')?.textContent?.trim() ??
    'A form'
  ).replace(/\s+/g, ' ');
}

function updateSaveBar(): void {
  const bar = document.querySelector<HTMLElement>('[data-save-bar]');
  if (!bar) return;
  const status = bar.querySelector<HTMLElement>('[data-save-status]');
  const save = bar.querySelector<HTMLButtonElement>('[data-save-all]');
  const labels = dirtyForms().map(formLabel);
  bar.classList.toggle('dirty', labels.length > 0);
  if (status) {
    status.textContent = labels.length
      ? `Unsaved changes: ${labels.join(', ')}.`
      : 'All changes saved.';
  }
  // Never silently greyed out: with nothing to save, pressing Save says so
  // (and, on a public item, where to hide it: the owner's case, 2026-12-08).
  block(
    save,
    labels.length
      ? null
      : (bar.dataset['nothingWhy'] ?? 'Nothing to save: every section is already saved.'),
  );
}

/** Saves one form without reloading. Returns false (and shows why) on failure. */
async function saveForm(form: HTMLFormElement): Promise<boolean> {
  try {
    const r = await request(
      form.dataset['api'] ?? '',
      form.dataset['method'] ?? 'POST',
      formBody(form),
    );
    if (!r.ok) {
      showMessage(form, describeError(r.status, r.data, form), false);
      return false;
    }
    clearFieldErrors(form);
    delete form.dataset['dirty'];
    showMessage(form, savedText(r.data), true);
    return true;
  } catch {
    showMessage(form, 'Network error. Nothing was changed; try again.', false);
    return false;
  } finally {
    updateSaveBar();
  }
}

/** Saves every form with unsaved changes (except `except`), stopping at the first failure. */
async function saveDirtyForms(except: Element | null = null): Promise<boolean> {
  for (const form of dirtyForms()) {
    if (form === except) continue;
    if (!(await saveForm(form))) {
      // Its message may be inside a folded panel: open it so the reason shows.
      const panel = form.closest('details');
      if (panel) panel.open = true;
      if (!form.contains(document.activeElement)) form.scrollIntoView({ block: 'center' });
      return false;
    }
  }
  return true;
}

async function send(
  el: HTMLElement,
  url: string,
  method: string,
  body: Record<string, Json> | null,
): Promise<void> {
  const confirmText = el.dataset['confirm'];
  if (confirmText && !window.confirm(confirmText)) return;
  const form = el instanceof HTMLFormElement ? el : el.closest('form');
  const scope = form ?? el.closest('[data-api-scope]');
  // A form's message is its own; a lone button's goes next to it.
  const say = (text: string, ok: boolean) => showMessage(scope, text, ok, el);
  const then = el.dataset['then'] ?? 'reload';
  el.setAttribute('aria-busy', 'true');
  try {
    // Reloading or leaving the item editor (the page with the save bar): save
    // the other sections' edits first. Elsewhere, such as the Categories page,
    // each form is its own action: typing left in one never blocks or
    // performs another (owner report 2026-12-01).
    const sections = document.querySelector('[data-save-bar]') !== null;
    if (
      sections &&
      then !== 'none' &&
      !(await saveDirtyForms(el instanceof HTMLFormElement ? el : null))
    ) {
      // The other section's own message (now open, with the focus) says why.
      const elsewhere =
        "Another section couldn't be saved (its message, now open, says why), so nothing else was done.";
      const target = scope?.querySelector<HTMLElement>('[data-api-message]');
      if (target) {
        target.textContent = elsewhere;
        target.classList.add('error');
      } else {
        sayNextTo(el, elsewhere, false, false);
      }
      return;
    }
    // Elsewhere, ask before a reload would throw away typing in another form.
    if (!sections && then !== 'none') {
      const own = el instanceof HTMLFormElement ? el : el.closest('form');
      const others = dirtyForms().filter((f) => f !== own);
      const first = others[0];
      if (first) {
        const names = others.map((f) => `"${formLabel(f)}"`).join(', ');
        if (
          !window.confirm(
            `Unsaved changes in ${names} will be lost when the page reloads. Go ahead anyway?`,
          )
        ) {
          const panel = first.closest('details');
          if (panel) panel.open = true;
          first.scrollIntoView({ block: 'center' });
          // Moves to the other form's message (showMessage focuses it).
          showMessage(first, 'Not saved yet: save or clear this first.', false);
          return;
        }
      }
    }
    const res = await request(url, method, body);
    if (!res.ok) {
      say(describeError(res.status, res.data, form), false);
      return;
    }
    // A saved form has no unsaved changes (or field messages) any more.
    if (el instanceof HTMLFormElement) {
      delete el.dataset['dirty'];
      clearFieldErrors(el);
    }
    updateSaveBar();
    // A note from the server (a tag restored from the trash): show it and
    // stay, rather than reload it away. The next reload shows the change.
    if (typeof res.data['note'] === 'string') {
      say(savedText(res.data), true);
    } else if (then.startsWith('redirect:')) {
      leavingAfterSave = true;
      window.location.assign(fill(then.slice('redirect:'.length), res.data));
    } else if (then === 'reload') {
      leavingAfterSave = true;
      window.location.reload();
    } else {
      say('Saved.', true);
    }
  } catch {
    say('Network error. Nothing was changed; try again.', false);
  } finally {
    el.removeAttribute('aria-busy');
  }
}

function markDirty(event: Event): void {
  const field = event.target;
  if (!(field instanceof HTMLElement) || !field.getAttribute('name')) return;
  const form = field.closest<HTMLFormElement>('form[data-api]');
  if (form && form.dataset['dirty'] !== '1') {
    form.dataset['dirty'] = '1';
    updateSaveBar();
  }
}
document.addEventListener('input', markDirty);
document.addEventListener('change', markDirty);

// The save bar: "Save" saves every section; "Save and close" also goes back to the list.
document.addEventListener('click', (event) => {
  const button = (event.target as Element | null)?.closest('[data-save-all], [data-save-close]');
  if (!(button instanceof HTMLButtonElement)) return;
  event.preventDefault();
  void (async () => {
    button.setAttribute('aria-busy', 'true');
    const ok = await saveDirtyForms();
    button.removeAttribute('aria-busy');
    if (!ok) return;
    const href = button.dataset['href'];
    if (button.hasAttribute('data-save-close') && href) window.location.assign(href);
    else window.location.reload();
  })();
});

// Tag suggestions add the tag to the box, then save the Tags section.
document.addEventListener('click', (event) => {
  const button = (event.target as Element | null)?.closest('button[data-add-tag]');
  if (!(button instanceof HTMLButtonElement)) return;
  const form = button.closest('form');
  const input = form?.querySelector<HTMLInputElement>('input[name="tags"]');
  const tag = button.dataset['addTag'] ?? '';
  if (!form || !input || !tag) return;
  event.preventDefault();
  const tags = input.value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tags.some((t) => t.toLowerCase() === tag.toLowerCase())) tags.push(tag);
  input.value = tags.join(', ');
  form.dataset['dirty'] = '1';
  form.requestSubmit();
});
// Set when the page reloads or moves on after a successful save: on pages
// without the save bar, typing left in another (often folded) panel then
// doesn't raise the browser's Leave-page prompt.
let leavingAfterSave = false;

window.addEventListener('beforeunload', (event) => {
  if (leavingAfterSave) return;
  if (document.querySelector('form[data-api][data-dirty]')) {
    event.preventDefault();
    // Older Safari needs returnValue set to show the prompt.
    event.returnValue = '';
  }
});

document.addEventListener('submit', (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.dataset['api']) return;
  event.preventDefault();
  void send(form, form.dataset['api'], form.dataset['method'] ?? 'POST', formBody(form));
});

document.addEventListener('click', (event) => {
  const button = (event.target as Element | null)?.closest('button[data-api]');
  if (!(button instanceof HTMLButtonElement)) return;
  // A form's own submit button goes through the submit handler instead.
  if (button.type === 'submit' && button.form?.dataset['api']) return;
  event.preventDefault();
  const raw = button.dataset['body'];
  let body: Record<string, Json> | null = null;
  if (raw) {
    try {
      body = JSON.parse(raw) as Record<string, Json>;
    } catch {
      return;
    }
  }
  void send(button, button.dataset['api'] ?? '', button.dataset['method'] ?? 'POST', body);
});

// Photo order buttons (ADM-03): up, down, or "make cover" (move to the top).
document.addEventListener('click', (event) => {
  const button = (event.target as Element | null)?.closest('button[data-photo-move]');
  if (!(button instanceof HTMLButtonElement)) return;
  const row = button.closest('[data-media-id]');
  const list = row?.parentElement;
  const itemId = list?.dataset['itemId'];
  if (!row || !list || !itemId) return;
  const ids = Array.from(list.children)
    .map((c) => (c as HTMLElement).dataset['mediaId'])
    .filter((x): x is string => Boolean(x));
  const from = ids.indexOf((row as HTMLElement).dataset['mediaId'] ?? '');
  const dir = button.dataset['photoMove'];
  const to = dir === 'first' ? 0 : dir === 'up' ? from - 1 : from + 1;
  if (from < 0 || to < 0 || to >= ids.length || to === from) return;
  const [moved] = ids.splice(from, 1);
  if (moved) ids.splice(to, 0, moved);
  // The page reloads with the new order (and the right buttons) once it's saved.
  void send(button, `/api/items/${encodeURIComponent(itemId)}/media/order`, 'PUT', { order: ids });
});

// Reorder buttons for category siblings: move the row, then send the new order.
document.addEventListener('click', (event) => {
  const button = (event.target as Element | null)?.closest('button[data-move]');
  if (!(button instanceof HTMLButtonElement)) return;
  const row = button.closest('[data-category-id]');
  const list = row?.parentElement;
  if (!row || !list) return;
  const dir = button.dataset['move'];
  const sibling = dir === 'up' ? row.previousElementSibling : row.nextElementSibling;
  if (!sibling) return;
  if (dir === 'up') list.insertBefore(row, sibling);
  else list.insertBefore(sibling, row);
  const order = Array.from(list.children)
    .map((c) => (c as HTMLElement).dataset['categoryId'])
    .filter((x): x is string => Boolean(x));
  const parentId = list.dataset['parentId'] || null;
  void send(button, '/api/categories', 'PUT', { parentId, order });
});

// ------------------------------------------------------------------ drag and drop (D-86)
//
// On a computer (a precise pointer, no touch) photos and categories can also
// be dragged into a new order; the ↑/↓ buttons stay, and they are the way to
// do it with a keyboard or on a phone (D-50). A row only moves among its
// siblings; on drop the new order is saved exactly as the buttons save it.

const mouseOnly = window.matchMedia('(pointer: fine)').matches && navigator.maxTouchPoints === 0;

type DragKind = 'photos' | 'categories';
function dragKind(list: HTMLElement | null): DragKind | null {
  if (!list) return null;
  if (list.dataset['itemId'] && list.querySelector(':scope > [data-media-id]')) return 'photos';
  if (list.dataset['parentId'] !== undefined && list.querySelector(':scope > [data-category-id]')) {
    return 'categories';
  }
  return null;
}

function rowsOf(list: HTMLElement, kind: DragKind): HTMLElement[] {
  const attr = kind === 'photos' ? 'data-media-id' : 'data-category-id';
  return Array.from(list.children).filter(
    (c): c is HTMLElement => c instanceof HTMLElement && c.hasAttribute(attr),
  );
}

function saveOrder(list: HTMLElement, kind: DragKind, row: HTMLElement): void {
  if (kind === 'photos') {
    const order = rowsOf(list, kind).map((r) => r.dataset['mediaId'] ?? '');
    const itemId = list.dataset['itemId'] ?? '';
    void send(row, `/api/items/${encodeURIComponent(itemId)}/media/order`, 'PUT', { order });
  } else {
    const order = rowsOf(list, kind).map((r) => r.dataset['categoryId'] ?? '');
    const parentId = list.dataset['parentId'] || null;
    void send(row, '/api/categories', 'PUT', { parentId, order });
  }
}

if (mouseOnly) {
  let dragged: HTMLElement | null = null;
  let startOrder = '';
  for (const list of Array.from(document.querySelectorAll<HTMLElement>('ul, ol'))) {
    const kind = dragKind(list);
    if (!kind) continue;
    list.classList.add('drag-list');
    for (const row of rowsOf(list, kind)) {
      row.draggable = true;
      row.title = 'Drag to reorder (or use the ↑/↓ buttons)';
    }
  }
  document.addEventListener('dragstart', (e) => {
    const row =
      e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('[draggable="true"]') : null;
    const list = row?.parentElement ?? null;
    const kind = dragKind(list);
    if (!row || !list || !kind) return;
    dragged = row;
    startOrder = rowsOf(list, kind)
      .map((r) => r.dataset['mediaId'] ?? r.dataset['categoryId'])
      .join();
    row.classList.add('dragging');
    e.dataTransfer?.setData('text/plain', '');
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });
  document.addEventListener('dragover', (e) => {
    if (!dragged) return;
    const over =
      e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('[draggable="true"]') : null;
    // Siblings only: never into another list or level.
    if (!over || over === dragged || over.parentElement !== dragged.parentElement) return;
    e.preventDefault();
    const box = over.getBoundingClientRect();
    const horizontal = getComputedStyle(over.parentElement ?? over).display.includes('grid');
    const after = horizontal
      ? e.clientX > box.left + box.width / 2
      : e.clientY > box.top + box.height / 2;
    over.parentElement?.insertBefore(dragged, after ? over.nextSibling : over);
  });
  document.addEventListener('drop', (e) => {
    if (dragged) e.preventDefault();
  });
  document.addEventListener('dragend', () => {
    const row = dragged;
    dragged = null;
    if (!row) return;
    row.classList.remove('dragging');
    const list = row.parentElement;
    const kind = dragKind(list);
    if (!list || !kind) return;
    const now = rowsOf(list, kind)
      .map((r) => r.dataset['mediaId'] ?? r.dataset['categoryId'])
      .join();
    if (now !== startOrder) saveOrder(list, kind, row);
  });
}
