/**
 * The spreadsheet page (IMP-06, D-71; M2 step 8) in real browsers: the REAL
 * built script under the REAL admin headers (CSP, Trusted Types), with the
 * sheet API stubbed. Checks what the browser sends: formula protection
 * removed, previews in batches of at most 50 rows, saves in batches of at
 * most 10 (D1 allows 1,000 queries per request; a saved row takes ~18). The
 * server side is covered by the core unit tests in workerd.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { type Page, type Route } from '@playwright/test';
import { expect, test } from './test.ts';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { SHEET_APPLY_BATCH, SHEET_BATCH, writeCsv } from '../../packages/core/src/import/index.ts';

const ORIGIN = 'http://admin.sheet-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');

function sheetScript(): string {
  const name = readdirSync(ASSETS).find(
    (f) =>
      f.endsWith('.js') &&
      readFileSync(path.join(ASSETS, f), 'utf8').includes('data-sheet-preview'),
  );
  if (!name) throw new Error('Build the admin first (npm run build).');
  return name;
}

const PAGE = (script: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Sheet harness</title>
<script type="module" src="/_astro/${script}"></script></head>
<body><main>
<section data-sheet>
  <label for="sheet-file">The edited file</label>
  <input id="sheet-file" type="file" data-sheet-file>
  <button type="button" data-sheet-preview>Preview the changes</button>
  <p data-sheet-message role="status"></p>
</section>
<section data-sheet-result hidden>
  <h2 data-sheet-result-heading>3. What will change</h2>
  <p data-sheet-totals></p>
  <button type="button" data-sheet-apply hidden>Apply these changes</button>
  <p data-sheet-progress role="status"></p>
  <ol data-sheet-report></ol>
</section>
</main></body></html>`;

interface Sent {
  mode: 'preview' | 'apply';
  columns: string[];
  rows: { line: number; cells: Record<string, string | string[]> }[];
}

async function harness(page: Page) {
  const sent: Sent[] = [];
  const violations: string[] = [];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const script = sheetScript();
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      console.error(`CSP-VIOLATION ${e.violatedDirective} ${e.sourceFile}:${e.lineNumber}`);
    });
  });
  page.on('console', (m) => {
    if (/CSP-VIOLATION|Content Security Policy|Trusted Type/i.test(m.text())) {
      violations.push(m.text());
    }
  });
  page.on('pageerror', (e) => violations.push(`pageerror: ${e.message}`));
  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/') {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: PAGE(script),
      });
    }
    if (url.pathname.startsWith('/_astro/')) {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/javascript' },
        body: readFileSync(path.join(ASSETS, path.basename(url.pathname))),
      });
    }
    if (req.method() === 'POST' && url.pathname === '/api/items/sheet') {
      expect(req.headers()['x-cg-request']).toBe('1');
      const body = req.postDataJSON() as Sent;
      sent.push(body);
      const results = body.rows.map((r) => ({
        line: r.line,
        action: 'create',
        title: String(r.cells['title'] ?? ''),
        changes: [{ field: 'title', from: '', to: String(r.cells['title'] ?? '') }],
        errors: [],
        ...(body.mode === 'apply' ? { applied: true, itemId: `01J0SHEET${r.line}` } : {}),
      }));
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ results }),
      });
    }
    return route.fulfill({ status: 404, headers, body: 'Not found\n' });
  });
  await page.goto(`${ORIGIN}/`);
  return { sent, violations };
}

test('previews in batches of 50, saves in batches of 10, formula protection removed', async ({
  page,
}) => {
  const { sent, violations } = await harness(page);
  const titles = Array.from({ length: 63 }, (_, i) => (i === 0 ? '=Not a formula' : `Row ${i}`));
  const csv = writeCsv([['title', 'tags'], ...titles.map((t) => [t, 'a; b'])]);
  expect(csv).toContain("'=Not a formula");
  await page.setInputFiles('[data-sheet-file]', {
    name: 'items.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  await page.click('[data-sheet-preview]');
  await expect(page.locator('[data-sheet-totals]')).toHaveText(
    '63 new, 0 changed, 0 unchanged, 0 with problems.',
  );
  const previews = sent.filter((s) => s.mode === 'preview');
  expect(previews.map((s) => s.rows.length)).toEqual([SHEET_BATCH, 63 - SHEET_BATCH]);
  expect(previews[0]?.rows[0]).toEqual({
    line: 2,
    cells: { title: '=Not a formula', tags: 'a; b' },
  });

  await page.click('[data-sheet-apply]');
  await expect(page.locator('[data-sheet-totals]')).toHaveText('Saved 63 rows.');
  const applies = sent.filter((s) => s.mode === 'apply');
  expect(applies.every((s) => s.rows.length <= SHEET_APPLY_BATCH)).toBe(true);
  expect(applies.reduce((n, s) => n + s.rows.length, 0)).toBe(63);
  // Saving twice would create everything twice: the button is gone until a new preview.
  await expect(page.locator('[data-sheet-apply]')).toBeHidden();
  expect(violations).toEqual([]);
});
