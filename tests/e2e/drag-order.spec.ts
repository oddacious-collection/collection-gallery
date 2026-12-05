/**
 * Desktop drag-and-drop for categories and photos (D-86). Like the photo
 * pipeline test, this serves a minimal copy of the admin markup with the
 * REAL built admin script (apps/admin/dist) and the real admin security
 * headers, and captures the order the script saves. With touch (the iPhone
 * project) nothing is draggable: the ↑/↓ buttons are the way there (D-50).
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.drag-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');

/** The built admin script that holds the drag code. */
function adminScript(): string {
  const name = readdirSync(ASSETS).find(
    (f) => f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes('drag-list'),
  );
  if (!name) throw new Error('Build the admin first (npm run build).');
  return name;
}

const PAGE = (script: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Drag harness</title>
<script type="module" src="/_astro/${script}"></script></head>
<body><main>
<ul class="tree" data-parent-id="">
  <li data-category-id="CAT_A"><div class="node"><strong>Alpha</strong></div></li>
  <li data-category-id="CAT_B"><div class="node"><strong>Beta</strong></div></li>
  <li data-category-id="CAT_C"><div class="node"><strong>Gamma</strong></div></li>
</ul>
<ul class="photos" data-item-id="ITEM1">
  <li data-media-id="M1">one</li>
  <li data-media-id="M2">two</li>
  <li data-media-id="M3">three</li>
</ul>
</main></body></html>`;

async function harness(page: Page): Promise<Array<{ path: string; body: unknown }>> {
  const saved: Array<{ path: string; body: unknown }> = [];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const script = adminScript();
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
    if (req.method() === 'PUT') {
      expect(req.headers()['x-cg-request']).toBe('1'); // the CSRF contract (SEC-04)
      saved.push({ path: url.pathname, body: req.postDataJSON() });
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'application/json' },
        body: '{"ok":true}',
      });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`${ORIGIN}/`);
  return saved;
}

/**
 * Load the page afresh. The script reloads the page itself after a save, and
 * that reload can abort a navigation started at the same moment (seen in
 * Chromium): try again when that happens.
 */
async function fresh(page: Page): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await page.goto(`${ORIGIN}/`);
      return;
    } catch (err) {
      if (attempt >= 3 || !String(err).includes('ERR_ABORTED')) throw err;
    }
  }
}

/** Drag `from` onto the top half of `onto`, as a mouse drag would. */
async function drag(page: Page, from: string, onto: string): Promise<void> {
  await page.evaluate(
    ([a, b]) => {
      const src = document.querySelector<HTMLElement>(a ?? '');
      const dst = document.querySelector<HTMLElement>(b ?? '');
      if (!src || !dst) throw new Error('missing rows');
      const dt = new DataTransfer();
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      const box = dst.getBoundingClientRect();
      dst.dispatchEvent(
        new DragEvent('dragover', {
          bubbles: true,
          cancelable: true,
          clientX: box.left + 5,
          clientY: box.top + 2,
          dataTransfer: dt,
        }),
      );
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    },
    [from, onto],
  );
}

test('dragging saves the new order of categories and photos (mouse only)', async ({
  page,
  isMobile,
}) => {
  const saved = await harness(page);
  const draggable = page.locator('[draggable="true"]');
  if (isMobile) {
    // Touch: nothing is draggable; the buttons do it.
    await expect(draggable).toHaveCount(0);
    return;
  }
  await expect(draggable).toHaveCount(6);

  await drag(page, '[data-category-id="CAT_C"]', '[data-category-id="CAT_A"]');
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]).toEqual({
    path: '/api/categories',
    body: { parentId: null, order: ['CAT_C', 'CAT_A', 'CAT_B'] },
  });

  // The script reloads after saving; start from a freshly loaded page.
  await fresh(page);
  await drag(page, '[data-media-id="M3"]', '[data-media-id="M2"]');
  await expect.poll(() => saved.length).toBe(2);
  expect(saved[1]).toEqual({
    path: '/api/items/ITEM1/media/order',
    body: { order: ['M1', 'M3', 'M2'] },
  });

  // Dropping a row where it was saves nothing.
  await fresh(page);
  await drag(page, '[data-media-id="M1"]', '[data-media-id="M1"]');
  await page.waitForTimeout(300);
  expect(saved).toHaveLength(2);
});
