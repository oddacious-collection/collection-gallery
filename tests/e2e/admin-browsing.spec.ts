/**
 * Admin browsing (Train 1): the review scroll's "Load more" and the "Needs
 * fixing" marks. Like tags-ui.spec.ts, this serves the admin's markup with
 * the REAL built admin scripts and stylesheets (apps/admin/dist) under the
 * real admin security headers (CSP with Trusted Types), and answers the API
 * itself: the built admin needs Cloudflare Access. It runs in every project,
 * the iPhone one included (the scroll is phone-first).
 *
 * The pages' queries (Browse counts, filters, the way back) are tested in
 * packages/core/test/admin-browse.test.ts.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.browsing-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');

/** The built admin files of one type that contain `marker`. */
function built(ext: '.js' | '.css', marker: string): string[] {
  const names = readdirSync(ASSETS).filter(
    (f) => f.endsWith(ext) && readFileSync(path.join(ASSETS, f), 'utf8').includes(marker),
  );
  if (names.length === 0)
    throw new Error(`No built admin ${ext} has "${marker}": run npm run build.`);
  return names;
}

function fixMark(id: string, note = ''): string {
  const marked = note !== '';
  return `
  <section class="fix-mark" aria-labelledby="fix-h-${id}" data-fix-mark data-item-id="${id}" data-marked="${marked ? 1 : 0}">
    <h3 id="fix-h-${id}">Fix later <span class="badge fix" data-fix-badge ${marked ? '' : 'hidden'}>Needs fixing</span></h3>
    <form data-fix-form>
      <label for="fix-note-${id}">What needs fixing (optional, only you see it)</label>
      <textarea id="fix-note-${id}" name="note" rows="2" maxlength="500">${note}</textarea>
      <div class="actions">
        <button type="submit" ${marked ? '' : 'class="primary"'} data-fix-save>${marked ? 'Save note' : 'Mark as needing a fix'}</button>
        <button type="button" data-fix-clear ${marked ? '' : 'hidden'}>Fixed</button>
      </div>
      <p class="message" data-fix-status role="status" aria-live="polite"></p>
    </form>
  </section>`;
}

function card(id: string, title: string): string {
  return `
  <li class="scroll-card" id="item-${id}" data-scroll-card>
    <p class="scroll-nophoto">No photo yet</p>
    <div class="scroll-body">
      <h2><a href="/items/${id}?back=%2Freview%2Fscroll%23item-${id}">${title}</a></h2>
      <p><span class="badge draft">Draft</span></p>
      <p class="hint">No category yet</p>
      ${fixMark(id)}
      <div class="actions"><a class="button-link" href="/items/${id}">Edit<span class="visually-hidden"> ${title}</span></a></div>
    </div>
  </li>`;
}

function scrollPage(scripts: string[], css: string[], cards: string, next: string | null): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Review scroll harness</title>
${css.map((c) => `<link rel="stylesheet" href="/_astro/${c}">`).join('\n')}
${scripts.map((s) => `<script type="module" src="/_astro/${s}"></script>`).join('\n')}</head>
<body><main>
<h1>Review scroll</h1>
<ol class="scroll-list" data-scroll-list>${cards}</ol>
<p class="hint scroll-more" data-scroll-status role="status" aria-live="polite"></p>
<nav class="filters scroll-more" aria-label="Pages" data-scroll-more>
  <span class="hint">Page ${next ? 1 : 2} of 2</span>
  ${next ? `<a href="${next}" rel="next" data-load-more>Next page →</a>` : ''}
