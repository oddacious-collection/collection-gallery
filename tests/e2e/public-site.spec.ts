/**
 * The public site with real (seeded) data: PUB-01/04/05/07/08/15, MED-10,
 * NFR-03 accessibility and INV-1/INV-3 on every page type. Needs
 * `npm run db:migrate:local && npm run db:seed:local` before the build runs.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type APIRequestContext, type Page } from '@playwright/test';
import { VISITOR_LIMITS, nextAllowedAt } from '../../packages/core/src/visitor-limit.ts';
import { expect, test } from './test.ts';
import {
  MEDIA,
  PUBLIC,
  expectNoCookies,
  expectSecurityHeaders,
  firstParty,
  openListToolsOnPhones,
} from './helpers.ts';
import {
  HIDDEN_SLUGS,
  PUBLIC_SLUGS,
  SEED_MANIFEST,
  SENTINELS,
  type SeedManifest,
} from './seed-data.ts';

const manifest = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '../..', SEED_MANIFEST), 'utf8'),
) as SeedManifest;

const PAGES = [
  '/',
  '/category/meteorites',
  '/category/pallasites',
  '/category/meteorites?view=grid',
  '/?view=grid',
  // List and Masonry (D-81).
  '/?view=list',
  '/?view=masonry',
  '/category/meteorites?view=masonry',
  '/search?q=olivine&view=list',
  // Shuffle mode (D-83).
  '/item/gibeon-iron-meteorite?shuffle=testtest&n=1',
  // "Something completely different" lands here (discovery step 2).
  '/item/first-edition-dune?away=meteorites&shuffle=testtest&n=1',
  // Filtered and sorted (D-82).
  '/?tag=iron&sort=category&view=list',
  '/collections',
  '/about',
  '/using-photos',
  '/privacy',
  '/slideshow',
  '/search?q=olivine&view=feed',
  '/item/seymchan-pallasite-slice',
  '/item/seymchan-pallasite-slice?in=meteorites',
  '/item/seymchan-pallasite-slice/photo/1',
  // Photo and video (PUB-06), and the video's full-screen view.
  '/item/gibeon-iron-meteorite',
  '/item/gibeon-iron-meteorite/photo/2',
  '/search?q=olivine',
  '/search',
];

function expectNoSentinels(text: string, where: string): void {
  for (const s of SENTINELS) expect(text.includes(s), `${where} contains ${s}`).toBe(false);
}

async function watchPage(page: Page) {
  const problems: string[] = [];
  page.on('request', (req) => {
    // blob: URLs of the site's own origin are made by the browser itself
    // (WebKit draws its video controls' icons that way); no network request.
    const url = req.url();
    if (!firstParty(url) && !url.startsWith(`blob:${PUBLIC}/`)) {
      problems.push(`third-party: ${url}`);
    }
  });
  page.on('console', (m) => {
    if (m.type() === 'error' || /content security policy/i.test(m.text())) problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  return problems;
}

test.describe('every public page type', () => {
  for (const url of PAGES) {
    test(`${url}: headers, accessibility, privacy, no leaks`, async ({
      page,
      context,
      request,
    }) => {
      const res = await request.get(`${PUBLIC}${url}`);
      expect(res.status()).toBe(200);
      expectSecurityHeaders(res, 'public');
      expectNoCookies(res);
      expectNoSentinels(await res.text(), url);

      const problems = await watchPage(page);
      await page.goto(`${PUBLIC}${url}`);
      await page.waitForLoadState('networkidle');
      const axe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
      expect(problems).toEqual([]);
      expect(await context.cookies()).toEqual([]);
      const storage = await page.evaluate(() => localStorage.length + sessionStorage.length);
      expect(storage).toBe(0);
      // No inline code or styles. The one exception is structured data
      // (RGT-04): a JSON-LD data block that browsers never run; it must parse.
      const inline = await page.evaluate(() => ({
        code: document.querySelectorAll(
          'script:not([src]):not([type="application/ld+json"]), style, [style]',
        ).length,
        data: [...document.querySelectorAll('script[type="application/ld+json"]')].map(
          (s) => s.textContent ?? '',
        ),
      }));
      expect(inline.code).toBe(0);
      for (const block of inline.data) expect(() => JSON.parse(block) as unknown).not.toThrow();
      expectNoSentinels(await page.content(), `${url} (rendered)`);
    });
  }
});

// D-68: the charcoal (dark) colours must pass the same accessibility checks,
// contrast above all, as the slate (light) ones above.
test.describe('every public page type in dark mode', () => {
  test.use({ colorScheme: 'dark' });
  for (const url of PAGES) {
    test(`${url}: accessibility in dark mode`, async ({ page }) => {
      await page.goto(`${PUBLIC}${url}`);
      await page.waitForLoadState('networkidle');
      expect(
        await page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches),
      ).toBe(true);
      const axe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
    });
  }
});

test.describe('not found (PUB-15) and redirects', () => {
  test('every non-public item, unknown item and hidden category gets the identical 404', async ({
    request,
  }) => {
    const reference = await request.get(`${PUBLIC}/no-such-page`);
    expect(reference.status()).toBe(404);
    const body = await reference.text();
    for (const url of [
      ...HIDDEN_SLUGS.map((s) => `/item/${s}`),
      ...HIDDEN_SLUGS.map((s) => `/item/${s}/photo/1`),
      '/item/no-such-item',
      '/category/sentinel-hidden-category',
      '/category/no-such-category',
      '/item/seymchan-pallasite-slice/photo/9',
      // Not a photo number (the M7 active scan): the same 404, not photo 1.
      '/item/seymchan-pallasite-slice/photo/1.bak',
      '/item/seymchan-pallasite-slice/photo/01',
      '/item/seymchan-pallasite-slice/photo/1x',
    ]) {
      const res = await request.get(`${PUBLIC}${url}`);
      expect(res.status(), url).toBe(404);
      expect(await res.text(), url).toBe(body);
      expectSecurityHeaders(res, 'public');
    }
    // M5: embeds (PUB-13) and the slideshow (PUB-11) of anything non-public
    // are the same 404. Embed headers depend on the path alone (framing is
    // allowed under /embed/), so only the status and body are compared.
    for (const url of [
      ...HIDDEN_SLUGS.map((s) => `/embed/item/${s}`),
      '/embed/item/no-such-item',
      '/embed/category/sentinel-hidden-category',
      '/slideshow?in=sentinel-hidden-category',
      '/slideshow?in=no-such-category',
    ]) {
      const res = await request.get(`${PUBLIC}${url}`);
      expect(res.status(), url).toBe(404);
      expect(await res.text(), url).toBe(body);
      expectNoCookies(res);
    }
  });

  test('an old slug answers 301 to the current one, keeping the list', async ({ request }) => {
    const res = await request.get(`${PUBLIC}/item/dune-first-edition-old?in=books`, {
      maxRedirects: 0,
    });
    expect(res.status()).toBe(301);
    expect(res.headers()['location']).toBe('/item/first-edition-dune?in=books');
  });
});

test.describe('photos (MED-10)', () => {
  test('public sizes are served with type, nosniff and ranges', async ({ request }) => {
    const key = manifest.mediaKeys['seymchan-pallasite-slice']?.variants[0] ?? '';
    const res = await request.get(`${MEDIA}/media/${key}`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toMatch(/^image\/(webp|jpeg)$/);
    expect(res.headers()['x-content-type-options']).toBe('nosniff');
    expectNoCookies(res);
    const part = await request.get(`${MEDIA}/media/${key}`, { headers: { range: 'bytes=0-3' } });
    expect(part.status()).toBe(206);
    expect((await part.body()).length).toBe(4);
  });

  test('photos of non-public items, and every master, are 404', async ({ request }) => {
    for (const slug of HIDDEN_SLUGS) {
      for (const key of manifest.mediaKeys[slug]?.variants ?? []) {
        expect((await request.get(`${MEDIA}/media/${key}`)).status(), `${slug} ${key}`).toBe(404);
      }
    }
    for (const slug of [...PUBLIC_SLUGS, ...HIDDEN_SLUGS]) {
      const original = manifest.mediaKeys[slug]?.original ?? '';
      expect((await request.get(`${MEDIA}/media/${original}`)).status(), `${slug} master`).toBe(
        404,
      );
    }
  });

  test('a photo without alt text is described by its item title alone (owner, 2026-12-08)', async ({
    page,
  }) => {
    const title = 'Seymchan pallasite slice'; // seeded photos with no alt text
    const ogAlt = () => page.locator('meta[property="og:image:alt"]').getAttribute('content');

    await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
    const carousel = page.locator('article[data-slug="seymchan-pallasite-slice"] .carousel img');
    expect(await carousel.count()).toBe(2);
    for (const alt of await carousel.evaluateAll((els) => els.map((e) => e.getAttribute('alt'))))
      expect(alt).toBe(title);
    expect(await ogAlt()).toBe(title);

    await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice/photo/2`);
    await expect(page.locator('.viewer img')).toHaveAttribute('alt', title);

    // Owner-written text wins (the video); the photo beside it gets the title.
    await page.goto(`${PUBLIC}/item/gibeon-iron-meteorite`);
    const gibeon = page.locator('article[data-slug="gibeon-iron-meteorite"]');
    await expect(gibeon.locator('[data-label]')).toHaveAttribute(
      'data-label',
      'Gibeon slice turning in the light',
    );
    const alts = await gibeon
      .locator('.carousel img')
      .evaluateAll((els) => els.map((e) => e.getAttribute('alt')));
    expect(alts.sort()).toEqual(['Gibeon iron meteorite', 'Gibeon slice turning in the light']);

    // The slideshow and a category's link preview: never an empty description.
    await page.goto(`${PUBLIC}/slideshow`);
    for (const alt of await page
      .locator('[data-slide] img')
      .evaluateAll((els) => els.map((e) => e.getAttribute('alt'))))
      expect(alt?.trim()).toBeTruthy();
    await page.goto(`${PUBLIC}/category/meteorites`);
    expect((await ogAlt())?.trim()).toBeTruthy();
  });

  test('a tag opens the items with that tag, not a word search (D-165)', async ({ page }) => {
    await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
    const article = page.locator('article[data-slug="seymchan-pallasite-slice"]');
    const olivine = article.locator('.item-tags a', { hasText: '#Olivine' });
    await expect(olivine).toHaveAttribute('href', '/?tag=olivine');
    await olivine.click();
    await expect(page).toHaveURL(`${PUBLIC}/?tag=olivine`);
    await expect(page.locator('article[data-slug="seymchan-pallasite-slice"]')).toBeVisible();
    // Gibeon is tagged Iron, not Olivine: a tag list shows only its own items.
    await expect(page.locator('[data-slug="gibeon-iron-meteorite"]')).toHaveCount(0);

    await page.goto(`${PUBLIC}/?tag=iron`);
    await expect(page.locator('article[data-slug="seymchan-pallasite-slice"]')).toBeVisible();
    await expect(page.locator('article[data-slug="gibeon-iron-meteorite"]')).toBeVisible();
  });

  test('a photo waiting in the inbox is never public (D-55)', async ({ request }) => {
    const { variants, original } = manifest.inbox;
    expect(variants.length).toBeGreaterThan(0);
    for (const key of [...variants, original]) {
      expect((await request.get(`${MEDIA}/media/${key}`)).status(), key).toBe(404);
    }
  });
});

test.describe('search (PUB-08)', () => {
  test('finds public items by tag, category and prefix; never non-public ones', async ({
    request,
  }) => {
    const find = async (q: string) =>
      (await request.get(`${PUBLIC}/search?q=${encodeURIComponent(q)}`)).text();
    expect(await find('olivine')).toContain('/item/seymchan-pallasite-slice');
    expect(await find('pallas')).toContain('/item/seymchan-pallasite-slice');
    expect(await find('meteorites')).toContain('/item/campo-del-cielo-fragment');
    for (const q of ['sentinel', 'SENTINEL-PRIVATE-TITLE', 'hidden', '987654321']) {
      const html = await find(q);
      expect(html, q).toContain('No matches');
      for (const slug of HIDDEN_SLUGS) expect(html).not.toContain(`/item/${slug}`);
      // The page repeats the visitor's own query; nothing else may match a sentinel.
      expectNoSentinels(html.split(q).join(''), `search ${q}`);
    }
    // FTS syntax from visitors is just words.
    const res = await request.get(
      `${PUBLIC}/search?q=${encodeURIComponent('title:x OR "y" NEAR(z) *')}`,
    );
    expect(res.status()).toBe(200);
  });

  test('within a collection: only that one; any other "in" searches everything (NFR-01, Train 7)', async ({
    request,
  }) => {
    // The search starts before the collections are known, by the address's
    // `in`; one the form doesn't offer (a subcollection, a hidden one) must
    // still search everything, as before.
    const found = async (inParam: string) => {
      const res = await request.get(`${PUBLIC}/search?q=iron${inParam ? `&in=${inParam}` : ''}`);
      expect(res.status(), inParam).toBe(200);
      const html = await res.text();
      for (const slug of HIDDEN_SLUGS) expect(html, inParam).not.toContain(`/item/${slug}`);
      return {
        html,
        // The "In" menu alone (the sort menu has its own selected option).
        inMenu: /<select id="in"[\s\S]*?<\/select>/.exec(html)?.[0] ?? '',
        slugs: [...new Set([...html.matchAll(/href="\/item\/([a-z0-9-]+)/g)].map((m) => m[1]))],
      };
    };
    const everything = await found('');
    expect(everything.slugs.sort()).toEqual(['gibeon-iron-meteorite', 'seymchan-pallasite-slice']);
    const meteorites = await found('meteorites');
    expect(meteorites.slugs.sort()).toEqual(everything.slugs);
    expect(meteorites.inMenu).toMatch(/<option value="meteorites" selected/);
    expect((await found('books')).html).toContain('No matches');
    for (const other of ['pallasites', 'sentinel-hidden-category']) {
      const r = await found(other);
      expect(r.slugs.sort(), other).toEqual(everything.slugs);
      expect(r.inMenu, other).toContain('All collections');
      expect(r.inMenu, other).not.toMatch(/ selected/);
    }
  });

  test('public custom fields are on the item page and searchable; admin ones never (D-79)', async ({
    page,
    request,
  }) => {
    await page.goto(`${PUBLIC}/item/gibeon-iron-meteorite`);
    // Scoped to the item's own article: the feed loads its neighbours below.
    const facts = page.locator('article[data-slug="gibeon-iron-meteorite"] .item-fields');
    await expect(facts.locator('dt')).toHaveText(['Classification', 'Weight (g)']);
    await expect(facts.locator('dd')).toHaveText(['Iron, IVA', '123.4']);
    // Inherited from Meteorites by a Pallasites item (CNT-04).
    await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
    await expect(
      page.locator('article[data-slug="seymchan-pallasite-slice"] .item-fields dd'),
    ).toHaveText(['Pallasite, PMG']);

    const html = await (await request.get(`${PUBLIC}/search?q=IVA`)).text();
    expect(html).toContain('/item/gibeon-iron-meteorite');
    expect(html).not.toContain('/item/seymchan-pallasite-slice');
  });

  test('the feed fragment never contains non-public items', async ({ request }) => {
    for (const ctx of [
      '',
      'in=meteorites',
      'in=books',
      'in=sentinel-hidden-category',
      'q=sentinel',
    ]) {
      const res = await request.get(`${PUBLIC}/feed?${ctx}&offset=0&limit=5`);
      expect(res.status()).toBe(200);
      const html = await res.text();
      expectNoSentinels(html, `feed ${ctx}`);
      for (const slug of HIDDEN_SLUGS) expect(html).not.toContain(`/item/${slug}`);
    }
  });
});

test.describe('search words in item, feed and slideshow addresses (R-14)', () => {
  test('one search counts once however its results are browsed; new words count as new searches', async ({
    request,
  }) => {
    // The search itself, then its pages, views, items, feed and slideshow:
    // well past the 10-in-10-seconds limit, and none of it refused.
    expect((await request.get(`${PUBLIC}/search?q=iron`)).status()).toBe(200);
    const sameSearch = [
      '/search?q=iron&view=list',
      '/search?q=iron&view=feed',
      '/search?q=IRON',
      '/item/gibeon-iron-meteorite?q=iron',
      '/item/seymchan-pallasite-slice?q=iron',
      '/feed?q=iron&offset=0&limit=2',
      '/feed?q=iron&offset=1&limit=2',
      '/slideshow?q=iron',
      '/slideshow?q=iron&i=1',
      '/search?q=iron&view=masonry',
      '/item/gibeon-iron-meteorite?q=iron&view=grid',
      '/search?q=iron%20',
    ];
    for (const path of sameSearch) {
      const res = await request.get(`${PUBLIC}${path}`);
      expect(res.status(), path).toBe(200);
    }
    const inSearch = await request.get(`${PUBLIC}/item/gibeon-iron-meteorite?q=iron`);
    expect(await inSearch.text()).toContain('href="/search?q=iron"'); // still in its search
    // Only a refused one says no-store (the leak crawler tells them apart by it).
    expect(inSearch.headers()['cache-control'] ?? '').not.toContain('no-store');

    // New words in item addresses are new searches: they count, and once
    // over the limit the item is still shown, outside any search.
    // The words are new to this run: a search anyone ran in the last 5
    // minutes is remembered for everyone and counts for no one (R-14,
    // search-memory.ts), so fixed words would count only in the first
    // browser to run this test, not in the next one (all-browser runs).
    const run = randomBytes(4).toString('hex');
    const items = [];
    for (let i = 0; i < 12; i++)
      items.push(await request.get(`${PUBLIC}/item/gibeon-iron-meteorite?q=etched${run}x${i}`));
    expect(items.every((r) => r.status() === 200)).toBe(true);
    const limited = items.at(-1);
    expect(limited?.headers()['cache-control']).toBe('no-store');
    const page = (await limited?.text()) ?? '';
    expect(page).not.toContain(`q=etched${run}x11`); // shown outside the search

    // Over the limit, a new search's feed and slideshow say "try again later".
    const feed = await request.get(`${PUBLIC}/feed?q=slice${run}&offset=0&limit=2`);
    expect(feed.status()).toBe(429);
    expect(feed.headers()['cache-control']).toBe('no-store');
    expect(feed.headers()['x-cg-rule']).toBeUndefined();
    const show = await request.get(`${PUBLIC}/slideshow?q=slice${run}`);
    expect(show.status()).toBe(429);
    expect(await show.text()).toContain('Too many searches right now. Please try again later.');
    expect(show.headers()['retry-after']).toBeUndefined();
    // What this visitor already searched still works.
    expect((await request.get(`${PUBLIC}/feed?q=iron&offset=0&limit=2`)).status()).toBe(200);
    expectNoCookies(feed);
  });
});

test.describe('item page and feed (PUB-04, PUB-05)', () => {
  test('carousel arrows and keys move between photos', async ({ page }) => {
    await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
    const article = page.locator('article[data-item]').first();
    await expect(article.locator('[data-count]')).toHaveText('1 / 2');
    await article.getByRole('button', { name: 'Next photo' }).click();
    await expect(article.locator('[data-count]')).toHaveText('2 / 2');
    await article.getByRole('button', { name: 'Previous photo' }).click();
    await expect(article.locator('[data-count]')).toHaveText('1 / 2');
  });

  test('keyboard: the carousel never drops focus when an arrow goes away (M7 a11y pass)', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
    const article = page.locator('article[data-item]').first();
    // By selector: a hidden arrow leaves the accessibility tree.
    const next = article.locator('[data-next]');
    const prev = article.locator('[data-prev]');
    await next.focus();
    await page.keyboard.press('Enter');
    await expect(article.locator('[data-count]')).toHaveText('2 / 2');
    // "Next" is gone at the last photo; the focus is on "Previous", not lost.
    await expect(next).toBeDisabled();
    await expect(prev).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(article.locator('[data-count]')).toHaveText('1 / 2');
    await expect(next).toBeFocused();
  });

  test('from a list: next item loads, the URL follows, Back returns to the list', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/category/meteorites`);
    await page.getByRole('link', { name: 'Seymchan pallasite slice' }).click();
    await expect(page).toHaveURL(/\/item\/seymchan-pallasite-slice\?in=meteorites$/);
    await expect(page.locator('[data-feed] > article')).toHaveCount(3); // prefetched 2 ahead
    await page.getByRole('link', { name: /Next item/ }).click();
    await expect(page).toHaveURL(/\/item\/gibeon-iron-meteorite\?in=meteorites$/);
    await expect(page).toHaveTitle(/^Gibeon iron meteorite/);
    await expect(page.locator('[data-feed-pos]')).toHaveText('2 / 3');
    await page.keyboard.press('ArrowDown');
    await expect(page).toHaveURL(/\/item\/campo-del-cielo-fragment\?in=meteorites$/);
    await expect(page.locator('[data-feed-next]')).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL(/\/category\/meteorites$/);
  });

  test('works without JavaScript: plain previous/next links', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(`${PUBLIC}/item/gibeon-iron-meteorite?in=meteorites`);
    await expect(page.getByRole('link', { name: /Previous item/ })).toHaveAttribute(
      'href',
      '/item/seymchan-pallasite-slice?in=meteorites',
    );
    await expect(page.getByRole('link', { name: /Next item/ })).toHaveAttribute(
      'href',
      '/item/campo-del-cielo-fragment?in=meteorites',
    );
    await context.close();
  });

  test('link previews: Open Graph tags with a working absolute image', async ({
    page,
    request,
  }) => {
    await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
    const og = (p: string) => page.locator(`meta[property="og:${p}"]`).getAttribute('content');
    expect(await og('title')).toBe('Seymchan pallasite slice');
    expect(await og('url')).toBe(`${PUBLIC}/item/seymchan-pallasite-slice`);
    const image = (await og('image')) ?? '';
    // On the media host (M7 step 4); link previews fetch it from there.
    expect(image.startsWith(`${MEDIA}/media/`)).toBe(true);
    const res = await request.get(image);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toBe('image/jpeg');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `${PUBLIC}/item/seymchan-pallasite-slice`,
    );
  });
});

test.describe('rights (RGT-03, RGT-04, RGT-07)', () => {
  test('the credit line names the licence, linked when it has a licence page', async ({ page }) => {
    await page.goto(`${PUBLIC}/item/campo-del-cielo-fragment`);
    // The page's own item is the first article; the feed may add neighbours.
    const credit = page.locator('article').first().locator('.item-license');
    await expect(credit).toContainText('Photos © 2026 Oddacious · CC BY-NC 4.0');
    await expect(credit.locator('a[rel="license"]')).toHaveAttribute(
      'href',
      'https://creativecommons.org/licenses/by-nc/4.0/',
    );
    // The site default (D-99) has no licence page: named, not linked.
    await page.goto(`${PUBLIC}/item/first-edition-dune`);
    const arr = page.locator('article').first().locator('.item-license');
    await expect(arr).toContainText('Photo © 2026 Oddacious · All rights reserved');
    await expect(arr.locator('a[rel="license"]')).toHaveCount(0);
    await expect(page.locator('.site-footer')).toContainText(
      `© ${new Date().getFullYear()} Oddacious. All rights reserved unless otherwise noted.`,
    );
  });

  test('structured data: each photo’s own licence, and where to ask for one', async ({ page }) => {
    await page.goto(`${PUBLIC}/item/campo-del-cielo-fragment`);
    const blocks = await page
      .locator('script[type="application/ld+json"]')
      .evaluateAll((els) => els.map((e) => e.textContent ?? ''));
    const graph = blocks.flatMap(
      (b) => (JSON.parse(b) as { '@graph': Array<Record<string, unknown>> })['@graph'],
    );
    const photo = graph.find((g) => g['@type'] === 'ImageObject');
    expect(photo?.['license']).toBe('https://creativecommons.org/licenses/by-nc/4.0/');
    // The contact form is open in the e2e seed: the photo's own request form (D-102).
    expect(photo?.['acquireLicensePage']).toBe(
      `${PUBLIC}/contact?item=campo-del-cielo-fragment&photo=1`,
    );
  });

  test('photos are never protected against saving: no right-click or drag blocking', async ({
    page,
  }) => {
    for (const url of [
      '/item/seymchan-pallasite-slice',
      '/item/seymchan-pallasite-slice/photo/1',
    ]) {
      await page.goto(`${PUBLIC}${url}`);
      const img = page.locator('main img').first();
      await expect(img).toBeVisible();
      const blocked = await img.evaluate((el) => {
        const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        const drag = new DragEvent('dragstart', { bubbles: true, cancelable: true });
        el.dispatchEvent(menu);
        el.dispatchEvent(drag);
        const style = getComputedStyle(el);
        return {
          menu: menu.defaultPrevented,
          drag: drag.defaultPrevented,
          draggable: el.getAttribute('draggable'),
          pointer: style.pointerEvents,
          callout: style.getPropertyValue('-webkit-touch-callout'),
        };
      });
      expect(blocked.menu, url).toBe(false);
      expect(blocked.drag, url).toBe(false);
      expect(blocked.draggable, url).not.toBe('false');
      expect(blocked.pointer, url).not.toBe('none');
      expect(blocked.callout, url).not.toBe('none');
    }
  });
});

test.describe('list views (PUB-02, D-81)', () => {
  test('masonry cards never overlap, and read left to right', async ({ page }) => {
    await page.goto(`${PUBLIC}/?view=masonry`);
    const cards = page.locator('[data-masonry] > li');
    await expect(cards.first()).toBeVisible();
    const boxes = await cards.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect),
    );
    expect(boxes.length).toBeGreaterThan(2);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        if (!a || !b) continue;
        const overlap =
          a.left < b.right - 1 &&
          b.left < a.right - 1 &&
          a.top < b.bottom - 1 &&
          b.top < a.bottom - 1;
        expect(overlap, `cards ${i} and ${j} overlap`).toBe(false);
      }
    }
    // Newest first across the top row: the second card sits right of the first.
    const [first, second] = boxes;
    const width = page.viewportSize()?.width ?? 0;
    if (first && second && first.width * 2 < width) {
      expect(second.left).toBeGreaterThan(first.left);
    }
  });

  test('the list view shows the date and categories', async ({ page }) => {
    await page.goto(`${PUBLIC}/category/meteorites?view=list`);
    const first = page.locator('.card-list li').first();
    await expect(first.locator('.card-title')).toHaveText('Seymchan pallasite slice');
    await expect(first.locator('time')).toBeVisible();
    await expect(first.locator('.card-list-cats')).toHaveText('Pallasites');
  });
});

test.describe('filters and sorts (PUB-03, D-82)', () => {
  test('tags narrow the list, the sort applies, and item links keep both', async ({ page }) => {
    await page.goto(`${PUBLIC}/?view=list&tag=iron&sort=title`);
    await expect(page.locator('.card-list .card-title')).toHaveText([
      'Gibeon iron meteorite',
      'Seymchan pallasite slice',
    ]);
    await expect(page.locator('.card-list a').first()).toHaveAttribute(
      'href',
      '/item/gibeon-iron-meteorite?tag=iron&sort=title',
    );
    // The filter panel offers only public fields (the admin-only one never).
    const panel = await page.locator('.filter-panel').innerHTML();
    expect(panel).toContain('Weight (g)');
    expect(panel).not.toContain('SENTINEL');
  });

  test('a number field range and a posted month', async ({ request }) => {
    const html = await (await request.get(`${PUBLIC}/?view=list&f.weight-g.min=100`)).text();
    expect(html).toContain('/item/gibeon-iron-meteorite');
    expect(html).not.toContain('/item/seymchan-pallasite-slice');
    const jan = await (await request.get(`${PUBLIC}/?view=list&from=2026-01&to=2026-01`)).text();
    expect(jan).toContain('/item/gibeon-iron-meteorite');
  });

  test('an old tag address redirects to the renamed tag (D-84)', async ({ request }) => {
    const res = await request.get(`${PUBLIC}/?tag=space-rock&view=list`, { maxRedirects: 0 });
    expect(res.status()).toBe(301);
    const to = new URL(res.headers()['location'] ?? '', PUBLIC);
    expect(to.pathname).toBe('/');
    expect(to.searchParams.getAll('tag')).toEqual(['space-rocks']);
    expect(to.searchParams.get('view')).toBe('list');
  });
});

test.describe('surprise me and shuffle (PUB-09/10, D-83)', () => {
  // Surprise me is limited per visitor (D-105); each test is its own visitor
  // (test.ts), and walks pace themselves under the limits instead of
  // hammering, since tries made while blocked count.
  test.describe.configure({ timeout: 90_000 });

  /**
   * A shuffle request, paced so this visitor is never limited. Each try is
   * remembered at the moment its answer came back: the server counted it at
   * some point before that, so spacing from there is always enough, however
   * slow the request was.
   */
  const paced: number[] = [];
  const shuffleGet = async (request: APIRequestContext, url: string) => {
    const at = nextAllowedAt(paced, Date.now(), VISITOR_LIMITS.shuffle);
    await new Promise((r) => setTimeout(r, Math.max(0, at - Date.now())));
    const res = await request.get(url, { maxRedirects: 0 });
    paced.push(Date.now());
    return res;
  };

  test('too many surprises at once get a plain "try again later" and a block (D-103, D-105)', async ({
    request,
  }) => {
    const answers = [];
    for (let i = 0; i < 13; i++)
      answers.push(await request.get(`${PUBLIC}/shuffle/testtest?n=1`, { maxRedirects: 0 }));
    const statuses = answers.map((r) => r.status());
    // At most 10 in 10 seconds go through; the rest are refused (D-110).
    expect(statuses.filter((s) => s === 302).length).toBeLessThanOrEqual(10);
    const refused = answers.find((r) => r.status() === 429);
    expect(refused).toBeDefined();
    if (!refused) return;
    // The site's own page (not bare text), and nothing says how long, how
    // many, or which limit.
    expect(refused.headers()['content-type']).toContain('text/html');
    const page = await refused.text();
    expect(page).toContain('Too many surprises right now. Please try again later.');
    expect(page).toContain('<a href="/">browse the collection</a>');
    expect(page).not.toMatch(/\d+\s*(seconds?|minutes?|hours?)\b/i);
    expect(refused.headers()['retry-after']).toBeUndefined();
    expect(refused.headers()['cache-control']).toBe('no-store');
    expectNoCookies(refused);
    // Starting a shuffle only makes a code and isn't counted, so each
    // surprise counts once (D-110); its next step is what's refused.
    const start = await request.get(`${PUBLIC}/shuffle`, { maxRedirects: 0 });
    expect(start.status()).toBe(302);
    // That a block outlasts the window is proved in visitor-limit.test.ts:
    // waiting here past the 10-second window would also pass the ~10 s after
    // which Cloudflare drops an idle limiter's memory (by design only ever
    // more generous, D-105).
  });

  test('works without JavaScript, no repeats in a round, nothing stored or cached', async ({
    request,
  }) => {
    const start = await shuffleGet(request, `${PUBLIC}/shuffle`);
    expect(start.status()).toBe(302);
    expect(start.headers()['cache-control']).toBe('no-store');
    expectNoCookies(start);
    const first = new URL(start.headers()['location'] ?? '', PUBLIC);
    const code = first.pathname.split('/').pop() ?? '';
    expect(code).toMatch(/^[a-z0-9]{8}$/);

    const picks: string[] = [];
    for (let n = 1; n <= PUBLIC_SLUGS.length; n++) {
      const res = await shuffleGet(request, `${PUBLIC}/shuffle/${code}?n=${n}`);
      expect(res.status()).toBe(302);
      const to = new URL(res.headers()['location'] ?? '', PUBLIC);
      expect(to.searchParams.get('shuffle')).toBe(code);
      picks.push(to.pathname.replace('/item/', ''));
    }
    expect([...picks].sort()).toEqual([...PUBLIC_SLUGS].sort());
    // The same code gives the same order (a reload, a shared link).
    const again = await shuffleGet(request, `${PUBLIC}/shuffle/${code}?n=2`);
    expect(new URL(again.headers()['location'] ?? '', PUBLIC).pathname).toBe(`/item/${picks[1]}`);
  });

  test('with JavaScript, Surprise me opens an item, and when limited the visitor stays put with a notice beside the button', async ({
    page,
    request,
  }) => {
    await page.goto(`${PUBLIC}/`);
    await page.locator('a[data-surprise]').first().click();
    await page.waitForURL(/\/item\/[^?]+\?.*shuffle=/);

    // Use up this visitor's surprises, then try again from the item page.
    await page.goto(`${PUBLIC}/`);
    for (let i = 0; i < 12; i++) {
      await request.get(`${PUBLIC}/shuffle/testtest?n=1`, { maxRedirects: 0 });
    }
    const before = page.url();
    await page.locator('a[data-surprise]').first().click();
    // Right beside the button pressed, where the visitor is looking.
    const notice = page.locator('a[data-surprise] + .surprise-notice');
    await expect(notice).toHaveText('Too many surprises right now. Please try again later.');
    await expect(notice).toHaveAttribute('role', 'status');
    expect(page.url()).toBe(before);
    await expect(page.locator('.spin')).toHaveCount(0);
  });

  test("Something completely different: away from the item's top-level categories, walking on (discovery step 2)", async ({
    request,
  }) => {
    // Each item names its own top-level categories (Pallasites → Meteorites).
    const item = await request.get(`${PUBLIC}/item/seymchan-pallasite-slice`);
    const html = await item.text();
    expect(html).toContain('href="/shuffle?away=meteorites"');
    expect(html).toContain('Something completely different');
    // So does every item in a feed.
    const feed = await (await request.get(`${PUBLIC}/feed?offset=0&limit=5`)).text();
    expect(feed.match(/Something completely different/g)?.length).toBe(5);
    expect(feed).toContain('href="/shuffle?away=books"');

    // Without JavaScript: a new shuffle of the "different" items only.
    const start = await shuffleGet(request, `${PUBLIC}/shuffle?away=meteorites`);
    expect(start.status()).toBe(302);
    expect(start.headers()['cache-control']).toBe('no-store');
    const first = new URL(start.headers()['location'] ?? '', PUBLIC);
    expect(first.searchParams.getAll('away')).toEqual(['meteorites']);
    const books = PUBLIC_SLUGS.filter((s) =>
      ['first-edition-dune', 'signed-poetry-chapbook'].includes(s),
    );
    const picks: string[] = [];
    let landed: URL | null = null;
    for (let n = 1; n <= books.length; n++) {
      const res = await shuffleGet(request, `${PUBLIC}${first.pathname}?away=meteorites&n=${n}`);
      expect(res.status()).toBe(302);
      landed = new URL(res.headers()['location'] ?? '', PUBLIC);
      // Lands in shuffle mode, keeping the scope.
      expect(landed.searchParams.getAll('away')).toEqual(['meteorites']);
      expect(landed.searchParams.get('shuffle')).toBeTruthy();
      picks.push(landed.pathname.replace('/item/', ''));
    }
    expect([...picks].sort()).toEqual([...books].sort());
    // "Another surprise" keeps walking the same "different" list.
    const page = await (await request.get(`${PUBLIC}${landed?.pathname}${landed?.search}`)).text();
    expect(page).toMatch(/href="\/shuffle\/[a-z0-9]{8}\?away=meteorites&(amp;)?n=\d+"/);

    // A collection with nothing outside the item's categories falls back to everything.
    const all = await shuffleGet(
      request,
      `${PUBLIC}${first.pathname}?away=meteorites&away=books&n=1`,
    );
    expect(all.status()).toBe(302);
    expect(PUBLIC_SLUGS).toContain(
      new URL(all.headers()['location'] ?? '', PUBLIC).pathname.replace('/item/', ''),
    );
  });

  test("with JavaScript, the button lands outside the item's collection", async ({ page }) => {
    await page.goto(`${PUBLIC}/item/gibeon-iron-meteorite`);
    await page
      .locator('article[data-item]')
      .first()
      .getByRole('link', { name: 'Something completely different' })
      .click();
    await page.waitForURL(
      /\/item\/(first-edition-dune|signed-poetry-chapbook)\?away=meteorites&shuffle=/,
    );
    await expect(page.locator('.back-link a[data-surprise]')).toHaveText(/Another surprise/);
  });

  test('a shuffled item offers another surprise of the same shuffle', async ({ page }) => {
    await page.goto(`${PUBLIC}/item/gibeon-iron-meteorite?shuffle=testtest&n=3`);
    await expect(page.locator('.back-link a[data-surprise]')).toHaveAttribute(
      'href',
      '/shuffle/testtest?n=4',
    );
  });
});

