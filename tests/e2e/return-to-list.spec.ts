/**
 * Train 12: Publish, Make private, Back to draft and Save and close in the
 * item editor return to the list the owner came from (Drafts, a filtered
 * list, Browse, the review scroll or queue), never to another site.
 *
 * The built admin can't be signed in to locally (Cloudflare Access), so like
 * say-why.spec.ts this serves the editor's buttons with the REAL built admin
 * script under the real admin security headers (CSP, Trusted Types) and
 * answers the API itself. The buttons' targets come from the same core
 * functions the editor page uses (returnAfterChange, safeReturnPath), fed the
 * `back` value from the harness page's own address, as the page reads it.
 * The confirmation banner and the list links are tested in
 * packages/core/test/admin-browse.test.ts.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { type Page, type Route } from '@playwright/test';
import {
  DEFAULT_RETURN,
  returnAfterChange,
  safeReturnPath,
} from '../../packages/core/src/admin/browse.ts';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.return-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');
const ITEM = '01HZZZZZZZZZZZZZZZZZZZZ1TE';

/** The built script whose text includes `marker`. */
function script(marker: string): string {
  const name = readdirSync(ASSETS).find(
    (f) => f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes(marker),
  );
  if (!name) throw new Error('Build the admin first (npm run build).');
  return name;
}

const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/** The editor's Visibility buttons and save bar, as the page renders them for `back`. */
function editor(back: string | null): string {
  const then = esc(`redirect:${returnAfterChange(back, ITEM)}`);
  const close = esc(safeReturnPath(back)?.href ?? DEFAULT_RETURN);
  return `
<p><a href="${close}" data-back-link>← Back</a></p>
<section class="card"><h2>Visibility</h2><div class="actions">
  <button class="primary" data-api="/api/items/${ITEM}/status" data-body='{"status":"public"}' data-then="${then}">Publish</button>
  <button data-api="/api/items/${ITEM}/status" data-body='{"status":"private"}' data-then="${then}">Make private</button>
  <button data-api="/api/items/${ITEM}/status" data-body='{"status":"draft"}' data-then="${then}">Back to draft</button>
</div></section>
<form class="card" data-api="/api/items/${ITEM}" data-method="PATCH" data-label="Details">
  <label for="title">Title</label><input id="title" name="title" value="Seymchan" />
  <p data-api-message role="status"></p>
</form>
<div class="save-bar" data-save-bar data-nothing-why="Nothing to save.">
  <p data-save-status role="status">All changes saved.</p>
  <div class="actions">
    <button type="button" data-save-all aria-disabled="true" data-why="Nothing to save.">Save</button>
    <button type="button" class="primary" data-save-close data-href="${close}">Save and close</button>
  </div>
</div>`;
}

/**
 * Serves the editor at /items/ITEM (with whatever `back` its address has),
 * any list page as a stub, and the API. Records every request that left for
 * another origin.
 */
async function open(p: Page, back: string | null): Promise<{ sent: string[]; away: string[] }> {
  const sent: string[] = [];
  const away: string[] = [];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const js = script('data-save-bar');
  await p.route('**/*', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== ORIGIN) {
      away.push(req.url());
      return route.abort();
    }
    if (url.pathname.startsWith('/_astro/')) {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/javascript' },
        body: readFileSync(path.join(ASSETS, path.basename(url.pathname))),
      });
    }
    if (url.pathname.startsWith('/api/')) {
      sent.push(`${req.method()} ${url.pathname} ${req.postData() ?? ''}`);
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ id: ITEM, slug: 'seymchan', status: 'public' }),
      });
    }
    const isEditor = url.pathname === `/items/${ITEM}`;
    const body = isEditor ? editor(url.searchParams.get('back')) : '<p>A list page</p>';
    return route.fulfill({
      status: 200,
      headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Return</title>
${isEditor ? `<script type="module" src="/_astro/${js}"></script>` : ''}</head>
<body><main><h1>${isEditor ? 'Editor' : 'List'}</h1>${body}</main></body></html>`,
    });
  });
  const query = back === null ? '' : `?back=${encodeURIComponent(back)}`;
  await p.goto(`${ORIGIN}/items/${ITEM}${query}`);
  // The script has run: the form is switched to its own checks.
  await expect(p.locator('form')).toHaveJSProperty('noValidate', true);
  return { sent, away };
}

/** The page's path, query and anchor, once it has left the editor. */
async function landed(p: Page): Promise<string> {
  await p.waitForURL((u) => !u.pathname.startsWith(`/items/${ITEM}`));
  const u = new URL(p.url());
  return `${u.pathname}${u.search}${u.hash}`;
}

test('Publish from Drafts lands back on Drafts, with the confirmation', async ({ page: p }) => {
  const { sent } = await open(p, '/items?view=draft');
  await p.getByRole('button', { name: 'Publish' }).click();
  expect(await landed(p)).toBe(`/items?view=draft&changed=${ITEM}`);
  expect(sent).toEqual([`POST /api/items/${ITEM}/status {"status":"public"}`]);
});

test('Make private from a filtered, sorted page of the list returns to that page', async ({
  page: p,
}) => {
  const from = '/items?q=iron+meteorite&cat=01HZZZZZZZZZZZZZZZZZZZZCAT&sort=title&dir=asc&page=2';
  await open(p, from);
  await p.getByRole('button', { name: 'Make private' }).click();
  expect(await landed(p)).toBe(`${from}&changed=${ITEM}`);
});

test('Back to draft from the review scroll keeps its place', async ({ page: p }) => {
  await open(p, '/review/scroll?page=2#item-01ABC');
  await p.getByRole('button', { name: 'Back to draft' }).click();
  expect(await landed(p)).toBe(`/review/scroll?page=2&changed=${ITEM}#item-01ABC`);
});

test('Save and close returns to the filtered list, without a confirmation', async ({ page: p }) => {
  await open(p, '/items?view=draft&missing=tags');
  await p.getByRole('button', { name: 'Save and close' }).click();
  expect(await landed(p)).toBe('/items?view=draft&missing=tags');
});

for (const bad of [
  'https://evil.example/items',
  '//evil.example/items',
  '/\\evil.example/items',
  'javascript:alert(document.domain)',
  '/api/items',
]) {
  test(`a tampered way back (${bad}) falls back to the item list`, async ({ page: p }) => {
    const { away } = await open(p, bad);
    await p.getByRole('button', { name: 'Publish' }).click();
    expect(await landed(p)).toBe(`/items?changed=${ITEM}`);
    expect(away).toEqual([]);
  });
}

test('without a way back, Publish goes to the item list', async ({ page: p }) => {
  await open(p, null);
  await p.getByRole('button', { name: 'Publish' }).click();
  expect(await landed(p)).toBe(`/items?changed=${ITEM}`);
});
