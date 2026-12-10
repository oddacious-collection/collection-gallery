/**
 * Book lookup by title, author or Library of Congress number (Train 5 lane
 * I). The built admin needs Cloudflare Access, so, like say-why.spec.ts, this
 * serves the editor's "Look up a book" box with the REAL built admin script
 * under the admin's security headers and answers the API itself (Open Library
 * is never asked from a test).
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.book-search-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');
const ITEM = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

/** The built script whose text includes `marker`. */
function script(marker: string): string {
  const name = readdirSync(ASSETS).find(
    (f) => f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes(marker),
  );
  if (!name) throw new Error('Build the admin first (npm run build).');
  return name;
}

/** The title search of apps/admin/src/pages/items/[id]/index.astro, as it renders. */
const BOX = `
<section class="card" aria-labelledby="isbn-h">
  <h2 id="isbn-h">Look up a book</h2>
  <div data-book-search="${ITEM}">
    <h3 class="book-lookup-h">No ISBN? By title and author</h3>
    <div class="book-search-fields">
      <label for="book-title">Title</label>
      <input id="book-title" type="text" autocomplete="off" maxlength="300" data-book-title />
      <label for="book-author">Author (optional; a surname is enough)</label>
      <input id="book-author" type="text" autocomplete="off" maxlength="300" data-book-author />
      <label for="book-lccn">Or a Library of Congress number (optional; searched on its own; on the copyright page, like 63-16185)</label>
      <input id="book-lccn" type="text" autocomplete="off" maxlength="40" data-book-lccn />
    </div>
    <div class="actions"><button type="button" data-book-go>Search</button></div>
    <p data-book-message role="status"></p>
    <ol class="book-candidates" data-book-candidates hidden></ol>
    <div data-book-result data-prefix="book" hidden></div>
  </div>
</section>`;

const CANDIDATES = [
  {
    url: 'https://openlibrary.org/works/OL59730W',
    title: 'Glory Road',
    authors: ['Robert A. Heinlein'],
    firstYear: '1963',
    publishers: ['Berkley', 'Avon Books', 'Gregg Press'],
    editions: 42,
  },
  {
    url: 'https://openlibrary.org/works/OL1W',
    title: 'Glory Road <b>bold</b>',
    authors: [],
    firstYear: '',
    publishers: [],
    editions: 1,
  },
];
const HOMES = [{ id: 'CAT1', name: 'Books' }];

type Answer = { status: number; body: unknown };
type Sent = Array<{ path: string; body: unknown }>;

async function harness(
  p: Page,
  answer: (path: string) => Answer = (at) =>
    at.endsWith('/search')
      ? { status: 200, body: { candidates: CANDIDATES, homes: HOMES } }
      : { status: 200, body: { ok: true } },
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
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Books</title>
${css.map((c) => `<link rel="stylesheet" href="/_astro/${c}">`).join('\n')}
<script type="module" src="/_astro/${script('data-book-search')}"></script></head>
<body><main><h1>Harness</h1>${BOX}</main></body></html>`,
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
    sent.push({ path: url.pathname, body: req.postDataJSON() as unknown });
    const a = answer(url.pathname);
    return route.fulfill({
      status: a.status,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(a.body),
    });
  });
  await p.goto(`${ORIGIN}/`);
  return sent;
}

const message = (p: Page) => p.locator('[data-book-message]');

test('an empty search says what to type; nothing is sent', async ({ page: p }) => {
  const sent = await harness(p);
  await p.getByLabel('Author (optional; a surname is enough)').fill('Heinlein');
  await p.getByRole('button', { name: 'Search' }).click();
  await expect(message(p)).toHaveText('Type a title (or a Library of Congress number) first.');
  await expect(p.getByLabel('Title', { exact: true })).toBeFocused();
  expect(sent).toEqual([]);
});

test('shows a few candidates to pick from; nothing is filled until Fill in', async ({
  page: p,
}) => {
  const sent = await harness(p);
  await p.getByLabel('Title', { exact: true }).fill('Glory Road');
  await p.getByLabel('Author (optional; a surname is enough)').fill('Heinlein');
  await p.keyboard.press('Enter');
  await expect(message(p)).toHaveText(
    '2 suggestions from Open Library. Pick the one that matches your copy: nothing is filled in until you press Fill in.',
  );
  expect(sent).toEqual([
    {
      path: `/api/items/${ITEM}/isbn/search`,
      body: { title: 'Glory Road', author: 'Heinlein', lccn: '' },
    },
  ]);
  const items = p.locator('[data-book-candidates] > li');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText(
    'by Robert A. Heinlein · first published 1963 · 42 editions, from Berkley, Avon Books, Gregg Press and others',
  );
  // Someone else's text is only ever text.
  await expect(items.nth(1).locator('strong')).toHaveText('Glory Road <b>bold</b>');
  await expect(items.nth(1).locator('b')).toHaveCount(0);
  const link = items.nth(0).getByRole('link', { name: 'See it on Open Library' });
  await expect(link).toHaveAttribute('href', 'https://openlibrary.org/works/OL59730W');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  // Pick the first: the usual correct-and-untick box, the year marked as the first edition's.
  await p.getByRole('button', { name: 'Use this one: Glory Road', exact: true }).click();
  const result = p.locator('[data-book-result]');
  await expect(result.getByLabel('Title', { exact: true })).toHaveValue('Glory Road');
  await expect(result.getByLabel('Authors', { exact: true })).toHaveValue('Robert A. Heinlein');
  await expect(result.getByLabel('Year', { exact: true })).toHaveValue('1963');
  await expect(result).toContainText('The year it was first published: change it to your copy’s.');
  const publisher = result.getByLabel('Publisher', { exact: true });
  await expect(publisher).toHaveValue('');
  expect(sent).toHaveLength(1);

  await publisher.fill("G. P. Putnam's Sons");
  await result.getByRole('button', { name: 'Fill in' }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toEqual({
    path: `/api/items/${ITEM}/isbn/fill`,
    body: {
      categoryId: 'CAT1',
      title: 'Glory Road',
      authors: ['Robert A. Heinlein'],
      year: '1963',
      publisher: "G. P. Putnam's Sons",
    },
  });
});

test('a Library of Congress number Open Library refuses is explained', async ({ page: p }) => {
  await harness(p, () => ({
    status: 400,
    body: { error: 'invalid', reason: 'not_an_lccn' },
  }));
  await p.getByLabel(/Library of Congress number/).fill('nope');
  await p.getByRole('button', { name: 'Search' }).click();
  await expect(message(p)).toHaveText(
    "That isn't a Library of Congress number: it looks like 63-16185 or 63016185 (sometimes with letters first).",
  );
});

test('the box passes axe with candidates showing', async ({ page: p }) => {
  await harness(p);
  await p.getByLabel('Title', { exact: true }).fill('Glory Road');
  await p.getByRole('button', { name: 'Search' }).click();
  await expect(p.locator('[data-book-candidates] > li')).toHaveCount(2);
  await p.getByRole('button', { name: 'Use this one: Glory Road', exact: true }).click();
  const axe = await new AxeBuilder({ page: p }).include('[data-book-search]').analyze();
  expect(axe.violations).toEqual([]);
});
