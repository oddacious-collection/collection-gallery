/**
 * Admin Worker, built and running in local workerd with no Cloudflare Access
 * in front. TST-03 AC: every route — pages, endpoints and static assets —
 * rejects requests with no or invalid Access JWT, with generic errors and full
 * security headers. (The valid-token path is covered by the core unit tests,
 * which sign tokens with a local key.)
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './test.ts';
import { ADMIN, expectSecurityHeaders } from './helpers.ts';

// An unsigned (`alg: none`) token claiming to be the local test admin. Built at
// runtime so secret scanners don't mistake a test fixture for a real JWT.
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const FORGED = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ email: 'owner@example.com', exp: 9999999999 })}.`;

const routes = [
  '/',
  '/robots.txt',
  '/no-such-page',
  '/_astro/',
  '/.well-known/x',
  '/tools/move-report',
  '/api/move-report',
  // Train 4 lane H: the security log's CSV download (IP addresses).
  '/api/security/export?kind=requests&from=2026-12-01&to=2026-12-07',
  '/api/watermark/rebuild',
  // Train 5 lane I: captions edited in place (the text, and the video beside it).
  '/api/media/01ARZ3NDEKTSV4RRFFQ69G5FAV/captions',
  '/media/video/01ARZ3NDEKTSV4RRFFQ69G5FAV',
];

test.describe('admin rejects unauthenticated requests (TST-03)', () => {
  for (const path of routes) {
    test(`GET ${path} without a token → 403`, async ({ request }) => {
      const res = await request.get(`${ADMIN}${path}`);
      expect(res.status()).toBe(403);
      expect(await res.text()).toBe('Forbidden\n');
      expectSecurityHeaders(res, 'admin');
    });
  }

  test('real built static assets are not served without a token', async ({ request }) => {
    // run_worker_first: assets go through the JWT check too (SEC-03).
    const dir = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');
    const assets = readdirSync(dir);
    expect(assets.length).toBeGreaterThan(0);
    for (const name of assets) {
      const res = await request.get(`${ADMIN}/_astro/${name}`);
      expect(res.status(), name).toBe(403);
    }
  });

  test('the admin ships its third-party notices (D-95), behind Access like everything else', async ({
    request,
  }) => {
    const file = path.join(
      import.meta.dirname,
      '../../apps/admin/dist/client/third-party-notices.txt',
    );
    const text = readFileSync(file, 'utf8');
    expect(text).toMatch(/^Third-party software notices: the admin\n/);
    for (const name of ['astro', 'mediabunny', '@jsquash/webp', 'jose', 'Inter (font)']) {
      expect(text).toContain(`\n- ${name} `);
    }
    expect(text).toContain('SIL OPEN FONT LICENSE');
    expect(text).toContain('Mozilla Public License');
    // Nothing from the machine that built it (a licence may mention node_modules in prose).
    expect(text).not.toMatch(/[A-Z]:[\\/]|\/home\/|\/Users\/|[\\/]node_modules[\\/]/);
    const res = await request.get(`${ADMIN}/third-party-notices.txt`);
    expect(res.status()).toBe(403);
  });

  test('every admin page offers Sign out (ASVS V7.4.4)', () => {
    // The built admin can't be signed in to locally (D-52), so the shipped
    // server code is checked instead: the one layout every page uses carries
    // Access's own sign-out link.
    const dir = path.join(import.meta.dirname, '../../apps/admin/dist/server');
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) =>
      f.endsWith('.mjs'),
    );
    const hits = files.filter((f) =>
      readFileSync(path.join(dir, f), 'utf8').includes('href="/cdn-cgi/access/logout"'),
    );
    expect(hits.length).toBeGreaterThan(0);
  });

  test('a forged (unsigned) token → 403', async ({ request }) => {
    const res = await request.get(`${ADMIN}/`, {
      headers: { 'Cf-Access-Jwt-Assertion': FORGED },
    });
    expect(res.status()).toBe(403);
    expectSecurityHeaders(res, 'admin');
  });

  test('a state-changing request without a token → 403', async ({ request }) => {
    const res = await request.post(`${ADMIN}/`, { data: 'x' });
    expect(res.status()).toBe(403);
  });

  test('the browser sees a generic page, no cookies, nothing cacheable', async ({
    page,
    context,
  }) => {
    const res = await page.goto(`${ADMIN}/`);
    expect(res?.status()).toBe(403);
    expect(await res?.headerValue('cache-control')).toBe('no-store');
    await expect(page.locator('body')).toHaveText('Forbidden');
    expect(await context.cookies()).toEqual([]);
  });
});
