/**
 * "More like this" (discovery step 1) on the seeded public site: the row
 * under an item, the full list at /item/{slug}/similar, and INV-1 (a hidden
 * item never appears, and its list is the identical 404). Needs
 * `npm run db:migrate:local && npm run db:seed:local` before the build runs.
 *
 * The seed: Seymchan (Pallasites, under Meteorites; tags Olivine, Iron),
 * Gibeon (Meteorites; Iron), Campo del Cielo (Meteorites), Dune and the
 * chapbook (Books). A private item is filed in Meteorites and a trashed one
 * in Books: they share the tree, so they would show if the rule broke.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './test.ts';
import { PUBLIC, expectNoCookies, expectSecurityHeaders } from './helpers.ts';
import { HIDDEN_SLUGS, SENTINELS } from './seed-data.ts';

function expectNoSentinels(text: string, where: string): void {
  for (const s of SENTINELS) expect(text.includes(s), `${where} contains ${s}`).toBe(false);
}

const rowLinks = (html: string): string[] => {
  const section = /<section class="more-like-this"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
  return [...section.matchAll(/href="\/item\/([a-z0-9-]+)"/g)].map((m) => m[1] ?? '');
};

test.describe('More like this (discovery step 1)', () => {
  test('under an item: best match first, nothing hidden, no padding', async ({ request }) => {
    // Gibeon shares a tag and the Meteorites tree; Campo the tree only.
    const seymchan = await (await request.get(`${PUBLIC}/item/seymchan-pallasite-slice`)).text();
    expect(seymchan).toContain('More like this');
    expect(rowLinks(seymchan)).toEqual(['gibeon-iron-meteorite', 'campo-del-cielo-fragment']);
    expectNoSentinels(seymchan, 'Seymchan');
    // Two matches fit the row: no "See more" link to a list with nothing new.
    expect(seymchan).not.toContain('See more like this');

    // Books: the other book, never a meteorite (unrelated items never pad the row).
    const dune = await (await request.get(`${PUBLIC}/item/first-edition-dune`)).text();
    expect(rowLinks(dune)).toEqual(['signed-poetry-chapbook']);
    expectNoSentinels(dune, 'Dune');

    // The feed loads more items, but the row is the visited item's alone.
    const feed = await (await request.get(`${PUBLIC}/feed?offset=0&limit=5`)).text();
    expect(feed).not.toContain('More like this');
  });

  test('the row comes after the item, and its cards are plain links with alt text', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/item/gibeon-iron-meteorite`);
    const row = page.getByRole('region', { name: 'More like this' });
    await expect(row.getByRole('link')).toHaveCount(2);
    await expect(row.getByRole('link').first()).toHaveAttribute(
      'href',
      '/item/seymchan-pallasite-slice',
    );
    for (const img of await row.locator('img').all()) {
      expect((await img.getAttribute('alt'))?.trim()).toBeTruthy();
    }
    // Keyboard order: the item's own links ("Something completely
    // different" last among them), then the row.
    const order = await page.evaluate(() => {
      const links = [...document.querySelectorAll('a[href]')];
      const different = links.findIndex((a) => a.textContent?.includes('completely different'));
      const first = links.findIndex((a) => a.closest('.more-like-this'));
      return { different, first };
    });
    expect(order.different).toBeGreaterThan(-1);
    expect(order.first).toBeGreaterThan(order.different);
  });

  test('the full list: grid and list views, headers, no leaks, accessible in both colour modes', async ({
    page,
    request,
    browser,
  }) => {
    for (const url of [
      '/item/seymchan-pallasite-slice/similar',
      '/item/seymchan-pallasite-slice/similar?view=list',
    ]) {
      const res = await request.get(`${PUBLIC}${url}`);
      expect(res.status(), url).toBe(200);
      expectSecurityHeaders(res, 'public');
      expectNoCookies(res);
      const html = await res.text();
      expectNoSentinels(html, url);
      expect(html).toContain('<meta name="robots" content="noindex');
      expect(html).toContain('href="/item/gibeon-iron-meteorite"');
      expect(html).toContain('href="/item/campo-del-cielo-fragment"');
      expect(html).not.toContain('href="/item/first-edition-dune"');
    }
    for (const colorScheme of ['light', 'dark'] as const) {
      const context = await browser.newContext({ colorScheme });
      const p = await context.newPage();
      await p.goto(`${PUBLIC}/item/seymchan-pallasite-slice/similar`);
      const axe = await new AxeBuilder({ page: p })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
      await context.close();
    }
    // Works without JavaScript; no console errors with it.
    const problems: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
    await page.waitForLoadState('networkidle');
    expect(problems).toEqual([]);
  });

  test('every hidden or unknown item: its full list is the identical 404', async ({ request }) => {
    const body = await (await request.get(`${PUBLIC}/no-such-page`)).text();
    for (const url of [
      ...HIDDEN_SLUGS.map((s) => `/item/${s}/similar`),
      '/item/no-such-item/similar',
      '/item/dune-first-edition-old/similar',
    ]) {
      const res = await request.get(`${PUBLIC}${url}`);
      expect(res.status(), url).toBe(404);
      expect(await res.text(), url).toBe(body);
    }
  });
});