test.describe('skip to content (WCAG 2.4.1)', () => {
  for (const url of [
    '/',
    '/item/gibeon-iron-meteorite',
    '/category/meteorites',
    '/search?q=iron',
  ]) {
    test(`${url}: the first stop, visible when focused, jumps to the main content`, async ({
      page,
      browserName,
    }) => {
      await page.goto(`${PUBLIC}${url}`);
      const skip = page.getByRole('link', { name: 'Skip to content' });
      // First focusable element on the page, pointing at <main>.
      expect(
        await page.evaluate(
          () =>
            document.querySelector('a[href], button, input, select, textarea, [tabindex]')
              ?.textContent,
        ),
      ).toBe('Skip to content');
      await expect(skip).toHaveAttribute('href', '#main');
      await expect(page.locator('main#main')).toHaveCount(1);
      // Off screen until focused.
      expect((await skip.boundingBox())?.y ?? 0).toBeLessThan(0);
      // Safari's Tab skips links unless the visitor turns that on: focus directly there.
      if (browserName === 'webkit') await skip.focus();
      else await page.keyboard.press('Tab');
      await expect(skip).toBeFocused();
      await expect(skip).toBeInViewport();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/#main$/);
      if (browserName !== 'webkit') {
        // The next Tab starts inside the main content, past the header.
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => document.activeElement?.closest('main') !== null)).toBe(
          true,
        );
      }
    });
  }
});

