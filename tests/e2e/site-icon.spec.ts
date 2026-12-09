/**
 * The site icon (2026-12-08): a charcoal T. rex skull on amber. Browsers ask
 * every page for `/favicon.ico`; before this it was a 404 (a console error,
 * and a not-found row in the security log per visitor).
 *
 * Public: static files with the `_headers` policy and a day's cache. Admin:
 * the same files behind Access like everything else (run_worker_first), so
 * locally, with no Access, only the refusal and the built file can be checked.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './test.ts';
import { ADMIN, PUBLIC, expectNoCookies, expectSecurityHeaders } from './helpers.ts';

const root = path.join(import.meta.dirname, '../..');
const source = (app: string, name: string) =>
  readFileSync(path.join(root, 'apps', app, 'public', name));

const ICONS = [
  ['/favicon.ico', /^image\/(x-icon|vnd\.microsoft\.icon)$/],
  ['/apple-touch-icon.png', /^image\/png$/],
] as const;

test.describe('site icon', () => {
  for (const [file, type] of ICONS) {
    test(`public ${file} is served, with the static policy and a day's cache`, async ({
      request,
    }) => {
      const res = await request.get(`${PUBLIC}${file}`);
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type']).toMatch(type);
      expect(Buffer.compare(await res.body(), source('public', file))).toBe(0);
      expectSecurityHeaders(res, 'public', {});
      expect(res.headers()['cache-control']).toBe('public, max-age=86400');
      expectNoCookies(res);
    });
  }

  test('every public page links the icon in its <head>', async ({ page }) => {
    await page.goto(`${PUBLIC}/`);
    const icon = page.locator('head link[rel="icon"]');
    await expect(icon).toHaveAttribute('href', '/favicon.ico');
    await expect(icon).toHaveAttribute('sizes', '16x16 32x32 48x48');
    await expect(page.locator('head link[rel="apple-touch-icon"]')).toHaveAttribute(
      'href',
      '/apple-touch-icon.png',
    );
    // Nothing install-like (D-09).
    await expect(page.locator('head link[rel="manifest"]')).toHaveCount(0);
  });

  test('loading a page and its icon gives no console errors or failed requests', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('response', (res) => {
      if (res.status() >= 400) errors.push(`${res.status()} ${res.url()}`);
    });
    await page.goto(`${PUBLIC}/`);
    await page.waitForLoadState('networkidle');
    // Headless browsers don't always fetch the icon themselves; do it as one would.
    const status = await page.evaluate(async () => (await fetch('/favicon.ico')).status);
    expect(status).toBe(200);
    expect(errors).toEqual([]);
  });

  test('the admin has the same icon, behind Access like everything else', async ({ request }) => {
    for (const [file] of ICONS) {
      expect(Buffer.compare(source('admin', file), source('public', file)), file).toBe(0);
      // It ships in the built admin (served from there once Access lets the owner in).
      const built = readFileSync(path.join(root, 'apps/admin/dist/client', file));
      expect(Buffer.compare(built, source('admin', file)), file).toBe(0);
      const res = await request.get(`${ADMIN}${file}`);
      expect(res.status(), file).toBe(403);
      expectSecurityHeaders(res, 'admin');
    }
  });
});
