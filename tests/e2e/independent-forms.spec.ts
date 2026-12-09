/**
 * Forms on admin pages (owner report 2026-12-01): only the item editor, the
 * page with the save bar, saves other sections' unsaved edits before an
 * action. On pages like Categories every form is its own action: typing left
 * in another (perhaps folded) form is never saved along, and the owner is
 * asked, by name, before a reload would lose it. Never silent. Serves
 * minimal markup with the REAL built admin script and answers the API itself.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.forms-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');

function apiScript(): string {
  const name = readdirSync(ASSETS).find(
    (f) =>
      f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes('data-save-bar'),
  );
  if (!name) throw new Error('Build the admin first (npm run build).');
  return name;
}

const FORMS = `
<details><summary>Edit Books</summary>
  <form data-api="/api/categories/BOOKS" data-method="PATCH">
    <label for="name-books">Name</label>
    <input id="name-books" name="name" type="text" required value="Books" />
    <p data-api-message role="status"></p>
    <button type="submit">Save</button>
  </form>
</details>
<form data-api="/api/categories" data-method="POST">
  <input type="hidden" name="parentId" value="CULTURE" />
  <label for="child-culture">New subcategory of Culture</label>
  <input id="child-culture" name="name" type="text" required />
  <p data-api-message role="status"></p>
  <button type="submit">Add subcategory</button>
</form>`;

const SAVE_BAR = `<div data-save-bar><span data-save-status></span>
  <button type="button" data-save-all>Save</button></div>`;

async function harness(p: Page, withSaveBar: boolean) {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const script = apiScript();
  await p.route(`${ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/') {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Forms</title>
<script type="module" src="/_astro/${script}"></script></head>
<body><main>${FORMS}${withSaveBar ? SAVE_BAR : ''}</main></body></html>`,
      });
    }
    if (url.pathname.startsWith('/_astro/')) {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/javascript' },
        body: readFileSync(path.join(ASSETS, path.basename(url.pathname))),
      });
    }
    sent.push({ method: req.method(), path: url.pathname, body: req.postDataJSON() });
    // The leftover edit is invalid (an empty name): the server refuses it.
    const refuse = url.pathname === '/api/categories/BOOKS';
    return route.fulfill({
      status: refuse ? 400 : 200,
      headers: { ...headers, 'content-type': 'application/json' },
      body: refuse
        ? '{"error":"invalid","issues":[{"path":"name","message":"Required"}]}'
        : '{"ok":true}',
    });
  });
  await p.goto(`${ORIGIN}/`);
  return sent;
}

async function leaveEditHalfDone(p: Page) {
  await p.getByText('Edit Books', { exact: true }).click();
  await p.getByLabel('Name').fill('');
  await p.getByText('Edit Books', { exact: true }).click(); // fold the panel again
}

test('Categories-style page: leftover typing elsewhere is named; going ahead adds only this', async ({
  page: p,
}) => {
  const sent = await harness(p, false);
  await leaveEditHalfDone(p);
  const asked: string[] = [];
  p.on('dialog', (d) => {
    asked.push(d.message());
    void d.accept();
  });
  await p.getByLabel('New subcategory of Culture').fill('Wearables');
  await Promise.all([
    p.waitForEvent('load'),
    p.getByRole('button', { name: 'Add subcategory' }).click(),
  ]);
  expect(sent).toEqual([
    { method: 'POST', path: '/api/categories', body: { parentId: 'CULTURE', name: 'Wearables' } },
  ]);
  // One in-page question naming the section, and no second browser Leave-page prompt.
  expect(asked).toEqual([
    'Unsaved changes in "Edit Books" will be lost when the page reloads. Go ahead anyway?',
  ]);
});

test('Categories-style page: saying no sends nothing and opens the other section', async ({
  page: p,
}) => {
  const sent = await harness(p, false);
  await leaveEditHalfDone(p);
  p.once('dialog', (d) => void d.dismiss());
  await p.getByLabel('New subcategory of Culture').fill('Wearables');
  await p.getByRole('button', { name: 'Add subcategory' }).click();
  await expect(p.getByText('Not saved yet: save or clear this first.')).toBeVisible();
  await expect(p.getByLabel('Name')).toBeVisible(); // the Books panel is open again
  expect(sent).toEqual([]);
});

test('item editor (save bar): other sections are saved first; a failure opens its panel', async ({
  page: p,
}) => {
  const sent = await harness(p, true);
  await leaveEditHalfDone(p);
  await p.getByLabel('New subcategory of Culture').fill('Wearables');
  await p.getByRole('button', { name: 'Add subcategory' }).click();
  await expect(p.getByText("Another section couldn't be saved", { exact: false })).toBeVisible();
  // The refused section's own message is visible: its panel was opened.
  await expect(p.getByText('Not saved: Name: Required.')).toBeVisible();
  // ...and the field itself says it, with the focus on it (D-NEW-F-1).
  await expect(p.getByLabel('Name')).toHaveAccessibleDescription('Required.');
  await expect(p.getByLabel('Name')).toBeFocused();
  expect(sent.map((s) => s.path)).toEqual(['/api/categories/BOOKS']);
});
