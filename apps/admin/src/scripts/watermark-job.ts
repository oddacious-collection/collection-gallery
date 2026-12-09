/**
 * The watermark re-make job (D-100; pages/tools/watermark.astro): the
 * out-of-date ones, or every photo and video (the rebuild of every public
 * file, M7 step 6: the server says which are left). One photo or video at a
 * time: start a re-make (the server plans the public files and says
 * which text to draw), download the private master, make the public sizes
 * with the watermark, upload them, finish (the server swaps them in). Errors
 * are listed and skipped; Stop finishes the current photo first. Messages
 * use textContent only (Trusted Types).
 */
import { PHOTO_ERROR_TEXT, PhotoError, processPhoto, processPoster } from './photos/process.ts';
import { encodeWebp } from './photos/webp.ts';
import {
  VIDEO_ERROR_TEXT,
  VideoError,
  convertVideo,
  openVideo,
  posterFrame,
} from './video/process.ts';
import { block } from './why.ts';

const CSRF = { 'x-cg-request': '1' };

interface Began {
  uploadId: string;
  width: number;
  height: number;
  parts: Array<{ name: string; width: number; height: number; format: string }>;
  watermark: string | null;
}

class JobError extends Error {}

async function call(method: string, url: string, body?: BodyInit, type?: string) {
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        credentials: 'same-origin',
        headers: { ...CSRF, ...(type ? { 'content-type': type } : {}) },
        ...(body !== undefined ? { body } : {}),
      });
    } catch {
      if (attempt >= 3) throw new JobError('Network error.');
      await new Promise((r) => setTimeout(r, 1000 * attempt));
      continue;
    }
    if (res.ok) return res;
    if (res.status >= 500 && attempt < 3) {
      await new Promise((r) => setTimeout(r, 1000 * attempt));
      continue;
    }
    if (res.status === 403) throw new JobError('Your session has expired. Reload the page.');
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    throw new JobError(`The server refused it (${String(data['error'] ?? res.status)}).`);
  }
}

async function remakeOne(mediaId: string, say: (s: string) => void): Promise<void> {
  const enc = encodeURIComponent;
  say('Starting');
  const began = (await (await call('POST', `/api/media/${enc(mediaId)}/remake`)).json()) as Began;
  say('Downloading the original');
  const original = await (await call('GET', `/media/original/${enc(mediaId)}`)).blob();
  const photo = await processPhoto(original, encodeWebp, say, {
    watermark: began.watermark,
    publicOnly: true,
  });
  const local = photo.plan.map((p) => `${p.name}:${p.width}x${p.height}`).join(',');
  const remote = began.parts.map((p) => `${p.name}:${p.width}x${p.height}`).join(',');
  if (local !== remote) throw new JobError('The server planned different sizes.');
  for (const part of photo.plan) {
    say(`Uploading ${part.name}`);
    const bytes = photo.files.get(part.name);
    if (!bytes) throw new JobError('A processed file is missing.');
    await call(
      'PUT',
      `/api/uploads/${enc(began.uploadId)}/${enc(part.name)}`,
      bytes as Uint8Array<ArrayBuffer>,
      part.format,
    );
  }
  say('Swapping in the new files');
  await call(
    'POST',
    `/api/uploads/${enc(began.uploadId)}/finalize`,
    JSON.stringify({ watermark: began.watermark }),
    'application/json',
  );
}

interface VideoInfo {
  watermark: string | null;
  durationS: number | null;
  posterTimeS: number | null;
}

interface BeganVideo {
  uploadId: string;
  parts: Array<{ name: string; format: string; chunks?: number; chunkSize?: number }>;
  watermark: string | null;
}

/**
 * A video: the public file is made again from the private master with the
 * watermark on every frame, and the poster from the same clean master frame
 * as before (never from a poster that may already carry a watermark).
 */
async function remakeVideo(mediaId: string, say: (s: string) => void): Promise<void> {
  const enc = encodeURIComponent;
  const info = (await (await call('GET', `/api/media/${enc(mediaId)}/remake`)).json()) as VideoInfo;
  say('Downloading the original');
  const blob = await (await call('GET', `/media/original/${enc(mediaId)}`)).blob();
  const src = await openVideo(new File([blob], 'master.mp4', { type: 'video/mp4' }));
  const pub = await convertVideo(
    src,
    { start: 0, end: src.durationS, removeAudio: false },
    'public',
    (p) => say(`Making the web version, ${Math.round(p * 100)}%`),
    () => {},
    { watermark: info.watermark },
  );
  say('Making the poster');
  const frame = await posterFrame(src, Math.min(info.posterTimeS ?? 0, src.durationS));
  const posters = await processPoster(
    frame,
    pub.info.width,
    pub.info.height,
    encodeWebp,
    () => {},
    info.watermark,
  );
  const began = (await (
    await call(
      'POST',
      `/api/media/${enc(mediaId)}/remake`,
      JSON.stringify({
        width: pub.info.width,
        height: pub.info.height,
        durationS: pub.info.durationS,
        hasAudio: pub.info.hasAudio,
        videoBytes: pub.bytes.length,
      }),
      'application/json',
    )
  ).json()) as BeganVideo;
  const base = `/api/uploads/${enc(began.uploadId)}`;
  for (const part of began.parts) {
    if (part.format === 'video/mp4') {
      const size = part.chunkSize ?? pub.bytes.length;
      for (let n = 0; n < (part.chunks ?? 0); n++) {
        say(`Uploading the web version (${n + 1}/${part.chunks})`);
        await call(
          'PUT',
          `${base}/${enc(part.name)}/${n}`,
          pub.bytes.slice(n * size, (n + 1) * size) as Uint8Array<ArrayBuffer>,
          'application/octet-stream',
        );
      }
    } else {
      say('Uploading the poster');
      const bytes = posters.get(part.name);
      if (!bytes) throw new JobError('A poster file is missing.');
      await call('PUT', `${base}/${enc(part.name)}`, bytes as Uint8Array<ArrayBuffer>, part.format);
    }
  }
  say('Swapping in the new files');
  await call(
    'POST',
    `${base}/finalize`,
    JSON.stringify({ watermark: began.watermark }),
    'application/json',
  );
}

