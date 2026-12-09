/**
 * The Suggest tags button (Train 1 lane E), in real browsers. Like
 * tags-ui.spec.ts, this serves minimal admin markup with the REAL built admin
 * script (apps/admin/dist) and the real admin security headers (CSP, Trusted
 * Types), and answers the API itself with canned JSON: the built admin needs
 * Cloudflare Access, and tests never call the real AI. The server side (the
 * answer checked against the guide and tree, caps, Notes never sent, photo
 * from R2, new names checked like typed ones) is covered by the core unit
 * tests with a fake model.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.suggest-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');

function builtScript(marker: string): string {
  const name = readdirSync(ASSETS).find(
    (f) => f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes(marker),
  );
  if (!name) throw new Error(`No built admin script has "${marker}": run npm run build.`);
  return name;
}

/** The editor's fields, and the component's markup (components/SuggestTags.astro). */
const body = (photoDisabled: boolean) => `
<label for="title">Title</label>
<input id="title" name="title" type="text" value="Pallasite slice" />
<label for="description">Description</label>
<textarea id="description" name="description">Olivine crystals in iron.</textarea>
<label for="notes">Notes</label>
<textarea id="notes" name="notes">PRIVATE NOTE</textarea>
<form>
  <fieldset><legend>Categories</legend>
    <label><input type="checkbox" name="categoryIds" value="C1" checked /> Meteorites</label>
    <label><input type="checkbox" name="categoryIds" value="C2" /> Stony-Irons</label>
  </fieldset>
  <label for="tags">Tags, separated by commas</label>
  <input id="tags" name="tags" type="text" value="Iron" />
  <div class="suggest-tags" data-suggest="ITEM1">
    <div class="actions">
      <button type="button" class="small" data-suggest-run>Suggest tags</button>
      <label class="inline"><input type="checkbox" data-suggest-photo ${photoDisabled ? 'aria-disabled="true" data-why="There is no photo yet: add one in Photos first."' : 'checked'} /> Include photo</label>
    </div>
    <p class="hint" data-suggest-message role="status"></p>
    <div data-suggest-chips></div>
  </div>
</form>`;

type Sent = { title: string; description: string; includePhoto: boolean };

async function harness(
  p: Page,
  reply: { status: number; json: unknown },
  photoDisabled = false,
): Promise<{ sent: Sent[]; other: string[] }> {
  const sent: Sent[] = [];
  const other: string[] = [];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const script = builtScript('[data-suggest-run]');
  await p.route(`${ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/') {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Suggest harness</title>
<script type="module" src="/_astro/${script}"></script></head><body><main>${body(photoDisabled)}</main></body></html>`,
      });
    }
    if (url.pathname.startsWith('/_astro/')) {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/javascript' },
        body: readFileSync(path.join(ASSETS, path.basename(url.pathname))),
      });
    }
    if (req.method() === 'POST' && url.pathname === '/api/items/ITEM1/suggest') {
      expect(req.headers()['x-cg-request']).toBe('1'); // the CSRF contract (SEC-04)
      sent.push(req.postDataJSON() as Sent);
      return route.fulfill({
        status: reply.status,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(reply.json),
      });
    }
    other.push(`${req.method()} ${url.pathname}`);
    return route.fulfill({ status: 404, body: '' });
  });
  await p.goto(`${ORIGIN}/`);
  return { sent, other };
}

const ANSWER = {
  status: 200,
  json: {
    available: true,
    tags: [
      { name: 'Iron', state: 'existing' },
      { name: 'Pallasite', state: 'existing' },
      { name: 'Seymchan', state: 'new' },
      { name: 'olivine', state: 'restore' },
      { name: '<img src=x onerror=alert(1)>', state: 'new' },
      'A bare string', // not the answer's shape: ignored
      { name: 'Odd', state: 'made-up' },
      { name: 'Odder', state: 'toString' },
    ],
    categories: [
      { id: 'C1', path: 'Rocks › Meteorites' },
      { id: 'C2', path: 'Rocks › Meteorites › Stony-Irons' },
      { id: 'C9', path: 'Not on this page' },
    ],
    photo: false,
  },
};

