/**
 * "Rebuild every public file" (M7 step 6; D-100's re-make for all) in real
 * browsers. As in photo-pipeline.spec.ts, the built admin can't be signed in
 * to locally (Cloudflare Access), so this serves a minimal copy of the
 * Watermark page's markup from an intercepted origin, with the REAL built
 * admin script and the REAL admin security headers (CSP, Trusted Types), and
 * stubs the admin API: the server side (which photos are left, the start
 * marker, swapping files, captions) is covered by the core unit tests.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { type Page, type Route } from '@playwright/test';
import { expect, test } from './test.ts';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { parseJpeg } from '../../packages/core/src/media/jpeg.ts';
import { uploadPlan, verifyPart } from '../../packages/core/src/media/index.ts';

const ORIGIN = 'http://admin.rebuild-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');
const MASTER = readFileSync(path.join(import.meta.dirname, 'fixtures/seed-0.jpg'));
const SIZE = parseJpeg(new Uint8Array(MASTER));
const TEXT = '© Oddacious · example.org';
const P1 = '01J00000000000000000PHOTO1';
const P2 = '01J00000000000000000PHOTO2';
const BROKEN = '01J00000000000000000BROKEN';

test.describe.configure({ timeout: 180_000 });

/** The built page script: the one that runs the watermark job. */
function jobScript(): string {
  const name = readdirSync(ASSETS).find(
    (f) =>
      f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes('data-rb-start'),
  );
  if (!name) throw new Error('Build the admin first (npm run build).');
  return name;
}

const PAGE = (script: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Rebuild harness</title>
<script type="module" src="/_astro/${script}"></script></head>
<body><main><div data-watermark-job>
  <button type="button" data-wm-start aria-disabled="true" data-why="Nothing to re-make." data-photos="[]" data-videos="[]">Re-make them</button>
  <button type="button" data-rb-start>Carry on</button>
  <button type="button" data-rb-restart>Start again from the beginning</button>
  <button type="button" data-wm-stop hidden>Stop after this one</button>
  <progress data-wm-progress max="1" value="0" hidden></progress>
  <p data-wm-message role="status" aria-live="polite"></p>
  <ul data-wm-errors></ul>
</div></main></body></html>`;

interface Capture {
  rebuildBodies: unknown[];
  remade: string[];
  uploads: Map<string, Map<string, Buffer>>;
  finalized: Map<string, unknown>;
  violations: string[];
}

async function harness(page: Page, left: string[]): Promise<Capture> {
  const capture: Capture = {
    rebuildBodies: [],
    remade: [],
    uploads: new Map(),
    finalized: new Map(),
    violations: [],
  };
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const script = jobScript();
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      console.error(`CSP-VIOLATION ${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  page.on('console', (m) => {
    if (/CSP-VIOLATION|Content Security Policy|Trusted Type/i.test(m.text()))
      capture.violations.push(m.text());
  });
  page.on('pageerror', (e) => capture.violations.push(`pageerror: ${e.message}`));
  const plan = uploadPlan(SIZE.width, SIZE.height).filter((p) => p.role !== 'original');

  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const json = (status: number, body: unknown) =>
      route.fulfill({
        status,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    if (url.pathname === '/')
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: PAGE(script),
      });
    if (url.pathname.startsWith('/_astro/')) {
      const file = path.join(ASSETS, path.basename(url.pathname));
      const type = file.endsWith('.wasm')
        ? 'application/wasm'
        : file.endsWith('.ttf')
          ? 'font/ttf'
          : file.endsWith('.css')
            ? 'text/css'
            : 'text/javascript';
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': type },
        body: readFileSync(file),
      });
    }
    // The CSRF contract every admin write must meet (SEC-04).
    if (req.method() !== 'GET') expect(req.headers()['x-cg-request']).toBe('1');
    if (req.method() === 'POST' && url.pathname === '/api/watermark/rebuild') {
      capture.rebuildBodies.push(req.postDataJSON());
      return json(200, { since: '2026-12-05T10:00:00.000Z', photos: left, videos: [] });
    }
    const remake = /^\/api\/media\/([0-9A-Z]{26})\/remake$/.exec(url.pathname);
    if (req.method() === 'POST' && remake?.[1]) {
      if (remake[1] === BROKEN) return json(404, { error: 'not_found' });
      capture.remade.push(remake[1]);
      return json(201, {
        uploadId: `u${remake[1].slice(-25)}`.toLowerCase(),
        width: SIZE.width,
        height: SIZE.height,
        parts: plan,
        watermark: TEXT,
      });
    }
    if (req.method() === 'GET' && url.pathname.startsWith('/media/original/'))
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'image/jpeg' },
        body: MASTER,
      });
    const put = /^\/api\/uploads\/([a-z0-9]{26})\/([a-z0-9]+)$/.exec(url.pathname);
    if (req.method() === 'PUT' && put?.[1] && put[2]) {
      const files = capture.uploads.get(put[1]) ?? new Map<string, Buffer>();
      files.set(put[2], req.postDataBuffer() ?? Buffer.alloc(0));
      capture.uploads.set(put[1], files);
      return json(200, { name: put[2] });
    }
    const fin = /^\/api\/uploads\/([a-z0-9]{26})\/finalize$/.exec(url.pathname);
    if (req.method() === 'POST' && fin?.[1]) {
      capture.finalized.set(fin[1], req.postDataJSON());
      return json(200, { mediaId: 'x', replaced: 3 });
    }
    return route.fulfill({ status: 404, headers, body: 'Not found\n' });
  });
  await page.goto(`${ORIGIN}/`);
  return capture;
}

test('carries on with what the server says is left, re-making every public size', async ({
  page,
}) => {
  const capture = await harness(page, [P1, BROKEN, P2]);
  await page.getByRole('button', { name: 'Carry on' }).click();
  await expect(page.getByRole('status')).toContainText('Done: 2 re-made, 1 failed', {
    timeout: 150_000,
  });
  expect(capture.rebuildBodies).toEqual([{ restart: false }]);
  expect(capture.remade).toEqual([P1, P2]);
  const plan = uploadPlan(SIZE.width, SIZE.height).filter((p) => p.role !== 'original');
  for (const [uploadId, files] of capture.uploads) {
    // Every public size, never a new master; each one what the server accepts.
    expect([...files.keys()].sort()).toEqual(plan.map((p) => p.name).sort());
    for (const p of plan)
      expect(verifyPart(new Uint8Array(files.get(p.name) as Buffer), p), p.name).toEqual({
        ok: true,
      });
    expect(capture.finalized.get(uploadId)).toEqual({ watermark: TEXT });
  }
  expect(capture.finalized.size).toBe(2);
  // The failure is listed by its ID and skipped; the others carried on.
  await expect(page.locator('[data-wm-errors] li')).toHaveCount(1);
  await expect(page.locator('[data-wm-errors] li')).toContainText(BROKEN);
  expect(capture.violations).toEqual([]);
});

test('"Start again from the beginning" asks first, then restarts the rebuild', async ({ page }) => {
  const capture = await harness(page, []);
  page.once('dialog', (d) => void d.dismiss());
  await page.getByRole('button', { name: 'Start again from the beginning' }).click();
  await page.waitForTimeout(300);
  expect(capture.rebuildBodies).toEqual([]);
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Start again from the beginning' }).click();
  await expect(page.getByRole('status')).toContainText('Done: 0 re-made');
  expect(capture.rebuildBodies).toEqual([{ restart: true }]);
  expect(capture.violations).toEqual([]);
});
