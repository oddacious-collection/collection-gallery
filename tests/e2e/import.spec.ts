/**
 * The Instagram importer end to end (IMP-01 to 05, D-42, D-62, D-70; M2
 * step 8), in real browsers, with a small made-up export.
 *
 * Like the photo pipeline test, the built admin can't be signed in to
 * locally (no Cloudflare Access), so this serves a copy of the /import page
 * from an intercepted origin with:
 * - the REAL built import script (apps/admin/dist, the code that deploys);
 * - the REAL admin security headers, CSP and Trusted Types included;
 * - the admin API stubbed with the server's contract: drafts by import key
 *   (created / existing with the files it has / trashed), photo uploads
 *   planned by the same core function, every uploaded file captured.
 * Captured files are checked with the server's own verifier. The server
 * side of each endpoint is covered by the core unit tests in workerd.
 *
 * Desktop only (the import runs on the owner's computer, D-70). Photos only:
 * Playwright's browsers can't encode H.264, so videos are covered by the
 * uploader tests and the owner's real run.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { type Page, type Route } from '@playwright/test';
import { expect, test } from './test.ts';
import { zipSync } from 'fflate';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { IMPORT_KEY_PATTERN, importKey } from '../../packages/core/src/import/instagram.ts';
import { uploadPlan, verifyPart, type PlannedPart } from '../../packages/core/src/media/index.ts';
import { SENTINELS } from './fixtures/make-photo-fixture.ts';

const ORIGIN = 'http://admin.import-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');
const PHOTO = readFileSync(path.join(import.meta.dirname, 'fixtures/camera-photo.jpg'));

test.describe.configure({ timeout: 240_000 });
test.skip(({ isMobile }) => isMobile, 'The import runs on a computer (D-70).');

// ------------------------------------------------------------------ the export

/** How Meta's export stores text: its UTF-8 bytes as Latin-1 characters. */
const mangle = (s: string) => String.fromCharCode(...new TextEncoder().encode(s));
/** The fixture photo with different trailing bytes: same picture, a different file (and hash). */
const photo = (n: number) => Buffer.concat([PHOTO, Buffer.from(`made-up-export-${n}`)]);
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

const T = {
  carousel: 1_711_000_300,
  skipped: 1_711_000_200,
  maybe: 1_711_000_100,
  missing: 1_711_000_000,
};
const DIR = 'your_instagram_activity/media';
const FILES: Record<string, Buffer> = {
  'media/posts/202403/carousel-1.jpg': photo(1),
  'media/posts/202403/carousel-2.jpg': photo(2),
  'media/posts/202403/skipped.jpg': photo(3),
  'media/posts/202403/maybe.jpg': photo(4),
  // 'media/posts/202403/missing.jpg' is deliberately not in the zip.
};
const CAROUSEL_CAPTION = mangle(
  'Météorite from the #desert, with @someone_else. Just kidding.\n\n#meteorite #iron #space',
);

function makeExport(): Buffer {
  const posts = [
    {
      title: CAROUSEL_CAPTION,
      creation_timestamp: T.carousel,
      media: [
        { uri: 'media/posts/202403/carousel-1.jpg', creation_timestamp: T.carousel, title: '' },
        { uri: 'media/posts/202403/carousel-2.jpg', creation_timestamp: T.carousel, title: '' },
      ],
    },
    {
      media: [
        {
          uri: 'media/posts/202403/skipped.jpg',
          creation_timestamp: T.skipped,
          title: 'A sunset, not an object',
        },
      ],
    },
    {
      media: [
        {
          uri: 'media/posts/202403/maybe.jpg',
          creation_timestamp: T.maybe,
          title: 'The same spider again',
          media_metadata: { latitude: 51.5, longitude: -0.12, camera_metadata: {} },
        },
      ],
    },
    {
      media: [
        {
          uri: 'media/posts/202403/missing.jpg',
          creation_timestamp: T.missing,
          title: 'A post whose file is missing from the zip',
        },
      ],
    },
  ];
  const entries: Record<string, Uint8Array> = {
    [`${DIR}/posts_1.json`]: new TextEncoder().encode(JSON.stringify(posts)),
    // Never read (IMP-02): only posts_N.json and reels.json are.
    'your_instagram_activity/messages/inbox/friend/message_1.json': new TextEncoder().encode(
      '{"messages":[{"content":"PRIVATE-MESSAGE-SENTINEL"}]}',
    ),
  };
  for (const [p, b] of Object.entries(FILES)) entries[p] = new Uint8Array(b);
  return Buffer.from(zipSync(entries, { level: 0 }));
}

