/**
 * The posting queue page (Train 19, D-222): moving an item by keyboard, by
 * tapping and by typing its place; what happens when a move is refused; and
 * axe. Like say-why.spec.ts, this serves the page's markup with the REAL built
 * admin scripts and stylesheet under the real admin security headers, and
 * answers the API itself (the built admin needs Cloudflare Access). The rules
 * are tested in packages/core/test/post-queue.test.ts.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.queue-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');

/** The built admin files of one type that contain `marker`. */
function built(ext: '.js' | '.css', marker: string): string[] {
  const names = readdirSync(ASSETS).filter(
    (f) => f.endsWith(ext) && readFileSync(path.join(ASSETS, f), 'utf8').includes(marker),
  );
  if (names.length === 0)
    throw new Error(`No built admin ${ext} has "${marker}": run npm run build.`);
  return names;
}

const TITLES = { A: 'Seymchan slice', B: 'Violet ray machine', C: 'Trilobite' };
type Id = keyof typeof TITLES;
const TIMES = ['Mon, Jan 4, 9:47 AM', 'Tue, Jan 5, 9:47 AM', 'Wed, Jan 6, 9:47 AM'];

const row = (id: Id, i: number) => `
<li data-queue-item="${id}" data-title="${TITLES[id]}">
  <span class="queue-place" data-queue-number>${i + 1}</span>
  <span class="thumb" aria-hidden="true"></span>
  <div class="title"><a href="/items/${id}">${TITLES[id]}</a>
    <p class="hint" data-queue-when>${TIMES[i]}</p></div>
  <div class="actions">
    <button type="button" class="small" data-queue-move="up" aria-label="Move ${TITLES[id]} earlier">↑</button>
    <button type="button" class="small" data-queue-move="down" aria-label="Move ${TITLES[id]} later">↓</button>
    <form class="queue-to" data-queue-to>
      <label for="to-${id}">Place</label>
      <input id="to-${id}" type="number" inputmode="numeric" name="to" min="1" max="3" value="${i + 1}" required
        aria-label="New place for ${TITLES[id]}" />
      <button type="submit" class="small" aria-label="Move ${TITLES[id]} to that place">Move</button>
    </form>
    <button type="button" class="small" data-api="/api/queue/${id}" data-method="DELETE"
      aria-label="Remove ${TITLES[id]} from the queue">Remove</button>
    <button type="button" class="small" data-api="/api/queue/${id}/post"
      aria-label="Post now: ${TITLES[id]}">Post now</button>
  </div>
</li>`;

const PAGE = `<h1>Posting queue</h1>
<section class="card" aria-labelledby="skipped-h"><h2 id="skipped-h">Taken out of the queue (1)</h2>
  <ul class="item-list queue-list"><li><div class="title"><a href="/items/D">Old radio</a>
    <p class="hint">It had no photo when its turn came.</p></div>
    <div class="actions"><button type="button" class="small" data-api="/api/queue/D"
      aria-label="Approve again: Old radio" aria-disabled="true"
      data-why="Can't join the queue yet: add at least one photo.">Approve again</button></div></li></ul>
</section>
<section class="card" aria-labelledby="waiting-h"><h2 id="waiting-h">Waiting (3)</h2>
  <p class="visually-hidden" role="status" data-queue-status></p>
  <ol class="item-list queue-list" data-queue-list>${row('A', 0)}${row('B', 1)}${row('C', 2)}</ol>
</section>
<form class="card" data-api="/api/queue" data-method="PUT" data-label="Schedule">
  <h2>Schedule</h2>
  <label for="q-per-day">How many a day</label>
  <select id="q-per-day" name="perDay" data-type="int"><option value="1" selected>1</option><option value="2">2</option></select>
  <label for="q-hour">From this hour</label>
  <select id="q-hour" name="hour" data-type="int"><option value="9" selected>9:00 AM</option></select>
  <label for="q-zone">Timezone</label>
  <select id="q-zone" name="timezone" required data-queue-zone="guess">
    <option value="">Choose your timezone…</option>
    <optgroup label="Europe"><option value="Europe/Berlin">Berlin</option></optgroup>
    <optgroup label="Asia"><option value="Asia/Tokyo">Tokyo</option></optgroup>
  </select>
  <p data-api-message role="status"></p>
  <button class="primary" type="submit">Save and start posting</button>
</form>`;

