/**
 * The home page is the feed (D-NEW-C-1, amending PUB-01): every public item,
 * newest first, Newest | Oldest in view, the Latest | Collections switch
 * (sidebar on wide screens, tab row on phones). The old `/items` is a
 * permanent redirect to `/` (D-NEW-P-1). Everything works without JavaScript.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './test.ts';
import { PUBLIC, openListToolsOnPhones } from './helpers.ts';
import { HIDDEN_SLUGS, SENTINELS } from './seed-data.ts';

const slugs = (page: Page) =>
  page.locator('[data-feed] > article').evaluateAll((els) => els.map((e) => e.dataset['slug']));

test.describe('home page = the feed (D-NEW-C-1)', () => {
  test('shows public items as the feed, newest first; Recently posted is gone', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Collection Gallery');
    await expect(page.locator('main .intro a[data-surprise]')).toHaveAttribute('href', '/shuffle');
    await expect(page.locator('main a[href="/slideshow"]')).toBeVisible();
    await expect(page.getByText('Recently posted')).toHaveCount(0);
    const shown = await slugs(page);
    expect(shown.indexOf('seymchan-pallasite-slice')).toBeGreaterThanOrEqual(0);
    expect(shown.indexOf('seymchan-pallasite-slice')).toBeLessThan(
      shown.indexOf('gibeon-iron-meteorite'),
    );
    for (const hidden of HIDDEN_SLUGS) expect(shown).not.toContain(hidden);
    const html = await page.content();
    for (const s of SENTINELS) expect(html).not.toContain(s);
    // The feed's own controls and view switch, as on any list.
    await openListToolsOnPhones(page);
    await expect(page.getByRole('navigation', { name: 'View' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Feed' })).toHaveAttribute('aria-current', 'page');
  });

  test('Newest | Oldest are links in view that keep the view and start from the top', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/?view=list&page=1`);
    await openListToolsOnPhones(page);
    const order = page.getByRole('navigation', { name: 'Order' });
    await expect(order.getByRole('link', { name: 'Newest' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(order.getByRole('link', { name: 'Oldest' })).toHaveAttribute(
      'href',
      '/?view=list&sort=oldest',
    );
    await page.goto(`${PUBLIC}/?sort=oldest`);
    await openListToolsOnPhones(page);
    await expect(order.getByRole('link', { name: 'Oldest' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(order.getByRole('link', { name: 'Newest' })).toHaveAttribute('href', '/');
    // The seed's oldest public item comes first.
    expect((await slugs(page))[0]).toBe('signed-poetry-chapbook');
    // Another sort chosen in Filter and sort: neither is marked.
    await page.goto(`${PUBLIC}/?sort=title`);
    await openListToolsOnPhones(page);
    await expect(order.getByRole('link')).toHaveCount(2);
    await expect(order.locator('[aria-current]')).toHaveCount(0);
  });

  test('/items is a permanent redirect to /, keeping the query (D-NEW-P-1)', async ({
    request,
  }) => {
    const plain = await request.get(`${PUBLIC}/items`, { maxRedirects: 0 });
    expect(plain.status()).toBe(301);
    expect(plain.headers()['location']).toBe('/');
    expect(plain.headers()['set-cookie']).toBeUndefined();
    const query = await request.get(`${PUBLIC}/items?tag=iron&view=list&page=1`, {
      maxRedirects: 0,
    });
    expect(query.status()).toBe(301);
    expect(query.headers()['location']).toBe('/?tag=iron&view=list&page=1');
    // Followed, an old tag link lands on the same list.
    const tagged = await request.get(`${PUBLIC}/items?tag=iron`);
    expect(tagged.status()).toBe(200);
    expect(new URL(tagged.url()).pathname).toBe('/');
    const html = await tagged.text();
    expect(html).toContain('data-slug="gibeon-iron-meteorite"');
    expect(html).not.toContain('data-slug="first-edition-dune"');
    // A renamed tag (D-84) still ends on the new tag's list, on /.
    const renamed = await request.get(`${PUBLIC}/items?tag=space-rock`);
    expect(renamed.status()).toBe(200);
    const to = new URL(renamed.url());
    expect(to.pathname).toBe('/');
    expect(to.searchParams.getAll('tag')).toEqual(['space-rocks']);
    // A POST is refused as before, not redirected.
    expect((await request.post(`${PUBLIC}/items`, { form: { a: 'b' } })).status()).toBe(405);
    // One address for search engines: /items is not in the sitemap.
    const sitemap = await (await request.get(`${PUBLIC}/sitemap.xml`)).text();
    expect(sitemap).not.toMatch(/<loc>[^<]*\/items<\/loc>/);
    expect(sitemap).toMatch(/<loc>[^<]*\/collections<\/loc>/);
  });

  test('header: Latest and Collections elsewhere, left to the switch on home and Collections', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/about`);
    const site = page.getByRole('navigation', { name: 'Site', exact: true });
    await expect(site.getByRole('link', { name: 'Latest' })).toHaveAttribute('href', '/');
    await expect(site.getByRole('link', { name: 'Collections' })).toHaveAttribute(
      'href',
      '/collections',
    );
    await expect(page.getByRole('navigation', { name: 'Browse' })).toHaveCount(0);
    for (const path of ['/', '/collections']) {
      await page.goto(`${PUBLIC}${path}`);
      await expect(page.getByRole('navigation', { name: 'Site', exact: true })).toHaveCount(0);
      await expect(page.getByRole('navigation', { name: 'Browse' })).toBeVisible();
    }
  });

  test('Collections: the switch, the top-level photo tiles, then every collection', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/collections`);
    const browse = page.getByRole('navigation', { name: 'Browse' });
    await expect(browse.getByRole('link', { name: 'Collections' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const tiles = page.locator('main .card-grid .card a');
    await expect(tiles.filter({ hasText: 'Meteorites' })).toHaveAttribute(
      'href',
      '/category/meteorites',
    );
    await expect(tiles.filter({ hasText: 'Books' })).toBeVisible();
    // Subcategories stay in the list, not the tiles.
    await expect(tiles.filter({ hasText: 'Pallasites' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Every collection' })).toBeVisible();
    await browse.getByRole('link', { name: 'Latest' }).click();
    await expect(page).toHaveURL(`${PUBLIC}/`);
  });

  test('the switch is a sidebar on wide screens and a tab row on phones', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${PUBLIC}/`);
    const browse = page.getByRole('navigation', { name: 'Browse' });
    const feed = page.locator('[data-feed]');
    const wide = { nav: await browse.boundingBox(), feed: await feed.boundingBox() };
    expect(wide.nav && wide.feed && wide.nav.x + wide.nav.width <= wide.feed.x).toBe(true);
    await page.setViewportSize({ width: 375, height: 800 });
    const phone = { nav: await browse.boundingBox(), feed: await feed.boundingBox() };
    expect(phone.nav && phone.feed && phone.nav.y + phone.nav.height <= phone.feed.y).toBe(true);
  });
});

test.describe('home page without JavaScript (D-NEW-C-1)', () => {
  test.use({ javaScriptEnabled: false });

  test('Newest | Oldest and Latest | Collections are plain links', async ({ page }) => {
    await page.goto(`${PUBLIC}/`);
    await openListToolsOnPhones(page);
    await page
      .getByRole('navigation', { name: 'Order' })
      .getByRole('link', { name: 'Oldest' })
      .click();
    await expect(page).toHaveURL(`${PUBLIC}/?sort=oldest`);
    expect(await slugs(page)).toContain('signed-poetry-chapbook');
    await page
      .getByRole('navigation', { name: 'Browse' })
      .getByRole('link', { name: 'Collections' })
      .click();
    await expect(page).toHaveURL(`${PUBLIC}/collections`);
  });
});
