/**
 * "Say why" (D-NEW-F-1; owner, 2026-12-08: "if any page prevents you from
 * taking an action like saving/closing, it should also tell me exactly why,
 * so I know what to correct"). Every refusal path shows, next to the pressed
 * control or under the field, what's wrong and what to do, and moves there;
 * nothing is ever silently greyed out. Serves minimal markup with the REAL
 * built admin scripts under the admin's security headers and answers the API
 * itself, like independent-forms.spec.ts.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.say-why-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');

/** The built script whose text includes `marker`. */
function script(marker: string): string {
  const name = readdirSync(ASSETS).find(
    (f) => f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes(marker),
  );
  if (!name) throw new Error('Build the admin first (npm run build).');
  return name;
}

const NOTHING = 'Nothing to save: every section is already saved.';
const PUBLISH_WHY = "Can't publish yet: Add at least one photo.";

/** An item editor in miniature: the Visibility box, two sections and the save bar. */
const EDITOR = `
<section class="card" aria-labelledby="vis-h">
  <h2 id="vis-h">Visibility</h2>
  <div class="actions">
    <button class="primary" data-api="/api/items/ITEM/status" data-body='{"status":"public"}'
      aria-disabled="true" data-why="${PUBLISH_WHY}" data-publish>Publish</button>
    <button data-api="/api/items/ITEM/trash" data-body='{"trashed":true}'>Move to trash</button>
  </div>
</section>
<form class="card" data-api="/api/items/ITEM" data-method="PATCH" data-label="Details">
  <h2>Details</h2>
  <label for="title">Title</label>
  <input id="title" name="title" type="text" required maxlength="200" value="Seymchan" />
  <label for="slug">URL name</label>
  <input id="slug" name="slug" type="text" pattern="[a-z0-9]+(-[a-z0-9]+)*"
    title="Use lower-case letters and numbers, with single hyphens between words (like seymchan-pallasite)." value="seymchan" />
  <label for="acquired">Date acquired</label>
  <input id="acquired" name="acquired" type="date" min="1900-01-01" />
  <p data-api-message role="status"></p>
  <button type="submit">Save details</button>
</form>
<form class="card" data-api="/api/items/ITEM/fields" data-method="PUT" data-label="Fields">
  <h2>Fields</h2>
  <label for="f-weight">Weight</label>
  <input id="f-weight" name="FIELD_WEIGHT" type="text" value="" />
  <p data-api-message role="status"></p>
  <button type="submit">Save fields</button>
</form>
<div class="save-bar" data-save-bar data-nothing-why="${NOTHING}">
  <p data-save-status role="status">All changes saved.</p>
  <div class="actions">
    <button type="button" data-save-all aria-disabled="true" data-why="${NOTHING}">Save</button>
    <button type="button" class="primary" data-save-close data-href="/items">Save and close</button>
  </div>
</div>`;

const BULK = `
<div data-bulk data-bulk-max="50">
  <span data-bulk-count></span>
  <div class="actions">
    <label for="bulk-action">Action for the ticked items</label>
    <select id="bulk-action" data-bulk-action>
      <option value="">Choose an action…</option>
      <option value="private">Make private</option>
    </select>
    <button type="button" data-bulk-apply aria-disabled="true"
      data-why="Tick at least one item in the list first.">Apply</button>
  </div>
  <p data-bulk-message role="status"></p>
</div>
<ul><li><input type="checkbox" data-bulk-pick value="A" data-tags="[]" aria-label="Select A" /></li></ul>`;

type Answer = { status: number; body: unknown };
type Sent = Array<{ method: string; path: string; body: unknown }>;