/** Serves the page and a queue that moves items as the server does; records what is sent. */
async function harness(p: Page, moves: { status?: number } = {}): Promise<unknown[]> {
  const sent: unknown[] = [];
  const order: string[] = ['A', 'B', 'C'];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const scripts = [
    ...new Set([...built('.js', 'queue_no_schedule'), ...built('.js', 'data-queue-list')]),
  ];
  const css = built('.css', '.queue-list');
  await p.route(`${ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const json = (status: number, body: unknown) =>
      route.fulfill({
        status,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    if (url.pathname === '/queue') {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Queue harness</title>
${css.map((c) => `<link rel="stylesheet" href="/_astro/${c}">`).join('\n')}
${scripts.map((s) => `<script type="module" src="/_astro/${s}"></script>`).join('\n')}</head>
<body><main>${PAGE}</main></body></html>`,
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
    if (url.pathname.startsWith('/api/queue')) {
      expect(req.headers()['x-cg-request']).toBe('1'); // the CSRF contract (SEC-04)
      const body = req.postDataJSON() as { itemId: string; to: number };
      sent.push(body);
      if (url.pathname !== '/api/queue/move') return json(200, { ok: true });
      if (moves.status) return json(moves.status, { error: 'conflict' });
      order.splice(order.indexOf(body.itemId), 1);
      order.splice(body.to - 1, 0, body.itemId);
      return json(200, { order });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await p.goto(`${ORIGIN}/queue`);
  return sent;
}

const titles = (p: Page) => p.locator('[data-queue-item] .title a');

test('by keyboard: the item moves, the focus stays on the button, times stay with their place', async ({
  page: p,
}) => {
  const sent = await harness(p);
  const later = p.getByRole('button', { name: 'Move Seymchan slice later' });
  await later.focus();
  await p.keyboard.press('Enter');
  await p.keyboard.press('Enter');
  await expect(titles(p)).toHaveText([TITLES.B, TITLES.C, TITLES.A]);
  await expect(later).toBeFocused();
  await expect(p.locator('[data-queue-number]')).toHaveText(['1', '2', '3']);
  await expect(p.locator('[data-queue-when]')).toHaveText(TIMES);
  await expect(p.locator('[data-queue-status]')).toHaveText(
    'Seymchan slice is now number 3 of 3, expected Wed, Jan 6, 9:47 AM.',
  );
  await expect
    .poll(() => sent)
    .toEqual([
      { itemId: 'A', to: 2 },
      { itemId: 'A', to: 3 },
    ]);
  // At the end of the line, pressing again says why nothing moves (D-161).
  await p.keyboard.press('Enter');
  await expect(p.getByText('It is already last.')).toBeVisible();
  expect(sent).toHaveLength(2);
});

test('typing a place moves the item there; an impossible place says why', async ({ page: p }) => {
  const sent = await harness(p);
  const place = p.getByRole('spinbutton', { name: 'New place for Trilobite' });
  await place.fill('9');
  await place.press('Enter');
  await expect(p.getByText('Use 3 or less.').first()).toBeVisible();
  expect(sent).toEqual([]);
  await place.fill('1');
  await place.press('Enter');
  await expect(titles(p)).toHaveText([TITLES.C, TITLES.A, TITLES.B]);
  await expect.poll(() => sent).toEqual([{ itemId: 'C', to: 1 }]);
});

test('a refused move puts the list back and says why', async ({ page: p }) => {
  await harness(p, { status: 409 });
  await p.getByRole('button', { name: 'Move Trilobite earlier' }).click();
  await expect(p.getByText('the queue changed meanwhile')).toBeVisible();
  await expect(titles(p)).toHaveText([TITLES.A, TITLES.B, TITLES.C]);
});

test('an item that still can’t be posted says why when approved again', async ({ page: p }) => {
  const sent = await harness(p);
  await p.getByRole('button', { name: 'Approve again: Old radio' }).press('Enter');
  await expect(p.getByText("Can't join the queue yet: add at least one photo.")).toBeVisible();
  expect(sent).toEqual([]);
});

test.describe('in Berlin', () => {
  test.use({ timezoneId: 'Europe/Berlin' });
  test('the first schedule starts with the browser’s timezone', async ({ page: p }) => {
    const sent = await harness(p);
    await p.getByRole('button', { name: 'Save and start posting' }).click();
    await expect.poll(() => sent).toEqual([{ perDay: 1, hour: 9, timezone: 'Europe/Berlin' }]);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });
  test('tapping moves an item, the arrows are thumb-sized and nothing runs off the side', async ({
    page: p,
  }) => {
    const sent = await harness(p);
    const up = p.getByRole('button', { name: 'Move Violet ray machine earlier' });
    const box = await up.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    await up.tap();
    await expect(titles(p)).toHaveText([TITLES.B, TITLES.A, TITLES.C]);
    await expect.poll(() => sent).toEqual([{ itemId: 'B', to: 1 }]);
    expect(
      await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
  });
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the queue has no accessibility violations (${colorScheme})`, async ({ page: p }) => {
    await p.emulateMedia({ colorScheme });
    await harness(p);
    await expect(titles(p)).toHaveCount(3);
    const results = await new AxeBuilder({ page: p })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations).toEqual([]);
  });
}
