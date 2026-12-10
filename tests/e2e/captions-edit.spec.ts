/**
 * Editing a video's captions in place on the item editor (Train 5 lane I;
 * MED-12, D-65). The built admin needs Cloudflare Access, so, like
 * say-why.spec.ts, this serves the editor's captions panel with the REAL
 * built admin script under the admin's security headers and answers the API
 * itself: no shared seed data is changed, so the three browsers can run it at
 * once.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { SEED_VIDEO } from './seed-data.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.captions-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');
const MEDIA_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const VTT_KEY = 'a'.repeat(32);
const NEW_VTT_KEY = 'b'.repeat(32);
const TEXT = '0:00 - 0:01\nGibeon iron, etched\n\n0:01 - 0:02\nPalaszite\n';
const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nGibeon iron, etched\n';

/** The built script whose text includes `marker`. */
function script(marker: string): string {
  const name = readdirSync(ASSETS).find(
    (f) => f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes(marker),
  );
  if (!name) throw new Error('Build the admin first (npm run build).');
  return name;
}

/** The captions box of apps/admin/src/pages/items/[id]/index.astro, as it renders. */
const PANEL = `
<div class="photo-tools">
<div class="captions" data-captions="${MEDIA_ID}" data-api-scope>
  <details class="captions-edit" data-captions-edit="${MEDIA_ID}" data-has-captions="1">
    <summary>Edit captions here</summary>
    <div class="captions-edit-body">
      <div class="captions-edit-video">
        <video controls playsinline preload="metadata" data-captions-video></video>
        <p class="hint">Video at <span data-captions-now>0:00.0</span>. Click a time line in the
          box (or move to one with the arrow keys) to jump the video there.</p>
      </div>
      <div class="captions-edit-text">
        <label for="captions-text-${MEDIA_ID}">Captions as text</label>
        <textarea id="captions-text-${MEDIA_ID}" rows="16" spellcheck="true" readonly
          data-captions-text></textarea>
        <p data-captions-edit-message role="status"></p>
        <div class="actions">
          <button type="button" data-captions-save aria-disabled="true"
            data-why="The captions are still loading.">Save captions</button>
        </div>
      </div>
    </div>
  </details>
</div>
</div>`;

type Answer = { status: number; body: unknown };
type Sent = Array<{ method: string; path: string; body: string | null; type: string }>;

async function harness(
  p: Page,
  answer: (body: string | null) => Answer = () => ({
    status: 200,
    body: { cues: 2, vttKey: NEW_VTT_KEY },
  }),
): Promise<Sent> {
  const sent: Sent = [];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const css = readdirSync(ASSETS).filter((f) => f.startsWith('Admin.') && f.endsWith('.css'));
  const video = readFileSync(SEED_VIDEO);
  await p.route(`${ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/') {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Captions</title>
${css.map((c) => `<link rel="stylesheet" href="/_astro/${c}">`).join('\n')}
<script type="module" src="/_astro/${script('data-captions-edit')}"></script></head>
<body><main><h1>Harness</h1>${PANEL}</main></body></html>`,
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
    sent.push({
      method: req.method(),
      path: url.pathname,
      body: req.postData(),
      type: req.headers()['content-type'] ?? '',
    });
    if (url.pathname === `/media/video/${MEDIA_ID}`) {
      // Ranges, as the real route answers them (Safari plays video only with them).
      const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers()['range'] ?? '');
      const start = m ? Number(m[1]) : 0;
      const end = m?.[2] ? Math.min(Number(m[2]), video.length - 1) : video.length - 1;
      return route.fulfill({
        status: m ? 206 : 200,
        headers: {
          ...headers,
          'content-type': 'video/mp4',
          'accept-ranges': 'bytes',
          ...(m ? { 'content-range': `bytes ${start}-${end}/${video.length}` } : {}),
        },
        body: video.subarray(start, end + 1),
      });
    }
    if (url.pathname.startsWith('/media/')) {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/vtt' },
        body: VTT,
      });
    }
    const a =
      req.method() === 'GET'
        ? { status: 200, body: { text: TEXT, cues: 2, vttKey: VTT_KEY } }
        : answer(req.postData());
    return route.fulfill({
      status: a.status,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(a.body),
    });
  });
  await p.goto(`${ORIGIN}/`);
  return sent;
}

const box = (p: Page) => p.getByLabel('Captions as text');
const save = (p: Page) => p.getByRole('button', { name: 'Save captions' });