test('sends the form’s title and description (never the notes) and shows new chips only', async ({
  page: p,
}) => {
  const { sent, other } = await harness(p, ANSWER);
  await p.getByRole('button', { name: 'Suggest tags' }).click();
  await expect(p.getByRole('status')).toContainText('Click a suggestion to add it');
  // The photo is ticked by default when the item has one.
  expect(sent).toEqual([
    { title: 'Pallasite slice', description: 'Olivine crystals in iron.', includePhoto: true },
  ]);
  expect(JSON.stringify(sent)).not.toContain('PRIVATE');

  const chips = p.locator('[data-suggest-chips] button:visible');
  // "Iron" is in the box and Meteorites is ticked; an unknown category and
  // malformed tags are left out. A tag that doesn't exist yet says so, and one
  // in the trash says adding it restores it. The odd tag is text, never HTML.
  await expect(chips).toHaveText([
    '+ Pallasite',
    '+ Seymchan new tag',
    '+ olivine restores from trash',
    '+ <img src=x onerror=alert(1)> new tag',
    '+ Rocks › Meteorites › Stony-Irons',
  ]);
  await expect(p.locator('[data-suggest-chips] img')).toHaveCount(0);
  // The marker is visible text, and part of the button's name for a screen reader.
  const fresh = p.getByRole('button', { name: '+ Seymchan new tag' });
  await expect(fresh.getByText('new tag')).toBeVisible();

  await fresh.click();
  await expect(p.getByLabel('Tags, separated by commas')).toHaveValue('Iron, Seymchan');
  await p.getByRole('button', { name: '+ Pallasite' }).click();
  await expect(p.getByLabel('Tags, separated by commas')).toHaveValue('Iron, Seymchan, Pallasite');
  await p.getByRole('button', { name: '+ Rocks › Meteorites › Stony-Irons' }).click();
  await expect(p.getByLabel('Stony-Irons')).toBeChecked();
  await expect(chips).toHaveText([
    '+ olivine restores from trash',
    '+ <img src=x onerror=alert(1)> new tag',
  ]);
  // Nothing was saved: no other request at all.
  expect(other).toEqual([]);
});

test('Include photo is on by default, and unticking it sends no photo', async ({ page: p }) => {
  const { sent } = await harness(p, { status: 200, json: { ...ANSWER.json, photo: true } });
  await expect(p.getByLabel('Include photo')).toBeChecked();
  await p.getByRole('button', { name: 'Suggest tags' }).click();
  await expect(p.getByRole('status')).toContainText('The photo was included');
  expect(sent[0]?.includePhoto).toBe(true);
  await p.getByLabel('Include photo').uncheck();
  await p.getByRole('button', { name: 'Suggest tags' }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]?.includePhoto).toBe(false);
});

test('with no photo, the box is blocked (it says why) and nothing asks for one', async ({
  page: p,
}) => {
  const { sent } = await harness(p, ANSWER, true);
  await expect(p.getByLabel('Include photo')).toBeDisabled();
  await expect(p.getByLabel('Include photo')).not.toBeChecked();
  await p.getByRole('button', { name: 'Suggest tags' }).click();
  await expect(p.getByRole('status')).toContainText('Click a suggestion');
  expect(sent[0]?.includePhoto).toBe(false);
});

test('when the service is unavailable, it says so plainly', async ({ page: p }) => {
  await harness(p, { status: 200, json: { available: false } });
  await p.getByRole('button', { name: 'Suggest tags' }).click();
  await expect(p.getByRole('status')).toHaveText(
    'Suggestions aren’t available right now. Everything else works as usual.',
  );
  await expect(p.locator('[data-suggest-chips] button')).toHaveCount(0);
  await expect(p.getByRole('button', { name: 'Suggest tags' })).toBeEnabled();
});

test('an expired session says to reload', async ({ page: p }) => {
  await harness(p, { status: 403, json: {} });
  await p.getByRole('button', { name: 'Suggest tags' }).click();
  await expect(p.getByRole('status')).toHaveText(
    'Your session has expired. Reload the page to sign in again.',
  );
});
