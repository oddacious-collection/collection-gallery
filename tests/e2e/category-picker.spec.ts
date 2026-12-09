/**
 * Train 1 lane A: the category picker shows implied parents, and category
 * name boxes show the capitals rule before saving. Like tags-ui.spec.ts,
 * this serves minimal admin markup with the REAL built admin scripts
 * (apps/admin/dist) and the real admin security headers (the built admin
 * needs Cloudflare Access).
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route } from '@playwright/test';
import { securityHeaders } from '../../packages/core/src/headers.ts';
import { expect, test } from './test.ts';

const ORIGIN = 'http://admin.categories-harness.localhost';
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
<html lang="en"><head><meta charset="utf-8"><title>Categories harness</title>
<script type="module" src="/_astro/${script}"></script></head>
<body><main><h1>Harness</h1>${body}</main></body></html>`;

const box = (id: string, name: string, checked = false) =>
  `<label class="inline"><input type="checkbox" name="categoryIds" value="${id}" data-type="checks"${
    checked ? ' checked' : ''
  } /> ${name}</label>`;

/** As CategoryChecks.astro renders it. */
const PICKER = `
<form>
  <fieldset><legend>Categories</legend>
    <ul class="checks tree" data-category-checks>
      <li>${box('MET', 'Meteorites')}
        <ul class="checks tree">
          <li>${box('PAL', 'Pallasites')}
            <ul class="checks tree"><li>${box('MG', 'Main group')}</li></ul>
          </li>
          <li>${box('IRO', 'Irons')}</li>
        </ul>
      </li>
      <li>${box('BOO', 'Books', true)}</li>
    </ul>
  </fieldset>
</form>`;

const NAMES = `
<form>
  <label for="new-top">New top-level category</label>
  <input id="new-top" name="name" type="text" data-name-case />
</form>`;

/** The item editor's Tags card, saved through scripts/api.ts. */
const TAGS = `
<form data-api="/api/items/I1/tags" data-method="PUT" data-label="Tags">
  <label for="tags">Tags, separated by commas</label>
  <input id="tags" name="tags" type="text" data-type="list" value="" />
  <p data-api-message role="status"></p>
  <button type="submit">Save tags</button>
</form>`;

type Reply = { status: number; json: unknown };

async function harness(
  p: Page,
  marker: string,
  body: string,
  answer: (method: string, path: string, json: unknown) => Reply | undefined = () => undefined,
): Promise<void> {
  const headers = securityHeaders({ host: 'admin', environment: 'local' });
  const script = builtScript(marker);
  await p.route(`${ORIGIN}/**`, async (route: Route) => {
    const url = new URL(route.request().url());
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
    const req = route.request();
    const r = answer(req.method(), url.pathname, req.postDataJSON() as unknown);
    if (r) {
      return route.fulfill({
        status: r.status,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(r.json),
      });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await p.goto(`${ORIGIN}/`);
}

test('ticking a category shows it in its parents; both ticked offers to untick the parent', async ({
  page: p,
}) => {
  await harness(p, 'data-category-untick', PICKER);
  const meteorites = p.getByRole('checkbox', { name: 'Meteorites' });
  const pallasites = p.getByRole('checkbox', { name: 'Pallasites' });
  const status = p.locator('p[role="status"]');

  await p.getByRole('checkbox', { name: 'Main group' }).check();
  await expect(meteorites).not.toBeChecked();
  await expect(meteorites).toHaveAccessibleDescription('Included via Main group');
  await expect(pallasites).toHaveAccessibleDescription('Included via Main group');
  await expect(p.getByText('✓ Included via Main group')).toHaveCount(2);
  await expect(status).toHaveText(
    'Main group ticked; the item also shows in Pallasites and Meteorites.',
  );

  // Ticking a parent too: a gentle note, nothing unticked by itself.
  await p.getByRole('checkbox', { name: 'Irons' }).check();
  await meteorites.check();
  await expect(meteorites).toHaveAccessibleDescription(
    /Already included via Main group and Irons, so this tick isn't needed/,
  );
  await expect(status).toContainText('Meteorites: Already included via Main group and Irons');
  await expect(meteorites).toBeChecked();

  const untick = p.getByRole('button', { name: 'Untick Meteorites' });
  await untick.focus();
  await p.keyboard.press('Enter');
  await expect(meteorites).not.toBeChecked();
  await expect(meteorites).toBeFocused();
  await expect(untick).toHaveCount(0);
  await expect(meteorites).toHaveAccessibleDescription('Included via Main group and Irons');
  await expect(status).toContainText('Meteorites unticked');

  // Unticking the subcategories clears the hints.
  await p.getByRole('checkbox', { name: 'Main group' }).uncheck();
  await p.getByRole('checkbox', { name: 'Irons' }).uncheck();
  await expect(meteorites).toHaveAccessibleDescription('');
  await expect(p.getByText(/Included via/)).toHaveCount(0);

  const axe = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
    .analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
});

test('a category name box shows the capitals rule before saving', async ({ page: p }) => {
  await harness(p, 'Will be saved as', NAMES);
  const name = p.getByLabel('New top-level category');
  const preview = p.getByText(/Will be saved as/);
  await expect(preview).toBeHidden();
  await name.fill('rocks  of the moon');
  await expect(preview).toHaveText('Will be saved as “Rocks of the Moon”.');
  await expect(name).toHaveAccessibleDescription('Will be saved as “Rocks of the Moon”.');
  await name.fill('NASA');
  await expect(preview).toBeHidden();
  await name.fill('Rocks of the Moon');
  await expect(preview).toBeHidden();
});

test('saving a tag that was in the trash shows the note instead of reloading', async ({
  page: p,
}) => {
  const note = 'Restored “Iron” from the trash (it’s back on 3 other items too).';
  const sent: unknown[] = [];
  await harness(p, "Another section couldn't be saved", TAGS, (method, path, json) => {
    if (method !== 'PUT' || path !== '/api/items/I1/tags') return undefined;
    sent.push(json);
    return { status: 200, json: { ok: true, note } };
  });
  await p.evaluate(() => {
    (window as unknown as { stayed: boolean }).stayed = true;
  });
  await p.getByLabel('Tags, separated by commas').fill('iron');
  await p.getByRole('button', { name: 'Save tags' }).click();
  await expect(p.getByRole('status')).toHaveText(`Saved. ${note}`);
  expect(sent).toEqual([{ tags: ['iron'] }]);
  // Still the same page: not reloaded away.
  expect(await p.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true);
});