async function open(p: Page, sent: Sent): Promise<void> {
  // Nothing loads until the panel is opened.
  await expect(p.locator('[data-captions-video]')).not.toHaveAttribute('src', /./);
  expect(sent).toEqual([]);
  await p.getByText('Edit captions here').click();
  await expect(box(p)).toHaveValue(TEXT);
  await expect(box(p)).not.toHaveAttribute('readonly');
}

test('opens the captions as text beside the video; Save says why when nothing changed', async ({
  page: p,
}) => {
  const sent = await harness(p);
  await open(p, sent);
  await expect(p.locator('[data-captions-video]')).toHaveAttribute(
    'src',
    `/media/video/${MEDIA_ID}`,
  );
  await expect(p.locator('[data-captions-video] track')).toHaveAttribute(
    'src',
    `/media/${VTT_KEY}`,
  );
  await save(p).click({ force: true });
  await expect(p.getByRole('alert')).toHaveText(
    'Nothing to save: the captions are as they were saved.',
  );
  expect(sent.filter((s) => s.method === 'PUT')).toEqual([]);

  // Emptying the box points to Remove captions instead; nothing is sent.
  await box(p).fill('');
  await save(p).click({ force: true });
  await expect(p.getByRole('alert')).toHaveText(
    'The box is empty. To take the captions off this video, use Remove captions instead.',
  );
  expect(sent.filter((s) => s.method === 'PUT')).toEqual([]);

  const axe = await new AxeBuilder({ page: p }).include('[data-captions-edit]').analyze();
  expect(axe.violations).toEqual([]);
});

test('Save sends the edited text through the upload path and shows the new captions', async ({
  page: p,
}) => {
  const sent = await harness(p);
  await open(p, sent);
  const fixed = TEXT.replace('Palaszite', 'Pallasite');
  await box(p).fill(fixed);
  await save(p).click();
  await expect(p.locator('[data-captions-edit-message]')).toHaveText('Saved 2 captions.');
  const put = sent.filter((s) => s.method === 'PUT');
  expect(put).toEqual([
    {
      method: 'PUT',
      path: `/api/media/${MEDIA_ID}/captions`,
      body: fixed,
      type: 'text/plain; charset=utf-8',
    },
  ]);
  // The video shows the new public file (a new key, MED-13).
  await expect(p.locator('[data-captions-video] track')).toHaveAttribute(
    'src',
    `/media/${NEW_VTT_KEY}`,
  );
  await expect(save(p)).toHaveAttribute('aria-disabled', 'true');
});

test('a refused caption is named and selected in the box; nothing is saved', async ({
  page: p,
}) => {
  const sent = await harness(p, () => ({
    status: 400,
    body: { error: 'invalid', reason: 'captions_bad_timing', block: 2 },
  }));
  await open(p, sent);
  const bad = TEXT.replace('0:01 - 0:02', '0:02 - 0:01');
  await box(p).fill(bad);
  await save(p).click();
  await expect(p.getByRole('alert')).toHaveText(
    'A timing line can’t be read, or ends before it starts (caption 2 in the box, now selected). Use minutes:seconds, like 0:01 - 0:03.5. Nothing was saved.',
  );
  const start = bad.indexOf('0:02 - 0:01');
  expect(
    await box(p).evaluate((t: HTMLTextAreaElement) => [t.selectionStart, t.selectionEnd]),
  ).toEqual([start, bad.length - 1]);
  // Still unsaved: Save stays available.
  await expect(save(p)).not.toHaveAttribute('aria-disabled');
});

test.describe('jumping to a caption (WebKit)', () => {
  test.skip(({ browserName }) => browserName !== 'webkit', "Playwright's Chromium has no H.264");

  test('putting the cursor on a time line moves the video there', async ({ page: p }) => {
    const sent = await harness(p);
    await open(p, sent);
    const video = p.locator('[data-captions-video]');
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState))
      .toBeGreaterThan(0);
    // Click the second caption's time line.
    await box(p).evaluate(
      (t: HTMLTextAreaElement, at: number) => {
        t.focus();
        t.setSelectionRange(at, at);
      },
      TEXT.indexOf('0:01 - 0:02') + 2,
    );
    await box(p).dispatchEvent('click');
    const at = () => video.evaluate((v: HTMLVideoElement) => Math.round(v.currentTime * 10) / 10);
    await expect.poll(at).toBe(1);
    // Back to the first by keyboard.
    await p.keyboard.press('ArrowUp');
    await p.keyboard.press('ArrowUp');
    await p.keyboard.press('ArrowUp');
    await expect.poll(at).toBe(0);
  });
});
