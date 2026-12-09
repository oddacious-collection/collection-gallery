/**
 * The tag manager's one Rename box and the item editor's tag hints (D-90).
 * Like drag-order.spec.ts, this serves minimal admin markup with the REAL
 * built admin scripts (apps/admin/dist) and the real admin security headers,
 * and answers the API itself (the built admin needs Cloudflare Access).
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.tags-harness.localhost';
const ASSETS = path.join(import.meta.dirname, '../../apps/admin/dist/client/_astro');

/** The built admin script that contains `marker`. */
function builtScript(marker: string): string {
  const name = readdirSync(ASSETS).find(
    (f) => f.endsWith('.js') && readFileSync(path.join(ASSETS, f), 'utf8').includes(marker),
  );
  if (!name) throw new Error(`No built admin script has "${marker}": run npm run build.`);
  return name;
}

const page = (script: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Tags harness</title>
<script type="module" src="/_astro/${script}"></script></head>
<body><main>${body}</main></body></html>`;

const TAGS_PAGE = `
<label for="tag-search">Find a tag</label>
<input id="tag-search" type="search" data-tag-search />
<p data-tag-search-none hidden>No tag matches.</p>
<ul>
  <li data-tag-row data-name="iron"><span>Iron</span></li>
  <li data-tag-row data-name="meteorite"><span>meteorite</span>
    <form data-tag-rename data-id="T1" data-name="meteorite">
      <label for="name-T1">Rename to</label>
      <input id="name-T1" name="name" type="text" value="meteorite" />
      <p data-api-message role="status"></p>
      <button type="submit">Rename</button>
    </form>
  </li>
</ul>`;

const ITEM_PAGE = `
<form>
  <label for="tags">Tags, separated by commas</label>
  <input id="tags" name="tags" type="text" aria-describedby="hints" data-known-tags='["Meteorites","Iron","Pallasite"]' />
  <div id="hints" data-tag-hints></div>
</form>`;

type Patch = { name: string; combine?: boolean };

/** Serves `body` at / (any query) and answers PATCH /api/tags/T1 with `reply`. */
async function harness(
  p: Page,
  marker: string,
  body: string,
  reply: (b: Patch) => { status: number; json: unknown } = () => ({ status: 404, json: {} }),
): Promise<Patch[]> {
  const sent: Patch[] = [];
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const script = builtScript(marker);
  await p.route(`${ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/') {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
        body: page(script, body),
      });
    }
    if (url.pathname.startsWith('/_astro/')) {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'text/javascript' },
        body: readFileSync(path.join(ASSETS, path.basename(url.pathname))),
      });
    }
    if (req.method() === 'PATCH' && url.pathname === '/api/tags/T1') {
      expect(req.headers()['x-cg-request']).toBe('1'); // the CSRF contract (SEC-04)
      const b = req.postDataJSON() as Patch;
      sent.push(b);
      const r = reply(b);
      return route.fulfill({
        status: r.status,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(r.json),
      });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await p.goto(`${ORIGIN}/`);
  return sent;
}

const TAKEN = {
  status: 409,
  json: { error: 'conflict', reasons: ['tag_exists'], tag: 'meteorites', items: 3, mine: 2 },
};

test('a taken name asks to combine; yes sends combine and shows the result', async ({
  page: p,
}) => {
  const sent = await harness(p, 'data-tag-rename', TAGS_PAGE, (b) =>
    b.combine ? { status: 200, json: { kind: 'combined', name: 'Meteorites', items: 4 } } : TAKEN,
  );
  let question = '';
  p.once('dialog', (d) => {
    question = d.message();
    void d.accept();
  });
  await p.getByLabel('Rename to').fill('Meteorites');
  await p.getByRole('button', { name: 'Rename' }).click();
  await p.waitForURL(/done=/);
  expect(question).toContain('"meteorites" already exists on 3 items');
  expect(question).toContain('will all be tagged "Meteorites"');
  expect(sent).toEqual([{ name: 'Meteorites' }, { name: 'Meteorites', combine: true }]);
  expect(new URL(p.url()).searchParams.get('done')).toBe(
    'Combined: "meteorite" is gone and 4 items now show "Meteorites".',
  );
});

test('saying no to combining changes nothing', async ({ page: p }) => {
  const sent = await harness(p, 'data-tag-rename', TAGS_PAGE, () => TAKEN);
  p.once('dialog', (d) => void d.dismiss());
  await p.getByLabel('Rename to').fill('Meteorites');
  await p.getByRole('button', { name: 'Rename' }).click();
  await expect(p.getByRole('status')).toHaveText('Nothing was changed.');
  expect(sent).toEqual([{ name: 'Meteorites' }]);
});

test('a free name renames and says how many items changed', async ({ page: p }) => {
  await harness(p, 'data-tag-rename', TAGS_PAGE, () => ({
    status: 200,
    json: { kind: 'renamed', name: 'Space rock', items: 2 },
  }));
  await p.getByLabel('Rename to').fill('Space rock');
  await p.getByRole('button', { name: 'Rename' }).click();
  await p.waitForURL(/done=/);
  expect(new URL(p.url()).searchParams.get('done')).toBe(
    'Renamed: 2 items now show "Space rock" instead of "meteorite".',
  );
});

