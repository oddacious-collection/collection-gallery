/**
 * Bulk actions in the item list (ADM-09, IMP-04, D-85): tick items, choose an
 * action (and, for some, a category, tag, watermark or licence), Apply. Sent
 * in groups of up to 50; each item succeeds or fails on its own and the
 * result says which and why. Ticked items only: there is no "all matching".
 * Messages use textContent only (Trusted Types). Apply is never silently
 * greyed out: pressed too soon, it says what to do first (D-161).
 */
import { BEFORE_PUBLISHING } from '../lib/format.ts';
import { block, reveal } from './why.ts';

const CSRF = { 'x-cg-request': '1' };
const REASON: Record<string, string> = {
  needs_category: 'no category',
  needs_media: 'no photo',
  wishlist: 'wishlist item',
  in_trash: 'in the trash',
  already_public: 'already public',
  not_a_draft: 'private, not a draft',
  not_found: 'not found',
  tag_in_trash: 'that tag is in the trash',
  invalid: 'too many tags or categories',
};
/** Which extra control each action needs. */
const NEEDS: Record<string, string | undefined> = {
  'add-category': 'category',
  'remove-category': 'category',
  'add-tag': 'tag',
  'remove-tag': 'tag',
  watermark: 'watermark',
  license: 'license',
};
const CONFIRM: Record<string, (n: number) => string> = {
  trash: (n) => `Move ${n} item(s) to the trash? You can restore them for 30 days.`,
  publish: (n) => `Publish ${n} item(s)? Items that aren't ready are skipped and listed.`,
  queue: (n) =>
    `Approve ${n} item(s) and add them to the posting queue, in this order? The site then posts them by itself. First ${BEFORE_PUBLISHING} Items that aren't ready are left out and listed.`,
};