test.describe('browsing lists (owner feedback 2026-11-24)', () => {
  test('category pages show the feed by default, with a Grid switch', async ({ page }) => {
    await page.goto(`${PUBLIC}/category/meteorites`);
    await expect(page.locator('[data-feed] > article')).toHaveCount(3);
    await openListToolsOnPhones(page);
    await expect(page.getByRole('link', { name: 'Feed' })).toHaveAttribute('aria-current', 'page');
    await page.getByRole('link', { name: 'Grid' }).click();
    await expect(page).toHaveURL(/\/category\/meteorites\?view=grid$/);
    // The items' grid.
    await expect(page.locator('section[aria-labelledby="items-h"] .card-grid .card')).toHaveCount(
      3,
    );
    await expect(page.locator('[data-feed]')).toHaveCount(0);
    // Subcategories are a list of links beside the items (D-203), and keep the chosen view.
    const subnav = page.getByRole('navigation', { name: 'Subcategories' });
    const sub = subnav.getByRole('link', { name: /Pallasites/ });
    await expect(sub).toHaveAttribute('href', '/category/pallasites?view=grid');
    await expect(sub).toContainText('1');
    const all = subnav.getByRole('link', { name: /All Meteorites/ });
    await expect(all).toHaveAttribute('href', '/category/meteorites?view=grid');
    await expect(all).toHaveAttribute('aria-current', 'page');
  });

  test('a list feed keeps its own address; the pill follows the item on screen', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/`);
    await expect(page.locator('[data-feed] > article')).toHaveCount(5);
    await expect(page.locator('[data-feed-pos]')).toHaveText('1 / 5');
    await expect(page.locator('[data-feed-prev]')).toBeHidden();
    await page.getByRole('link', { name: 'Next item' }).click();
    await expect(page.locator('[data-feed-pos]')).toHaveText('2 / 5');
    await expect(page).toHaveURL(`${PUBLIC}/`);
    // Each title links to its item page, in this list's context.
    await expect(
      page.getByRole('link', { name: 'Gibeon iron meteorite', exact: true }),
    ).toHaveAttribute('href', '/item/gibeon-iron-meteorite');
  });

  test('home is the feed; its switch leads to Collections (D-NEW-C-1)', async ({ page }) => {
    await page.goto(`${PUBLIC}/`);
    await expect(page.locator('main [data-feed] article').first()).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Browse' })
      .getByRole('link', { name: 'Collections' })
      .click();
    await expect(page).toHaveURL(/\/collections$/);
    const tree = page.locator('main .tree').first();
    await expect(tree).toContainText('Meteorites');
    await expect(tree.locator('.tree.sub')).toContainText('Pallasites');
    await expect(tree).toContainText('Books');
    await expect(page.locator('main')).not.toContainText('SENTINEL');
  });
});

test.describe('reflow at 400 % zoom (WCAG 1.4.10; M7 step 8)', () => {
  // 1280 CSS px at 400 % zoom leaves 320 px: nothing may need sideways scrolling.
  test.use({ viewport: { width: 320, height: 640 } });
  for (const path of [
    '/',
    '/collections',
    '/?view=grid',
    '/?view=list',
    '/?view=masonry',
    '/category/meteorites',
    '/item/seymchan-pallasite-slice',
    '/search?q=iron',
    '/slideshow',
    '/contact',
    '/about',
    '/privacy',
    '/using-photos',
    '/no-such-page',
  ]) {
    test(`${path} fits 320 px without sideways scrolling`, async ({ page }) => {
      await page.goto(`${PUBLIC}${path}`);
      const overflow = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        const wide = [...document.querySelectorAll<HTMLElement>('body *')]
          .filter((el) => el.getBoundingClientRect().right > width + 1)
          // Carousels and a category's row of subcategory chips (D-203)
          // scroll sideways by design, inside their own box.
          .filter((el) => !el.closest('.slides, .subnav ul'))
          .map((el) => `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 60));
        return { scroll: document.documentElement.scrollWidth - width, wide: wide.slice(0, 5) };
      });
      expect(overflow).toEqual({ scroll: 0, wide: [] });
    });
  }
});