test('Find a tag hides rows that do not match', async ({ page: p }) => {
  await harness(p, 'data-tag-rename', TAGS_PAGE);
  const rows = p.locator('[data-tag-row]');
  await p.getByLabel('Find a tag').fill('met');
  await expect(rows.filter({ hasText: 'Iron' })).toBeHidden();
  await expect(rows.filter({ hasText: 'meteorite' }).first()).toBeVisible();
  await p.getByLabel('Find a tag').fill('zzz');
  await expect(p.getByText('No tag matches.')).toBeVisible();
});

test('item tags: suggestions while typing and "Did you mean…?"', async ({ page: p }) => {
  await harness(p, 'data-known-tags', ITEM_PAGE);
  const box = p.getByLabel('Tags, separated by commas');
  await box.fill('meteorit');
  // A match for the word being typed is offered (once, not also as "Did you mean").
  await expect(p.getByRole('button', { name: 'Meteorites' })).toHaveCount(1);
  await box.fill('meteorite, ir');
  await expect(p.getByText('“meteorite” would be a new tag. Did you mean:')).toBeVisible();
  await p.getByRole('button', { name: 'Iron' }).click();
  await expect(box).toHaveValue('meteorite, Iron');
  await p.getByRole('button', { name: 'Meteorites' }).click();
  await expect(box).toHaveValue('Meteorites, Iron');
  await expect(p.locator('[data-tag-hints] button')).toHaveCount(0);
});

const REVIEW_PAGE = `
<form data-review="ITEM1" data-filter="all">
  <fieldset><legend>Categories</legend>
    <label><input type="checkbox" name="categoryIds" value="C1" /> Meteorites</label>
    <label><input type="checkbox" name="categoryIds" value="C2" /> Books</label>
  </fieldset>
  <label for="review-tags">Tags, separated by commas</label>
  <input id="review-tags" name="tags" type="text" value="" />
  <div data-category-tags='{"C1":["Fusion crust","Iron"],"C2":["Iron","Signed"]}'></div>
  <p data-review-message role="status"></p>
</form>`;

test('review queue: the ticked categories suggest tags (D-91)', async ({ page: p }) => {
  await harness(p, 'data-category-tags', REVIEW_PAGE);
  const offered = p.locator('[data-category-tags] button:visible');
  await expect(offered).toHaveCount(0);
  await p.getByLabel('Meteorites').check();
  await expect(offered).toHaveText(['+ Fusion crust', '+ Iron']);
  const box = p.getByLabel('Tags, separated by commas');
  await box.fill('iron');
  await expect(offered).toHaveText(['+ Fusion crust']);
  await p.getByRole('button', { name: '+ Fusion crust' }).click();
  await expect(box).toHaveValue('iron, Fusion crust');
  await p.getByLabel('Books').check();
  await expect(offered).toHaveText(['+ Signed']);
});

const BULK_PAGE = `
<div data-bulk data-bulk-max="50">
  <label><input type="checkbox" data-bulk-all /> Select all</label>
  <span data-bulk-count></span>
  <label for="bulk-action">Action</label>
  <select id="bulk-action" data-bulk-action>
    <option value="">Choose an action…</option>
    <option value="add-tag">Add a tag…</option>
    <option value="remove-tag">Remove a tag…</option>
  </select>
  <input id="bulk-tag" data-bulk-value="tag" type="text" list="bulk-tags"
    data-all-tags='["Iron","achondrite","Pallasite"]' hidden />
  <datalist id="bulk-tags"></datalist>
  <button type="button" data-bulk-apply aria-disabled="true" data-why="Tick at least one item in the list first.">Apply</button>
  <p data-bulk-message role="status"></p>
</div>
<ul>
  <li><input type="checkbox" data-bulk-pick value="A" data-tags='["iron","Olivine"]' aria-label="Select A" /></li>
  <li><input type="checkbox" data-bulk-pick value="B" data-tags='["Fusion crust"]' aria-label="Select B" /></li>
</ul>`;

test('bulk tag dropdown: every tag to add; only the ticked items’ tags to remove', async ({
  page: p,
}) => {
  await harness(p, 'data-bulk-pick', BULK_PAGE);
  const options = () =>
    p
      .locator('#bulk-tags option')
      .evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  await p.getByLabel('Select A', { exact: true }).check();
  await p.getByLabel('Action').selectOption('add-tag');
  await expect.poll(options).toEqual(['achondrite', 'Iron', 'Pallasite']);
  await p.getByLabel('Action').selectOption('remove-tag');
  await expect.poll(options).toEqual(['iron', 'Olivine']);
  await p.getByLabel('Select B', { exact: true }).check();
  await expect.poll(options).toEqual(['Fusion crust', 'iron', 'Olivine']);
});
