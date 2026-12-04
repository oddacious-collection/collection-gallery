/**
 * Media on its own host (M7 step 4, D-66 (7), ABU-03, MED-10, MED-11), against
 * the two-host local setup: pages on PUBLIC, files on MEDIA (a second origin
 * on the same site, as production's `media.` host; scripts/media-host.ts).
 * Staging keeps media on its public host (D-25), so this is the only place,
 * before production, where the cross-origin path runs in real browsers.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './test.ts';
import { MEDIA, PUBLIC, expectNoCookies, expectSecurityHeaders } from './helpers.ts';
import { SEED_MANIFEST, type SeedManifest } from './seed-data.ts';

const manifest = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '../..', SEED_MANIFEST), 'utf8'),
) as SeedManifest;
const KEY = manifest.mediaKeys['seymchan-pallasite-slice']?.variants[0] ?? '';

test.describe('the media host serves files only, and only it does', () => {
  test('a public file: CORS for the public site only, same-site CORP, long browser caching', async ({
    request,
  }) => {
    expect(KEY).not.toBe('');
    const res = await request.get(`${MEDIA}/media/${KEY}`, {
      headers: { origin: PUBLIC, referer: `${PUBLIC}/` },
    });
    expect(res.status()).toBe(200);
    expectSecurityHeaders(res, 'public', { corsOrigin: PUBLIC });
    const h = res.headers();
    // Exactly the public site; never a wildcard, never credentials.
    expect(h['access-control-allow-origin']).toBe(PUBLIC);
    expect(h['access-control-allow-credentials']).toBeUndefined();
    expect(h['cross-origin-resource-policy']).toBe('same-site');
    expect(h['cache-control']).toBe('private, max-age=31536000, immutable');
    expectNoCookies(res);
    // The same fixed answer whoever asks (no echo of another origin).
    const other = await request.get(`${MEDIA}/media/${KEY}`, {
      headers: { origin: 'http://127.0.0.1:9' },
    });
    expect(other.headers()['access-control-allow-origin']).toBe(PUBLIC);
    // Ranges work across hosts too (Safari's video player needs them).
    const part = await request.get(`${MEDIA}/media/${KEY}`, { headers: { range: 'bytes=0-3' } });
    expect(part.status()).toBe(206);
    expect(part.headers()['access-control-allow-origin']).toBe(PUBLIC);
  });

  test('the public host no longer serves files; the media host serves nothing else', async ({
    request,
  }) => {
    const unknown = await request.get(`${MEDIA}/media/0000000000000000000000000a`);
    expect(unknown.status()).toBe(404);
    const notFound = await unknown.text();
    // A real public file asked for on the public host: the same 404 as no file at all.
    const onPublic = await request.get(`${PUBLIC}/media/${KEY}`);
    expect(onPublic.status()).toBe(404);
    expect(await onPublic.text()).toBe(notFound);
    for (const p of ['/', '/robots.txt', '/item/seymchan-pallasite-slice', '/search?q=iron']) {
      const res = await request.get(`${MEDIA}${p}`);
      expect(res.status(), p).toBe(404);
      expect(await res.text(), p).toBe(notFound);
      expectNoCookies(res);
    }
    // Read-only: the contact form doesn't exist there.
    const post = await request.post(`${MEDIA}/contact`, { form: { message: 'x' } });
    expect(post.status()).toBe(405);
  });

  test('hotlinking (MED-11): our pages and the media host itself may ask; other sites may not', async ({
    request,
  }) => {
    const firefox = { 'user-agent': 'Mozilla/5.0 Firefox/150.0' };
    for (const referer of [`${PUBLIC}/item/x`, `${MEDIA}/media/${KEY}`]) {
      const res = await request.get(`${MEDIA}/media/${KEY}`, {
        headers: { ...firefox, referer },
      });
      expect(res.status(), referer).toBe(200);
    }
    const refused = await request.get(`${MEDIA}/media/${KEY}`, {
      headers: { ...firefox, referer: 'http://127.0.0.1:9/page' },
    });
    expect(refused.status()).toBe(403);
    expect(refused.headers()['x-cg-rule']).toBeUndefined();
  });
});

test.describe('pages load their files from the media host', () => {
  test('photos show, with the media host in the CSP and no blocked loads', async ({ page }) => {
    const blocked: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') blocked.push(m.text());
    });
    page.on('requestfailed', (r) => blocked.push(`${r.url()} ${r.failure()?.errorText ?? ''}`));
    const res = await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
    const csp = res?.headers()['content-security-policy'] ?? '';
    expect(csp).toContain(`img-src 'self' ${MEDIA}`);
    expect(csp).toContain(`media-src 'self' ${MEDIA}`);
    const img = page.locator('article img').first();
    expect(await img.getAttribute('src')).toMatch(new RegExp(`^${MEDIA}/media/`));
    await expect
      .poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    expect(blocked).toEqual([]);
  });

  test('a video and its captions load across hosts (CORS, crossorigin)', async ({
    page,
    browserName,
  }) => {
    await page.goto(`${PUBLIC}/item/gibeon-iron-meteorite/photo/2`);
    const video = page.locator('figure video[controls]');
    await expect(video).toHaveAttribute('crossorigin', 'anonymous');
    const track = video.locator('track[kind="captions"]');
    expect(await track.getAttribute('src')).toMatch(new RegExp(`^${MEDIA}/media/`));
    // Turning the captions on makes the browser fetch them with CORS: they
    // load (state 2) only if the media host allowed this page's origin.
    await video.evaluate((v: HTMLVideoElement) => {
      const t = v.textTracks[0];
      if (t) t.mode = 'hidden';
    });
    await expect
      .poll(() => track.evaluate((t: HTMLTrackElement) => t.readyState), { timeout: 10_000 })
      .toBe(2);
    expect(
      await video.evaluate((v: HTMLVideoElement) => v.textTracks[0]?.cues?.length ?? 0),
    ).toBeGreaterThan(0);
    // Playback itself needs H.264, which Playwright's Chromium lacks.
    if (browserName === 'webkit') {
      await video.evaluate((v: HTMLVideoElement) => {
        v.muted = true;
        return v.play();
      });
      await expect
        .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
        .toBeGreaterThan(0);
    }
  });
});
