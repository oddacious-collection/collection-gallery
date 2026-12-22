/**
 * Choosing a category's cover photo (Train 16, D-214): the picker's tiles.
 * Like admin-browsing.spec.ts, this serves the admin's markup with the REAL
 * built admin script and stylesheets under the real admin security headers,
 * and answers the API itself (the built admin needs Cloudflare Access). The
 * queries and checks are tested in packages/core/test/category-cover.test.ts.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.cover-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');
const PAGE = '/categories/CAT/fields';

/** The built admin files of one type that contain `marker`. */
function built(ext: '.js' | '.css', marker: string): string[] {
  const names = readdirSync(ASSETS).filter(
    (f) => f.endsWith(ext) && readFileSync(path.join(ASSETS, f), 'utf8').includes(marker),
  );
  if (names.length === 0)
    throw new Error(`No built admin ${ext} has "${marker}": run npm run build.`);
  return names;
}

const tile = (id: string, photo: number, title: string, badges = '') => `
  <li>
    <button type="button" class="tile-pick" aria-label="Use photo ${photo} of ${title}"
      data-api="/api/categories/CAT/cover" data-method="PUT"
      data-body='{"mediaId":"${id}"}' data-then="redirect:${PAGE}#cover">
      <span class="tile-photo" aria-hidden="true"></span>
      <span class="tile-text"><span class="tile-name">${title}</span></span>
    </button>
    ${badges ? `<p class="tile-badges">${badges}</p>` : ''}
  </li>`;

/** Serves the picker and the category's page, and records what is sent. */
async function harness(p: Page, status = 200): Promise<unknown[]> {
  const sent: unknown[] = [];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const scripts = built('.js', 'photo_not_in_category');
  const css = [...new Set([...built('.css', '.item-list'), ...built('.css', 'tile-pick')])];
  const html = (body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cover harness</title>
${css.map((c) => `<link rel="stylesheet" href="/_astro/${c}">`).join('\n')}
${scripts.map((s) => `<script type="module" src="/_astro/${s}"></script>`).join('\n')}</head>
<body><main>${body}</main></body></html>`;
  await p.route(`${ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const page = (body: string) =>
      route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: html(body),
      });
    if (url.pathname === '/')
      return page(`<h1>Cover photo for Rocks</h1>
<ul class="browse-grid">
${tile('A', 1, 'Seymchan slice', '<span class="badge">Cover now</span>')}
${tile('B', 2, 'Seymchan slice')}
${tile('C', 1, 'Unfinished thing', '<span class="badge draft">Draft</span>')}
</ul>`);
    if (url.pathname === PAGE) return page('<h1>Cover, fields and tags for Rocks</h1>');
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
    if (url.pathname === '/api/categories/CAT/cover' && req.method() === 'PUT') {
      expect(req.headers()['x-cg-request']).toBe('1'); // the CSRF contract (SEC-04)
      sent.push(req.postDataJSON());
      return route.fulfill({
        status,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(
          status === 200 ? { ok: true } : { error: 'invalid', reason: 'photo_not_in_category' },
        ),
      });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  return sent;
}

test('pressing a photo, by keyboard too, saves it and goes back to the category', async ({
  page: p,
}) => {
  const sent = await harness(p);
  await p.goto(`${ORIGIN}/`);
  await p.getByRole('button', { name: 'Use photo 2 of Seymchan slice' }).focus();
  await p.keyboard.press('Enter');
  await expect(p).toHaveURL(`${ORIGIN}${PAGE}#cover`);
  expect(sent).toEqual([{ mediaId: 'B' }]);
});

test('a refused photo says why, next to it, and stays on the page', async ({ page: p }) => {
  await harness(p, 400);
  await p.goto(`${ORIGIN}/`);
  await p.getByRole('button', { name: 'Use photo 1 of Unfinished thing' }).click();
  await expect(p.getByRole('listitem').nth(2)).toContainText("isn't in this category any more");
  await expect(p).toHaveURL(`${ORIGIN}/`);
});

test('the picker has no accessibility violations', async ({ page: p }) => {
  await harness(p);
  await p.goto(`${ORIGIN}/`);
  await expect(p.getByRole('button')).toHaveCount(3);
  const results = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations).toEqual([]);
});