const PLAN = JSON.stringify({
  version: 1,
  source: 'instagram',
  posts: [
    {
      index: 0,
      timestamp: T.carousel,
      action: 'import',
      title: 'Made-up - Iron, IVA',
      titleConfidence: 'high',
      captionEdits: [{ remove: 'Just kidding.' }],
    },
    {
      index: 1,
      timestamp: T.skipped,
      action: 'skip',
      title: 'Sunset',
      titleConfidence: 'high',
      note: 'Not an object.',
    },
    {
      index: 2,
      timestamp: T.maybe,
      action: 'maybe-skip',
      title: 'Spider in Amber',
      titleConfidence: 'medium',
      note: 'Posted twice; keep one.',
      duplicateGroup: 'amber-spider',
    },
  ],
});

// ------------------------------------------------------------------ the harness

/** The built script that runs the import page. */
function importScript(): string {
  const name = readdirSync(ASSETS).find(
    (f) =>
      f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes('data-import-check'),
  );
  if (!name) throw new Error('Build the admin first (npm run build).');
  return name;
}

/** The markup of apps/admin/src/pages/import.astro that the script uses. */
const PAGE = (script: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Import harness</title>
<script type="module" src="/_astro/${script}"></script></head>
<body><main>
<section data-import>
  <label for="import-zip">Instagram export</label>
  <input id="import-zip" type="file" data-import-zip>
  <label for="import-plan">Import plan</label>
  <input id="import-plan" type="file" data-import-plan>
  <label for="import-limit">Only the first posts</label>
  <input id="import-limit" type="number" data-import-limit>
  <button type="button" data-import-check>Check the export</button>
  <p data-import-message role="status"></p>
</section>
<section data-import-summary hidden>
  <ul data-import-facts></ul>
  <button type="button" data-import-start>Start the import</button>
  <button type="button" data-import-stop hidden>Stop after this file</button>
  <progress data-import-progress max="1" value="0" hidden></progress>
  <p data-import-now role="status"></p>
</section>
<section data-import-report-card hidden>
  <p data-import-totals></p>
  <ol data-import-report></ol>
</section>
</main></body></html>`;

interface Draft {
  itemId: string;
  body: Record<string, unknown>;
  hashes: string[];
  trashed?: boolean;
}

interface Server {
  /** Drafts by import key. */
  drafts: Map<string, Draft>;
  /** Every finished upload: item, source hash, and the files sent. */
  uploads: {
    itemId: string;
    sourceHash: string;
    files: Map<string, Buffer>;
    plan: PlannedPart[];
  }[];
  requests: string[];
  violations: string[];
}

async function harness(page: Page): Promise<Server> {
  const server: Server = { drafts: new Map(), uploads: [], requests: [], violations: [] };
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const script = importScript();
  const open = new Map<string, Server['uploads'][number]>();
  let n = 0;
  const id = (prefix: string) => `${prefix}${String(++n).padStart(26 - prefix.length, '0')}`;

  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      console.error(
        `CSP-VIOLATION ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}:${e.columnNumber} ${e.sample}`,
      );
    });
  });
  page.on('console', (m) => {
    if (/CSP-VIOLATION|Content Security Policy|Trusted Type/i.test(m.text())) {
      server.violations.push(m.text());
    }
  });
  page.on('pageerror', (e) => server.violations.push(`pageerror: ${e.message}`));

  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    server.requests.push(`${req.method()} ${url.pathname}`);
    const json = (status: number, body: unknown) =>
      route.fulfill({
        status,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    if (url.pathname === '/') {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: PAGE(script),
      });
    }
    if (url.pathname.startsWith('/_astro/')) {
      const file = path.join(ASSETS, path.basename(url.pathname));
      const type = file.endsWith('.wasm')
        ? 'application/wasm'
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

    if (req.method() === 'POST' && url.pathname === '/api/import/items') {
      const body = req.postDataJSON() as Record<string, unknown>;
      const key = String(body['importKey']);
      const known = server.drafts.get(key);
      if (known) {
        return json(200, {
          itemId: known.itemId,
          status: known.trashed ? 'trashed' : 'existing',
          sourceHashes: known.hashes,
        });
      }
      const draft: Draft = { itemId: id('01J0ITEM'), body, hashes: [] };
      server.drafts.set(key, draft);
      return json(201, { itemId: draft.itemId, status: 'created', sourceHashes: [] });
    }
    const begin = /^\/api\/items\/([0-9A-Z]{26})\/media$/.exec(url.pathname);
    if (req.method() === 'POST' && begin?.[1]) {
      const { width, height } = req.postDataJSON() as { width: number; height: number };
      const uploadId = id('upload').toLowerCase();
      const plan = uploadPlan(width, height);
      open.set(uploadId, { itemId: begin[1], sourceHash: '', files: new Map(), plan });
      return json(201, { uploadId, parts: plan });
    }
    const put = /^\/api\/uploads\/([a-z0-9]{26})\/([a-z0-9]+)$/.exec(url.pathname);
    if (req.method() === 'PUT' && put?.[1] && put[2]) {
      open.get(put[1])?.files.set(put[2], req.postDataBuffer() ?? Buffer.alloc(0));
      return json(200, { name: put[2] });
    }
    const fin = /^\/api\/uploads\/([a-z0-9]{26})\/finalize$/.exec(url.pathname);
    if (req.method() === 'POST' && fin?.[1]) {
      const up = open.get(fin[1]);
      if (!up) return json(404, { error: 'not_found' });
      up.sourceHash = String((req.postDataJSON() as { sourceHash: string }).sourceHash);
      server.uploads.push(up);
      for (const d of server.drafts.values())
        if (d.itemId === up.itemId) d.hashes.push(up.sourceHash);
      return json(201, { mediaId: id('01J0MEDIA') });
    }
    return route.fulfill({ status: 404, headers, body: 'Not found\n' });
  });
  await page.goto(`${ORIGIN}/`);
  return server;
}

async function runImport(page: Page, withPlan = true) {
  await page.setInputFiles('[data-import-zip]', {
    name: 'instagram-export.zip',
    mimeType: 'application/zip',
    buffer: makeExport(),
  });
  if (withPlan) {
    await page.setInputFiles('[data-import-plan]', {
      name: 'import-plan.json',
      mimeType: 'application/json',
      buffer: Buffer.from(PLAN),
    });
  }
  await page.click('[data-import-check]');
  await expect(page.locator('[data-import-message]')).toHaveText('Export checked.');
  await page.click('[data-import-start]');
  await expect(page.locator('[data-import-now]')).toContainText('Finished', { timeout: 200_000 });
}

const reportRows = (page: Page) => page.locator('[data-import-report] li').allTextContents();

// ------------------------------------------------------------------ tests

test('a made-up export imports as drafts, cleaned, with every photo stripped of metadata', async ({
  page,
}) => {
  const server = await harness(page);
  await runImport(page);

  const facts = await page.locator('[data-import-facts] li').allTextContents();
  expect(facts[0]).toBe('4 posts with 5 files (5 photos, 0 videos).');
  expect(facts).toContain('Plan: 1 to import, 1 flagged maybe-skip, 1 skipped.');
  expect(facts).toContain("1 posts aren't in the plan: their titles come from the caption.");
  expect(facts).toContain('1 files are missing from the zip; those posts will report it.');

  await expect(page.locator('[data-import-totals]')).toHaveText(
    'New: 2. Resumed: 0. Already complete: 0. Skipped by the plan: 1. In the trash, left alone: 0. Failed: 1.',
  );
  const rows = await reportRows(page);
  expect(rows[0]).toMatch(/^Made-up - Iron, IVA \(2024-03-21\): 2 files added\.$/);
  expect(rows[1]).toMatch(/^Sunset .*: Not an object\.$/);
  expect(rows[2]).toMatch(/^Spider in Amber .*: 1 file added\.$/);
  expect(rows[3]).toContain('File missing from the zip: media/posts/202403/missing.jpg');

  // Two drafts, by import key = ig:<timestamp>:<SHA-256 of the first file as stored>.
  expect(server.drafts.size).toBe(2);
  const carouselKey = importKey(T.carousel, sha256(photo(1)));
  expect(carouselKey).toMatch(IMPORT_KEY_PATTERN);
  const carousel = server.drafts.get(carouselKey);
  expect(carousel?.body).toMatchObject({
    title: 'Made-up - Iron, IVA',
    // D-206: the Instagram date is kept admin-only; the public date waits for the first publish.
    originalPostedAt: new Date(T.carousel * 1000).toISOString(),
    review: { action: 'import', titleConfidence: 'high', mentionsRemoved: 1 },
  });
  // Caption: mis-encoding repaired, @handle and the plan's edit removed, the
  // trailing hashtag block removed (kept as suggestions), inline hashtag a word.
  const description = String(carousel?.body['description']);
  expect(description).toContain('Météorite from the desert');
  expect(description).not.toMatch(/@someone_else|Just kidding|#meteorite|#iron|Ã/);
  expect(carousel?.body['suggestedTags']).toEqual(
    expect.arrayContaining(['desert', 'meteorite', 'iron', 'space']),
  );
  // The original caption is kept (admin-only, D-42), repaired but otherwise as written.
  expect(String(carousel?.body['sourceCaption'])).toContain('@someone_else');
  expect(carousel?.body).not.toHaveProperty('postedAt');

  const maybe = server.drafts.get(importKey(T.maybe, sha256(photo(4))));
  expect(maybe?.body['review']).toMatchObject({
    action: 'maybe-skip',
    titleConfidence: 'medium',
    note: 'Posted twice; keep one.',
    duplicateGroup: 'amber-spider',
  });
  // Nothing from the post's metadata (location, camera) is sent anywhere.
  expect(JSON.stringify(maybe?.body)).not.toMatch(/51\.5|latitude|camera/);

  // Three photos uploaded, each finalized with its source hash, each part
  // exactly what the server accepts: no metadata left in any of them.
  expect(server.uploads.map((u) => u.sourceHash).sort()).toEqual(
    [sha256(photo(1)), sha256(photo(2)), sha256(photo(4))].sort(),
  );
  for (const up of server.uploads) {
    for (const part of up.plan) {
      const bytes = up.files.get(part.name);
      expect(bytes, part.name).toBeDefined();
      expect(verifyPart(new Uint8Array(bytes as Buffer), part), part.name).toEqual({ ok: true });
      for (const s of SENTINELS) {
        expect((bytes as Buffer).includes(Buffer.from(s, 'latin1')), `${part.name} ${s}`).toBe(
          false,
        );
      }
    }
  }
  // Nothing private from the export ever left the browser.
  expect(JSON.stringify([...server.drafts.values()].map((d) => d.body))).not.toContain(
    'PRIVATE-MESSAGE-SENTINEL',
  );
  expect(server.violations).toEqual([]);
});

test('running it again adds nothing; a half-imported post is completed', async ({ page }) => {
  const server = await harness(page);
  await runImport(page);
  expect(server.uploads).toHaveLength(3);

  // Second run: everything already there.
  await page.click('[data-import-start]');
  await expect(page.locator('[data-import-now]')).toContainText('Finished', { timeout: 200_000 });
  await expect(page.locator('[data-import-totals]')).toHaveText(
    'New: 0. Resumed: 0. Already complete: 2. Skipped by the plan: 1. In the trash, left alone: 0. Failed: 1.',
  );
  expect(server.uploads).toHaveLength(3);
  expect(server.drafts.size).toBe(2);

  // As if the first run had stopped after the carousel's first photo.
  const carousel = server.drafts.get(importKey(T.carousel, sha256(photo(1))));
  if (!carousel) throw new Error('no carousel draft');
  carousel.hashes = [sha256(photo(1))];
  // And the owner trashed the maybe-skip draft: it is left alone.
  const maybe = server.drafts.get(importKey(T.maybe, sha256(photo(4))));
  if (!maybe) throw new Error('no maybe draft');
  maybe.trashed = true;

  await page.click('[data-import-start]');
  await expect(page.locator('[data-import-now]')).toContainText('Finished', { timeout: 200_000 });
  await expect(page.locator('[data-import-totals]')).toHaveText(
    'New: 0. Resumed: 1. Already complete: 0. Skipped by the plan: 1. In the trash, left alone: 1. Failed: 1.',
  );
  expect(server.uploads).toHaveLength(4);
  expect(server.uploads[3]?.sourceHash).toBe(sha256(photo(2)));
  expect(server.drafts.size).toBe(2);
  expect(server.violations).toEqual([]);
});

test('without a plan, every post is imported with a title from its caption', async ({ page }) => {
  const server = await harness(page);
  await runImport(page, false);
  await expect(page.locator('[data-import-totals]')).toHaveText(
    'New: 3. Resumed: 0. Already complete: 0. Skipped by the plan: 0. In the trash, left alone: 0. Failed: 1.',
  );
  const sunset = server.drafts.get(importKey(T.skipped, sha256(photo(3))));
  expect(sunset?.body).toMatchObject({
    title: 'A sunset, not an object',
    review: { action: 'import', titleConfidence: 'low', notInPlan: true },
  });
  expect(server.violations).toEqual([]);
});
