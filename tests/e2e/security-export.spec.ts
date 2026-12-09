/**
 * Train 4 lane H: the Security page's Download CSV form. Like
 * category-picker.spec.ts, this serves the form's markup (as security.astro
 * renders it) with the REAL built admin script and the real admin security
 * headers (the built admin needs Cloudflare Access). The server side
 * (range rules, same-origin only, the record, no-store, the file itself) is
 * covered by packages/core/test/security-export.test.ts.
 *
 * The "say why" rule: a blocked download says exactly why next to the box,
 * focuses it, and sends nothing; nothing is silently disabled.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.security-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');

function builtScript(marker: string): string {
  const name = readdirSync(ASSETS).find(
    (f) => f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes(marker),
  );
  if (!name) throw new Error(`No built admin script has "${marker}": run npm run build.`);
  return name;
}

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** As security.astro renders the Download CSV card (with a visitor open). */
const FORM = (from: string, to: string) => `
<form method="get" action="/api/security/export" novalidate data-security-export
  data-max-requests="31" data-max-findings="366">
  <fieldset aria-describedby="export-kind-error">
    <legend>What</legend>
    <label><input type="radio" name="kind" value="requests" checked /> Requests</label>
    <label><input type="radio" name="kind" value="findings" /> Findings</label>
    <p id="export-kind-error" class="message error" data-error-for="kind" role="alert"></p>
  </fieldset>
  <label for="export-from">First day</label>
  <input id="export-from" name="from" type="date" value="${from}" aria-describedby="export-from-error" />
  <p id="export-from-error" class="message error" data-error-for="from" role="alert"></p>
  <label for="export-to">Last day (included)</label>
  <input id="export-to" name="to" type="date" value="${to}" aria-describedby="export-to-error" />
  <p id="export-to-error" class="message error" data-error-for="to" role="alert"></p>
  <label><input type="checkbox" name="visitor" value="198.51.100.9" checked /> Only 198.51.100.9</label>
  <div class="actions"><button type="submit">Download CSV</button></div>
  <p class="message" data-export-status role="status"></p>
</form>`;

async function harness(p: Page, body: string, downloads: URL[]): Promise<void> {
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const script = builtScript('data-export-status');
  await p.route(`${ORIGIN}/**`, async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Security harness</title>
<script type="module" src="/_astro/${script}"></script></head>
<body><main><h1>Security</h1>${body}</main></body></html>`,
      });
    }
    if (url.pathname.startsWith('/_astro/')) {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/javascript' },
        body: readFileSync(path.join(ASSETS, path.basename(url.pathname))),
      });
    }
    if (url.pathname === '/api/security/export') {
      downloads.push(url);
      return route.fulfill({
        status: 200,
        headers: {
          ...headers,
          'content-type': 'text/csv; charset=utf-8',
          'cache-control': 'no-store',
          'content-disposition':
            'attachment; filename="security-log-test-contains-IP-addresses.csv"',
        },
        body: 'Security log: test\r\nEnd of file: 0 rows, complete.\r\n',
      });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await p.goto(`${ORIGIN}/`);
}

test('a range too long says why next to the first day, focuses it and downloads nothing', async ({
  page: p,
}) => {
  const downloads: URL[] = [];
  await harness(p, FORM(day(-40), day(0)), downloads);
  const from = p.getByLabel('First day');
  await p.getByRole('button', { name: 'Download CSV' }).click();
  const why =
    'That’s 41 days; one download of requests covers at most 31. Choose a later first day, or download it in parts.';
  await expect(p.locator('#export-from-error')).toHaveText(why);
  await expect(from).toHaveAccessibleDescription(why);
  await expect(from).toHaveAttribute('aria-invalid', 'true');
  await expect(from).toBeFocused();
  // The button was never disabled, and nothing was asked of the server.
  await expect(p.getByRole('button', { name: 'Download CSV' })).toBeEnabled();
  expect(downloads).toEqual([]);

  // Findings may cover 41 days: after switching, the next try goes, and the old message goes.
  await p.getByLabel('Findings').check();
  const download = p.waitForEvent('download');
  await p.getByRole('button', { name: 'Download CSV' }).click();
  expect((await download).suggestedFilename()).toBe('security-log-test-contains-IP-addresses.csv');
  expect(downloads).toHaveLength(1);
  const sent = downloads[0]?.searchParams;
  expect(sent?.get('kind')).toBe('findings');
  expect(sent?.get('from')).toBe(day(-40));
  expect(sent?.get('to')).toBe(day(0));
  expect(sent?.get('visitor')).toBe('198.51.100.9');
  await expect(p.locator('[data-export-status]')).toContainText('Your download should start');
  await expect(p.locator('#export-from-error')).toHaveText('');
});

test('every problem is shown at its own box: order, future and missing days', async ({
  page: p,
}) => {
  const downloads: URL[] = [];
  await harness(p, FORM(day(0), day(-1)), downloads);
  const button = p.getByRole('button', { name: 'Download CSV' });
  await button.click();
  await expect(p.locator('#export-from-error')).toHaveText(
    'The first day must be on or before the last day.',
  );

  await p.getByLabel('Last day (included)').fill(day(1));
  // Changing a box clears its own message only.
  await expect(p.locator('#export-from-error')).not.toHaveText('');
  await button.click();
  await expect(p.locator('#export-to-error')).toHaveText(
    'The last day can’t be after today (UTC).',
  );
  await expect(p.getByLabel('Last day (included)')).toBeFocused();

  await p.getByLabel('First day').fill('');
  await p.getByLabel('Last day (included)').fill('');
  await button.click();
  await expect(p.locator('#export-from-error')).toHaveText('Choose the first day.');
  await expect(p.locator('#export-to-error')).toHaveText('Choose the last day.');
  await expect(p.getByLabel('First day')).toBeFocused();
  expect(downloads).toEqual([]);

  const axe = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
    .analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
});