async function harness(
  p: Page,
  body: string,
  scripts: string[],
  answer: (path: string, body: unknown) => Answer = () => ({ status: 200, body: { ok: true } }),
): Promise<Sent> {
  const sent: Sent = [];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const css = readdirSync(ASSETS).filter((f) => f.startsWith('Admin.') && f.endsWith('.css'));
  await p.route(`${ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/') {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Say why</title>
${css.map((c) => `<link rel="stylesheet" href="/_astro/${c}">`).join('\n')}
${scripts.map((s) => `<script type="module" src="/_astro/${s}"></script>`).join('\n')}</head>
<body><main><h1>Harness</h1>${body}</main></body></html>`,
      });
    }
    if (url.pathname.startsWith('/_astro/')) {
      const file = path.basename(url.pathname);
      return route.fulfill({
        status: 200,
        headers: {
          ...headers,
          'content-type': file.endsWith('.css') ? 'text/css' : 'text/javascript',
        },
        body: readFileSync(path.join(ASSETS, file)),
      });
    }
    const sentBody: unknown = req.postDataJSON();
    sent.push({ method: req.method(), path: url.pathname, body: sentBody });
    const a = answer(url.pathname, sentBody);
    return route.fulfill({
      status: a.status,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(a.body),
    });
  });
  await p.goto(`${ORIGIN}/`);
  // The scripts have run (modules run before the load event goto waits for):
  // every form is switched to our own checks.
  for (const form of await p.locator('form').all()) {
    await expect(form).toHaveJSProperty('noValidate', true);
  }
  return sent;
}

const editor = (p: Page, answer?: (path: string, body: unknown) => Answer) =>
  harness(p, EDITOR, [script('data-save-bar')], answer);

test('Save with nothing to save says so next to it, and moves there', async ({ page: p }) => {
  const sent = await editor(p);
  const save = p.getByRole('button', { name: 'Save', exact: true });
  // Blocked, but not `disabled`: it still answers a press.
  await expect(save).toHaveAttribute('aria-disabled', 'true');
  await expect(save).not.toHaveAttribute('disabled');
  await save.click({ force: true });
  const note = p.getByRole('alert');
  await expect(note).toHaveText(NOTHING);
  await expect(note).toBeFocused();
  // Right after the bar's buttons, not at the top of the page.
  expect(
    await note.evaluate((n) => n.previousElementSibling?.matches('[data-save-bar] .actions')),
  ).toBe(true);
  expect(sent).toEqual([]);

  // An edit lifts the block and takes the note away.
  await p.getByLabel('Weight').fill('12 g');
  await expect(save).not.toHaveAttribute('aria-disabled');
  await expect(note).toHaveCount(0);
});

test('Publish with blockers says what is missing, next to it; nothing is sent', async ({
  page: p,
}) => {
  const sent = await editor(p);
  await p.getByRole('button', { name: 'Publish' }).click({ force: true });
  await expect(p.getByRole('alert')).toHaveText(PUBLISH_WHY);
  await expect(p.getByRole('alert')).toBeFocused();
  // Pressing by keyboard says the same.
  await p.getByRole('button', { name: 'Publish' }).focus();
  await p.keyboard.press('Enter');
  await expect(p.getByRole('alert')).toHaveText(PUBLISH_WHY);
  expect(sent).toEqual([]);
});

test('the form’s own checks: each bad field is marked with the fix, the first gets the focus', async ({
  page: p,
}) => {
  const sent = await editor(p);
  const title = p.getByLabel('Title');
  const slug = p.getByLabel('URL name');
  await title.fill('');
  await slug.fill('Big Rock');
  await p.getByRole('button', { name: 'Save details' }).click();
  await expect(title).toBeFocused();
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  await expect(title).toHaveAccessibleDescription('Fill this in.');
  // Marked, not just described by its title attribute.
  await expect(slug).toHaveAttribute('aria-invalid', 'true');
  await expect(slug).toHaveAccessibleDescription(
    'Use lower-case letters and numbers, with single hyphens between words (like seymchan-pallasite).',
  );
  await expect(p.locator('form[data-label="Details"] [data-api-message]')).toHaveText(
    'Not sent: Title: Fill this in. URL name: Use lower-case letters and numbers, with single hyphens between words (like seymchan-pallasite).',
  );
  expect(sent).toEqual([]);

  // Fixing a field takes its message away; the form then goes.
  await title.fill('Seymchan');
  await expect(title).not.toHaveAttribute('aria-invalid');
  await expect(title).toHaveAccessibleDescription('');
  await slug.fill('seymchan');
  await p.getByRole('button', { name: 'Save details' }).click();
  await expect.poll(() => sent.map((s) => s.path)).toEqual(['/api/items/ITEM']);
});

