/**
 * The video uploader's length limits (D-59, D-155): up to 5 minutes, and
 * a clip over 2½ minutes is made at 720p. Checked on the REAL built admin
 * script under the REAL admin security headers (CSP and Trusted Types), with
 * a minimal copy of the item editor's video section, as the photo harness.
 *
 * Playwright's browsers often can't encode or decode H.264, so the test clip
 * uses the first codec the browser can both encode and decode (VP9, VP8, then
 * H.264): one frame, encoded here by the browser, repeated once a second into
 * a clip of the wanted length (a few KB, made at test time, nothing
 * committed). The uploader reads it like any clip; only the steps after
 * "Process and upload" need H.264 encoding, and they are covered by the core
 * unit tests (the 720p size rule and the server's check) and the owner's
 * phone test on staging. A browser that can decode VP8 but not encode uses a
 * stored 68-byte frame; one without WebCodecs decoding (Playwright's WebKit
 * on Windows) skips the test, as the uploader can't open any video there.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { type Page, type Route } from '@playwright/test';
import {
  BufferTarget,
  EncodedPacket,
  EncodedVideoPacketSource,
  Mp4OutputFormat,
  Output,
} from 'mediabunny';
import { expect, test } from './test.ts';
import { securityHeaders } from '../../packages/core/src/headers.ts';

const ORIGIN = 'http://admin.video-trim-harness.localhost';
const ITEM = '01J0000000000000000000ITEM';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');
const SIZE = { width: 64, height: 36 };

/** The built script that contains the video uploader. */
function videoScript(): string {
  const name = readdirSync(ASSETS).find(
    (f) =>
      f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes('data-video-input'),
  );
  if (!name) throw new Error('Build the admin first (npm run build).');
  return name;
}

/** The item editor's video section (apps/admin/src/pages/items/[id]/index.astro), trimmed. */
const PAGE = (script: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Video trim harness</title>
<script type="module" src="/_astro/${script}"></script></head>
<body><main>
<div class="video-add" data-videos data-item-id="${ITEM}" data-watermark="">
  <label for="video-input">Add a video</label>
  <input id="video-input" type="file" accept="video/mp4,video/quicktime,.mp4,.mov" data-video-input>
  <div class="video-panel" data-video-panel hidden>
    <p data-video-info></p>
    <p class="warning" data-video-warning hidden></p>
    <canvas class="video-preview" data-video-preview aria-hidden="true"></canvas>
    <span data-video-time>0:00.0</span>
    <input type="range" min="0" step="0.05" value="0" data-video-scrub aria-label="Position">
    <button type="button" data-video-use-poster>Use this frame as the poster</button>
    <button type="button" data-video-set-start>Set start here</button>
    <button type="button" data-video-set-end>Set end here</button>
    <p class="hint" data-video-poster-note>Poster: the first frame.</p>
    <div class="poster-choices" data-video-posters></div>
    <label>Start <input type="number" min="0" step="0.1" data-video-start></label>
    <label>End <input type="number" min="0" step="0.1" data-video-end></label>
    <p class="hint" data-video-length></p>
    <label><input type="checkbox" data-video-mute> Remove sound</label>
    <button type="button" class="primary" data-video-upload>Process and upload</button>
    <button type="button" data-video-stop hidden>Stop</button>
    <progress max="1" value="0" data-video-progress hidden></progress>
  </div>
  <p data-video-status role="status"></p>
</div>
</main></body></html>`;

/** A key frame encoded by the browser, with the decoder setup it needs. */
interface TestFrame {
  codec: 'vp9' | 'vp8' | 'avc';
  config: { codec: string; description?: Uint8Array };
  data: Uint8Array;
}

/**
 * A 64×36 VP8 key frame (one flat colour, 68 bytes), made once with Chromium's
 * encoder: for a browser that can decode VP8 but not encode it.
 */
const VP8_FRAME =
  'sAMAnQEqQAAkAAAHCIWFiJmEiAEkEBOt0SQD+AIIIRUvMIP3zogA/u89b/7Wh1aHVofy3f/yQj5IR8kI/+Rn7yB/PgA=';

/**
 * One key frame in the first codec this browser can both encode and decode
 * (VP9, VP8, then H.264); else the stored VP8 frame if it can decode VP8;
 * else null.
 */
async function testFrame(page: Page): Promise<TestFrame | null> {
  const encoded = await encodedFrame(page);
  if (encoded) return encoded;
  const decodesVp8 = await page.evaluate(async () => {
    try {
      return (
        typeof VideoDecoder !== 'undefined' &&
        (await VideoDecoder.isConfigSupported({ codec: 'vp8' })).supported === true
      );
    } catch {
      return false;
    }
  });
  if (!decodesVp8) return null;
  return {
    codec: 'vp8',
    config: { codec: 'vp8' },
    data: Uint8Array.from(Buffer.from(VP8_FRAME, 'base64')),
  };
}

async function encodedFrame(page: Page): Promise<TestFrame | null> {
  const got = await page.evaluate(async ({ width, height }) => {
    const candidates = [
      { name: 'vp9', codec: 'vp09.00.10.08' },
      { name: 'vp8', codec: 'vp8' },
      { name: 'avc', codec: 'avc1.42001f' },
    ] as const;
    const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
    for (const c of candidates) {
      if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') return null;
      const config = {
        codec: c.codec,
        width,
        height,
        bitrate: 100_000,
        ...(c.name === 'avc' ? { avc: { format: 'avc' as const } } : {}),
      };
      try {
        if (!(await VideoEncoder.isConfigSupported(config)).supported) continue;
        if (!(await VideoDecoder.isConfigSupported({ codec: c.codec })).supported) continue;
        let chunk: EncodedVideoChunk | null = null;
        let description: Uint8Array | null = null;
        const encoder = new VideoEncoder({
          output: (out, meta) => {
            chunk ??= out;
            const d = meta?.decoderConfig?.description;
            if (d && !description) {
              description = ArrayBuffer.isView(d)
                ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice()
                : new Uint8Array(d).slice();
            }
          },
          error: () => {},
        });
        encoder.configure(config);
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
        ctx.fillStyle = '#3a6';
        ctx.fillRect(0, 0, width, height);
        const frame = new VideoFrame(canvas, { timestamp: 0 });
        encoder.encode(frame, { keyFrame: true });
        frame.close();
        await encoder.flush();
        encoder.close();
        const first = chunk as EncodedVideoChunk | null;
        if (!first) continue;
        const data = new Uint8Array(first.byteLength);
        first.copyTo(data);
        return {
          name: c.name,
          codec: c.codec,
          data: b64(data),
          description: description ? b64(description) : null,
        };
      } catch {
        continue;
      }
    }
    return null;
  }, SIZE);
  if (!got) return null;
  const bytes = (s: string) => Uint8Array.from(Buffer.from(s, 'base64'));
  return {
    codec: got.name,
    config: {
      codec: got.codec,
      ...(got.description ? { description: bytes(got.description) } : {}),
    },
    data: bytes(got.data),
  };
}

/** A silent clip `seconds` long: the same key frame once a second. */
async function clip(frame: TestFrame, seconds: number): Promise<Buffer> {
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new BufferTarget(),
  });
  output.setMetadataTags({ creationTime: null });
  const video = new EncodedVideoPacketSource(frame.codec);
  output.addVideoTrack(video, { frameRate: 1 });
  await output.start();
  for (let i = 0; i < seconds; i++) {
    await video.add(
      new EncodedPacket(frame.data, 'key', i, 1),
      i === 0
        ? {
            decoderConfig: {
              ...frame.config,
              codedWidth: SIZE.width,
              codedHeight: SIZE.height,
            },
          }
        : undefined,
    );
  }
  await output.finalize();
  return Buffer.from(output.target.buffer as ArrayBuffer);
}

async function harness(page: Page): Promise<string[]> {
  const violations: string[] = [];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const script = videoScript();
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      console.error(`CSP-VIOLATION ${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  page.on('console', (m) => {
    if (
      m.text().startsWith('CSP-VIOLATION') ||
      /Content Security Policy|Trusted Type/i.test(m.text())
    ) {
      violations.push(m.text());
    }
  });
  page.on('pageerror', (e) => violations.push(`pageerror: ${e.message}`));
  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/blank') {
      // Only for encoding the test frame: no uploader script here.
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' });
    }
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
    // Nothing is uploaded in these tests.
    return route.fulfill({ status: 404, headers, body: 'Not found\n' });
  });
  return violations;
}