const bar = document.querySelector<HTMLElement>('[data-bulk]');
if (bar) {
  const max = Number(bar.dataset['bulkMax'] ?? '50');
  const all = bar.querySelector<HTMLInputElement>('[data-bulk-all]');
  const count = bar.querySelector<HTMLElement>('[data-bulk-count]');
  const message = bar.querySelector<HTMLElement>('[data-bulk-message]');
  const later = bar.querySelector<HTMLElement>('[data-bulk-later]');
  const action = bar.querySelector('[data-bulk-action]') as HTMLSelectElement | null;
  const apply = bar.querySelector('[data-bulk-apply]') as HTMLButtonElement | null;
  const values = Array.from(bar.querySelectorAll('[data-bulk-value]')) as Array<
    HTMLInputElement | HTMLSelectElement
  >;
  const valueFor = (kind: string) => values.find((v) => v.dataset['bulkValue'] === kind);
  const picks = () =>
    Array.from(document.querySelectorAll<HTMLInputElement>('input[data-bulk-pick]'));
  const chosen = () =>
    picks()
      .filter((p) => p.checked)
      .map((p) => p.value);
  const say = (text: string, ok = true) => {
    if (!message) return;
    message.textContent = text;
    message.classList.toggle('error', !ok);
  };
  const refresh = () => {
    const n = chosen().length;
    if (count) count.textContent = n === 0 ? 'None selected' : `${n} selected`;
    const need = NEEDS[action?.value ?? ''];
    for (const v of values) v.hidden = v.dataset['bulkValue'] !== need;
    if (later) later.hidden = need !== 'watermark' && need !== 'license';
    block(
      apply,
      n === 0
        ? 'Tick at least one item in the list first.'
        : !action?.value
          ? 'Choose an action first (the box next to Apply).'
          : null,
    );
    if (all) all.checked = n > 0 && n === picks().length;
    fillTagList();
  };

  // The tag dropdown: every tag for "Add a tag"; for "Remove a tag", only the
  // tags the ticked items have. A–Z either way (D-92).
  const tagList = document.getElementById('bulk-tags');
  const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
  const parse = (raw: string | undefined): string[] => {
    try {
      const v = JSON.parse(raw ?? '[]') as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };
  let listed = '';
  function fillTagList(): void {
    const box = valueFor('tag');
    if (!tagList || !box) return;
    let names = parse(box.dataset['allTags']);
    if (action?.value === 'remove-tag') {
      const have = new Set<string>();
      for (const p of picks().filter((x) => x.checked)) {
        for (const t of parse(p.dataset['tags'])) have.add(t);
      }
      names = [...have];
    }
    names.sort((a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0));
    const next = JSON.stringify(names);
    if (next === listed) return;
    listed = next;
    tagList.replaceChildren();
    for (const n of names) {
      const option = document.createElement('option');
      option.value = n;
      tagList.appendChild(option);
    }
  }
  document.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement | null;
    if (t?.matches('input[data-bulk-pick]')) refresh();
  });
  all?.addEventListener('change', () => {
    for (const p of picks()) p.checked = all.checked;
    refresh();
  });
  action?.addEventListener('change', refresh);

  apply?.addEventListener('click', () => {
    const act = action?.value ?? '';
    const ids = chosen();
    if (!act || ids.length === 0) return;
    const need = NEEDS[act];
    const value = need ? (valueFor(need)?.value.trim() ?? '') : '';
    if ((need === 'category' || need === 'tag') && !value) {
      say(need === 'category' ? 'Choose the category first.' : 'Type the tag first.', false);
      const box = valueFor(need);
      if (box) reveal(box);
      return;
    }
    const ask = CONFIRM[act];
    if (ask && !window.confirm(ask(ids.length))) return;
    const extra: Record<string, string> =
      need === 'category'
        ? { categoryId: value }
        : need === 'tag'
          ? { tagName: value }
          : need === 'watermark'
            ? { watermark: value }
            : need === 'license'
              ? { license: value }
              : {};
    if (apply) apply.disabled = true;
    say('Working…');
    void (async () => {
      let done = 0;
      const failed: string[] = [];
      const notes: string[] = [];
      try {
        for (let i = 0; i < ids.length; i += max) {
          const res = await fetch('/api/items/bulk', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { ...CSRF, 'content-type': 'application/json' },
            body: JSON.stringify({ ids: ids.slice(i, i + max), action: act, ...extra }),
          });
          if (!res.ok) {
            say(
              res.status === 403
                ? 'Your session has expired. Reload the page to sign in again.'
                : res.status === 400
                  ? 'That value isn’t valid (check the tag or the choice). Nothing more was changed.'
                  : 'That didn’t work. Nothing more was changed.',
              false,
            );
            return;
          }
          const data = (await res.json()) as {
            results: Array<{ id: string; ok: boolean; reasons?: string[]; note?: string }>;
          };
          for (const r of data.results) {
            if (r.note) notes.push(r.note);
            if (r.ok) done++;
            else {
              const row = document.querySelector<HTMLInputElement>(
                `input[data-bulk-pick][value="${CSS.escape(r.id)}"]`,
              );
              const title = row?.getAttribute('aria-label')?.replace(/^Select /, '') ?? r.id;
              failed.push(`${title} (${(r.reasons ?? []).map((x) => REASON[x] ?? x).join(', ')})`);
            }
          }
        }
        const noted = notes.length ? ` ${notes.join(' ')}` : '';
        if (failed.length) {
          say(
            `${done} done.${noted} Not done: ${failed.join('; ')}. Reload to see the changes.`,
            false,
          );
        } else if (noted) {
          // A tag came back from the trash: say so, rather than reload it away.
          say(`${done} done.${noted} Reload to see the changes.`);
        } else {
          say(`${done} done. Reloading…`);
          window.location.reload();
        }
      } catch {
        say('Network error. Some may have been done; reload to check.', false);
      } finally {
        refresh();
      }
    })();
  });
  refresh();
}