test('a date before the allowed range says the limit', async ({ page: p }) => {
  const sent = await editor(p);
  const date = p.getByLabel('Date acquired');
  await date.fill('1850-06-01');
  await p.getByRole('button', { name: 'Save details' }).click();
  await expect(date).toBeFocused();
  await expect(date).toHaveAccessibleDescription('Use 1900-01-01 or later.');
  expect(sent).toEqual([]);
});

test('the server’s refusals show under the fields they are about', async ({ page: p }) => {
  await editor(p, (path, body) =>
    path === '/api/items/ITEM' && (body as { title?: string }).title !== 'A long title'
      ? { status: 200, body: { ok: true } }
      : path === '/api/items/ITEM/fields'
        ? {
            status: 400,
            body: {
              error: 'invalid',
              issues: [
                {
                  path: 'FIELD_WEIGHT',
                  label: 'Weight',
                  message: '"heavy" is not a number (like 12 or 3.75)',
                },
              ],
            },
          }
        : {
            status: 400,
            body: {
              error: 'invalid',
              issues: [{ path: 'title', message: 'use at most 200 characters' }],
            },
          },
  );
  await p.getByLabel('Title').fill('A long title');
  await p.getByRole('button', { name: 'Save details' }).click();
  await expect(p.getByLabel('Title')).toBeFocused();
  await expect(p.getByLabel('Title')).toHaveAccessibleDescription('Use at most 200 characters.');
  await expect(p.locator('form[data-label="Details"] [data-api-message]')).toHaveText(
    'Not saved: Title: Use at most 200 characters.',
  );

  // A custom field: the path is its id, the label names it. (The Details
  // edit is corrected first: the save bar saves it along.)
  await p.getByLabel('Title').fill('Seymchan');
  await p.getByLabel('Weight').fill('heavy');
  await p.getByRole('button', { name: 'Save fields' }).click();
  await expect(p.getByLabel('Weight')).toBeFocused();
  await expect(p.getByLabel('Weight')).toHaveAccessibleDescription(
    '"heavy" is not a number (like 12 or 3.75).',
  );
  await expect(p.locator('form[data-label="Fields"] [data-api-message]')).toHaveText(
    'Not saved: Weight: "heavy" is not a number (like 12 or 3.75).',
  );
});

test('a button outside any form: the refusal shows right next to it', async ({ page: p }) => {
  await editor(p, () => ({
    status: 409,
    body: { error: 'conflict', reasons: ['linked_to_grant'] },
  }));
  p.on('dialog', (d) => void d.accept());
  await p.getByRole('button', { name: 'Move to trash' }).click();
  const note = p.getByRole('alert');
  await expect(note).toHaveText(
    "Can't do that: it is kept with the permission grant made from it.",
  );
  await expect(note).toBeFocused();
  expect(
    await note.evaluate((n) =>
      n.previousElementSibling?.contains(document.querySelector('[data-body*="trashed"]')),
    ),
  ).toBe(true);
});

test('bulk Apply says what to do first, at each step', async ({ page: p }) => {
  await harness(p, BULK, [script('data-bulk-pick')]);
  const apply = p.getByRole('button', { name: 'Apply' });
  await apply.click({ force: true });
  await expect(p.getByRole('alert')).toHaveText('Tick at least one item in the list first.');
  await p.getByLabel('Select A').check();
  await apply.click({ force: true });
  await expect(p.getByRole('alert')).toHaveText('Choose an action first (the box next to Apply).');
  await p.getByLabel('Action for the ticked items').selectOption('private');
  await expect(apply).not.toHaveAttribute('aria-disabled');
  await expect(p.getByRole('alert')).toHaveCount(0);
});

test('messages and blocked controls pass axe', async ({ page: p }) => {
  await editor(p);
  await p.getByLabel('Title').fill('');
  await p.getByRole('button', { name: 'Save details' }).click();
  await p.getByRole('button', { name: 'Publish' }).click({ force: true });
  await expect(p.getByRole('alert')).toBeVisible();
  const axe = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
    .analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
});
