/**
 * The Tags page (D-84, D-90): rename a tag; when the name is taken, ask
 * whether to combine the two, then send again with combine: true. After a
 * change the page reloads with ?done=… so the result is shown once. Also the
 * "Find a tag" filter. Messages use textContent only (Trusted Types).
 */
const CSRF = { 'x-cg-request': '1' };

type Reply = { ok: boolean; status: number; data: Record<string, unknown> };

async function patch(id: string, body: Record<string, unknown>): Promise<Reply> {
  const res = await fetch(`/api/tags/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { ...CSRF, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

const count = (n: unknown) => {
  const k = typeof n === 'number' ? n : 0;
  return `${k} item${k === 1 ? '' : 's'}`;
};
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const reasons = (data: Record<string, unknown>) =>
  Array.isArray(data['reasons']) ? (data['reasons'] as unknown[]).map(String) : [];

function problem(res: Reply): string {
  const r = reasons(res.data);
  if (r.includes('tag_in_trash')) {
    return `A tag called "${str(res.data['tag'])}" is in the trash. Restore it below first, then try again.`;
  }
  if (res.data['error'] === 'invalid') return 'Please type a name of 1 to 50 characters.';
  if (res.data['error'] === 'not_found') return 'This tag no longer exists. Reload the page.';
  if (res.status === 403) return 'Your session has expired. Reload the page to sign in again.';
  return 'Something went wrong. Nothing was changed.';
}

function finish(text: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set('done', text);
  window.location.assign(url.toString());
}

for (const form of Array.from(document.querySelectorAll('form[data-tag-rename]'))) {
  const f = form as HTMLFormElement;
  const id = f.dataset['id'] ?? '';
  const oldName = f.dataset['name'] ?? '';
  const input = f.querySelector('input[name="name"]') as HTMLInputElement | null;
  const message = f.querySelector('[data-api-message]') as HTMLElement | null;
  const say = (text: string, ok: boolean) => {
    if (!message) return;
    message.textContent = text;
    message.classList.toggle('error', !ok);
  };
  f.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!input) return;
    const name = input.value.trim();
    if (name === oldName) {
      say('That is already its name.', true);
      return;
    }
    f.setAttribute('aria-busy', 'true');
    void (async () => {
      try {
        let res = await patch(id, { name });
        if (!res.ok && res.status === 409 && reasons(res.data).includes('tag_exists')) {
          const other = str(res.data['tag']);
          const question =
            `"${other}" already exists on ${count(res.data['items'])}. Combine them?\n\n` +
            `Its ${count(res.data['items'])} and the ${count(res.data['mine'])} tagged "${oldName}" ` +
            `will all be tagged "${name}", and "${oldName}" goes away.`;
          if (!window.confirm(question)) {
            say('Nothing was changed.', true);
            return;
          }
          res = await patch(id, { name, combine: true });
        }
        if (!res.ok) {
          say(problem(res), false);
          return;
        }
        const shown = str(res.data['name']) || name;
        finish(
          res.data['kind'] === 'combined'
            ? `Combined: "${oldName}" is gone and ${count(res.data['items'])} now show "${shown}".`
            : `Renamed: ${count(res.data['items'])} now show "${shown}" instead of "${oldName}".`,
        );
      } catch {
        say('Network error. Nothing was changed; try again.', false);
      } finally {
        f.removeAttribute('aria-busy');
      }
    })();
  });
}

// "Find a tag": hides rows whose name doesn't contain what's typed.
const search = document.querySelector('[data-tag-search]') as HTMLInputElement | null;
const none = document.querySelector('[data-tag-search-none]') as HTMLElement | null;
search?.addEventListener('input', () => {
  const q = search.value.trim().toLowerCase();
  let shown = 0;
  for (const row of Array.from(document.querySelectorAll('[data-tag-row]'))) {
    const li = row as HTMLElement;
    const match = !q || (li.dataset['name'] ?? '').includes(q);
    li.hidden = !match;
    if (match) shown++;
  }
  if (none) none.hidden = shown > 0;
});