const root = document.querySelector<HTMLElement>('[data-watermark-job]');
const start = root?.querySelector<HTMLButtonElement>('[data-wm-start]');
const rebuild = root?.querySelector<HTMLButtonElement>('[data-rb-start]');
const restart = root?.querySelector<HTMLButtonElement>('[data-rb-restart]');
const stop = root?.querySelector<HTMLButtonElement>('[data-wm-stop]');
const progress = root?.querySelector<HTMLProgressElement>('[data-wm-progress]');
const message = root?.querySelector<HTMLElement>('[data-wm-message]');
const errors = root?.querySelector<HTMLElement>('[data-wm-errors]');

interface Job {
  id: string;
  video: boolean;
}

const jobsOf = (photos: string[], videos: string[]): Job[] => [
  ...photos.map((id) => ({ id, video: false })),
  ...videos.map((id) => ({ id, video: true })),
];

if (root && stop && progress && message && errors) {
  let stopping = false;
  const starters = [start, rebuild, restart].filter((b): b is HTMLButtonElement => Boolean(b));
  stop.addEventListener('click', () => {
    stopping = true;
    stop.disabled = true;
    message.textContent = 'Stopping after this one…';
  });

  /** Re-makes each photo and video in turn; errors are listed and skipped. */
  const run = async (ids: Job[]): Promise<void> => {
    stop.hidden = false;
    progress.hidden = false;
    progress.max = Math.max(1, ids.length);
    progress.value = 0;
    let lock: WakeLockSentinel | null = null;
    try {
      lock = await navigator.wakeLock.request('screen');
    } catch {
      // Not supported or refused: the job still runs while the tab stays open.
    }
    let done = 0;
    let failed = 0;
    for (const [n, { id, video }] of ids.entries()) {
      if (stopping) break;
      const say = (s: string) => {
        message.textContent = `${video ? 'Video' : 'Photo'} ${n + 1} of ${ids.length}: ${s}`;
      };
      try {
        await (video ? remakeVideo(id, say) : remakeOne(id, say));
        done++;
      } catch (err) {
        failed++;
        const li = document.createElement('li');
        const why =
          err instanceof PhotoError
            ? PHOTO_ERROR_TEXT[err.code]
            : err instanceof VideoError
              ? VIDEO_ERROR_TEXT[err.code]
              : err instanceof Error
                ? err.message
                : 'Unknown error.';
        li.textContent = `${video ? 'Video' : 'Photo'} ${n + 1} (${id}): ${why}`;
        errors.appendChild(li);
      }
      progress.value = n + 1;
    }
    await lock?.release().catch(() => undefined);
    stop.hidden = true;
    message.textContent = `${stopping ? 'Stopped' : 'Done'}: ${done} re-made${failed ? `, ${failed} failed (listed below; start again to retry them)` : ''}. Reload the page to see what's left.`;
    // The lists on this page are now out of date: pressed again, a button says so.
    for (const b of starters) {
      block(
        b,
        `${stopping ? 'Stopped' : 'Done'}. Reload the page to see what's left, then start again.`,
      );
    }
  };

  const begin = (load: () => Promise<Job[]>) => {
    for (const b of starters) b.disabled = true;
    errors.replaceChildren();
    void (async () => {
      let ids: Job[];
      try {
        ids = await load();
      } catch (err) {
        message.textContent = err instanceof Error ? err.message : 'Could not start.';
        for (const b of starters) b.disabled = false;
        return;
      }
      await run(ids);
    })();
  };

  start?.addEventListener('click', () =>
    begin(async () =>
      jobsOf(
        JSON.parse(start.dataset['photos'] ?? '[]') as string[],
        JSON.parse(start.dataset['videos'] ?? '[]') as string[],
      ),
    ),
  );

  /** The rebuild: the server records the start (or carries on) and says what is left. */
  const rebuildFrom = (fresh: boolean) =>
    begin(async () => {
      message.textContent = fresh ? 'Starting again from the beginning…' : 'Starting…';
      const res = await call(
        'POST',
        '/api/watermark/rebuild',
        JSON.stringify({ restart: fresh }),
        'application/json',
      );
      const left = (await res.json()) as { photos: string[]; videos: string[] };
      return jobsOf(left.photos, left.videos);
    });
  rebuild?.addEventListener('click', () => rebuildFrom(false));
  restart?.addEventListener('click', () => {
    if (window.confirm('Make every public file again, including ones already rebuilt?'))
      rebuildFrom(true);
  });
}