test.describe.configure({ timeout: 120_000 });

test('video limits: 5 minutes at most, 720p over 2½ minutes (D-155)', async ({ page }) => {
  const violations = await harness(page);
  await page.goto(`${ORIGIN}/blank`);
  const frame = await testFrame(page);
  test.skip(!frame, 'This browser has no WebCodecs video decoding (the uploader needs it).');
  if (!frame) return;
  const long = await clip(frame, 301);
  const short = await clip(frame, 130);

  await page.goto(`${ORIGIN}/`);
  const input = page.locator('[data-video-input]');
  const info = page.locator('[data-video-info]');
  const status = page.locator('[data-video-status]');
  const start = page.locator('[data-video-start]');
  const end = page.locator('[data-video-end]');
  const length = page.locator('[data-video-length]');
  const go = page.locator('[data-video-upload]');

  // A clip over 5 minutes: the first 5 minutes are selected, made at 720p.
  await input.setInputFiles({ name: 'long.mp4', mimeType: 'video/mp4', buffer: long });
  await expect(info).toHaveText('64×36, 5:01, no sound.');
  await expect(status).toHaveText('Longer than 5:00: the first 5:00 are selected.');
  await expect(start).toHaveValue('0');
  await expect(end).toHaveValue('300');
  await expect(length).toHaveText(
    'Length: 5:00. Longer than 2:30, so it will be made at 720p (sharper at this length than 1080p).',
  );
  await expect(go).toBeEnabled();

  // The whole clip is too long: refused until trimmed.
  await end.fill('301');
  await expect(length).toHaveText(
    'Length: 5:01. Videos can be at most 5:00: move the start or the end.',
  );
  await expect(length).toHaveClass(/error/);
  await expect(go).toBeDisabled();
  // Pressed anyway, it says why right next to it (D-NEW-F-1); nothing is sent.
  await go.click({ force: true });
  await expect(page.getByRole('alert')).toHaveText(
    'Length: 5:01. Videos can be at most 5:00: move the start or the end.',
  );
  await start.fill('1');
  await expect(length).toHaveText(/^Length: 5:00\. Longer than 2:30/);
  await expect(go).toBeEnabled();

  // 2½ minutes exactly stays at full size; a little longer is 720p.
  await start.fill('0');
  await end.fill('150');
  await expect(length).toHaveText('Length: 2:30');
  await end.fill('151');
  await expect(length).toHaveText(/^Length: 2:31\. Longer than 2:30, so it will be made at 720p/);

  // A clip within the limit is selected whole, with no warning.
  await input.setInputFiles({ name: 'short.mp4', mimeType: 'video/mp4', buffer: short });
  await expect(info).toHaveText('64×36, 2:10, no sound.');
  await expect(end).toHaveValue('130');
  await expect(length).toHaveText('Length: 2:10');
  await expect(status).toHaveText('');
  await expect(go).toBeEnabled();

  expect(violations).toEqual([]);
});