</nav>
</main></body></html>`;
}

interface Sent {
  method: string;
  id: string;
  body: unknown;
}

/** Serves the scroll (page 1: A and B; page 2: B again and C) and records the marks sent. */
async function harness(p: Page, reply: (s: Sent) => number = () => 200): Promise<Sent[]> {
  const sent: Sent[] = [];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const scripts = [
    ...new Set([...built('.js', 'data-fix-form'), ...built('.js', 'data-scroll-card')]),
  ];
  // The admin's own stylesheet and this feature's (colours count for axe).
  const css = [...new Set([...built('.css', '.item-list'), ...built('.css', 'scroll-card')])];
  await p.route(`${ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/') {
      const second = url.searchParams.get('page') === '2';
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: second
          ? scrollPage(scripts, css, card('B', 'Second item') + card('C', 'Third item'), null)
          : scrollPage(
              scripts,
              css,
              card('A', 'First item') + card('B', 'Second item'),
              '/?page=2',
            ),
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
    const fix = /^\/api\/items\/([A-Z]+)\/fix$/.exec(url.pathname);
    if (fix && (req.method() === 'PUT' || req.method() === 'DELETE')) {
      expect(req.headers()['x-cg-request']).toBe('1'); // the CSRF contract (SEC-04)
      const s = { method: req.method(), id: fix[1] ?? '', body: req.postDataJSON() as unknown };
      sent.push(s);
      const status = reply(s);
      return route.fulfill({
        status,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(
          status === 200 ? { marked: s.method === 'PUT' } : { error: 'invalid' },
        ),
      });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  return sent;
}

/** Fails the test on any CSP or Trusted Types violation. */
function watchCsp(p: Page): string[] {
  const problems: string[] = [];
  p.on('console', (m) => {
    if (/content security policy|trusted ?type/i.test(m.text())) problems.push(m.text());
  });
  p.on('pageerror', (e) => problems.push(e.message));
  return problems;
}

test('mark two items with notes and clear one, by keyboard only', async ({ page: p }) => {
  const sent = await harness(p);
  const problems = watchCsp(p);
  await p.goto(`${ORIGIN}/`);
  const a = p.locator('#item-A');
  const b = p.locator('#item-B');

  // A: type a note, save with Ctrl+Enter.
  await a.getByLabel('What needs fixing').focus();
  await p.keyboard.type('Photo is blurry');
  await p.keyboard.press('Control+Enter');
  await expect(a.getByRole('status').first()).toHaveText('Marked as needing a fix.');
  await expect(a.locator('[data-fix-badge]')).toBeVisible();
  await expect(a.getByRole('button', { name: 'Save note' })).toBeVisible();

  // B: type a note, Tab to the button, Enter.
  await b.getByLabel('What needs fixing').focus();
  await p.keyboard.type('Wrong date');
  await p.keyboard.press('Tab');
  await expect(b.getByRole('button', { name: 'Mark as needing a fix' })).toBeFocused();
  await p.keyboard.press('Enter');
  await expect(b.locator('[data-fix-badge]')).toBeVisible();

  // A is fixed: its mark goes, and the keyboard stays on the card.
  await a.getByRole('button', { name: 'Fixed' }).focus();
  await p.keyboard.press('Enter');
  await expect(a.locator('[data-fix-badge]')).toBeHidden();
  await expect(a.getByRole('button', { name: 'Fixed' })).toBeHidden();
  await expect(a.getByRole('button', { name: 'Mark as needing a fix' })).toBeFocused();
  await expect(a.getByLabel('What needs fixing')).toHaveValue('');

  expect(sent).toEqual([
    { method: 'PUT', id: 'A', body: { note: 'Photo is blurry' } },
    { method: 'PUT', id: 'B', body: { note: 'Wrong date' } },
    { method: 'DELETE', id: 'A', body: null },
  ]);
  expect(problems).toEqual([]);
});

test('"Load more" appends the next page in place, once per item, under the admin CSP', async ({
  page: p,
}) => {
  const sent = await harness(p);
  const problems = watchCsp(p);
  await p.goto(`${ORIGIN}/`);
  // With the script, the plain link becomes a button.
  await expect(p.getByRole('link', { name: 'Next page →' })).toBeHidden();
  const more = p.getByRole('button', { name: 'Load more' });
  await more.focus();
  await p.keyboard.press('Enter');
  await expect(p.locator('[data-scroll-card]')).toHaveCount(3);
  await expect(p.locator('#item-B')).toHaveCount(1);
  await expect(p.locator('[data-scroll-status]')).toHaveText(
    '1 more item added below. That was the last page.',
  );
  await expect(more).toHaveCount(0);
  // The new card works like the others: marking saves at once.
  const c = p.locator('#item-C');
  await expect(c.getByRole('heading', { name: 'Third item' }).getByRole('link')).toBeFocused();
  await c.getByLabel('What needs fixing').fill('Needs a second photo');
  await c.getByRole('button', { name: 'Mark as needing a fix' }).click();
  await expect(c.locator('[data-fix-badge]')).toBeVisible();
  expect(sent).toEqual([{ method: 'PUT', id: 'C', body: { note: 'Needs a second photo' } }]);
  expect(problems).toEqual([]);
});

test('a refused note says why and changes nothing', async ({ page: p }) => {
  await harness(p, () => 400);
  await p.goto(`${ORIGIN}/`);
  const a = p.locator('#item-A');
  await a.getByLabel('What needs fixing').fill('x');
  await a.getByRole('button', { name: 'Mark as needing a fix' }).click();
  await expect(a.locator('[data-fix-status]')).toHaveText(
    'Please check the note: at most 500 characters.',
  );
  await expect(a.locator('[data-fix-badge]')).toBeHidden();
});

test('the review scroll has no accessibility violations', async ({ page: p }) => {
  await harness(p);
  await p.goto(`${ORIGIN}/`);
  await expect(p.getByRole('button', { name: 'Load more' })).toBeVisible();
  const results = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations).toEqual([]);
});
