/**
 * What search engines and link previews get (Train 18, D-218 to D-220): the
 * site's name and a line about it on the home page, preview pictures, the
 * same photo address everywhere, large previews allowed, the sitemap, the
 * IndexNow key file, and photos shown on Google's and Bing's result pages
 * (MED-11) while every other website still can't show them.
 * Needs the seeded data (public-site.spec.ts).
 */
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import { INDEXNOW_KEY } from '../../packages/core/src/indexnow-key.ts';
import { expect, test } from './test.ts';
import { ADMIN, MEDIA, PUBLIC, expectNoCookies, expectSecurityHeaders } from './helpers.ts';
import { HIDDEN_SLUGS, PUBLIC_SLUGS, SEED_MANIFEST, type SeedManifest } from './seed-data.ts';

const manifest = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '../..', SEED_MANIFEST), 'utf8'),
) as SeedManifest;
const KEY = manifest.mediaKeys['seymchan-pallasite-slice']?.variants[0] ?? '';
const FIREFOX = { 'user-agent': 'Mozilla/5.0 Firefox/150.0' };

const meta = (page: Page, name: string) =>
  page.locator(`meta[name="${name}"], meta[property="${name}"]`);
const structured = async (page: Page) =>
  (
    await page
      .locator('script[type="application/ld+json"]')
      .evaluateAll((els) => els.map((e) => e.textContent ?? ''))
  ).map((t) => JSON.parse(t) as Record<string, unknown>);

test.describe('the home page says what the site is', () => {
  test('one visible line, the same as its description, and the site’s name for search', async ({
    page,
  }) => {
    await page.goto(`${PUBLIC}/`);
    const line = page.locator('.site-intro');
    await expect(line).toBeVisible();
    await expect(meta(page, 'description')).toHaveAttribute('content', await line.innerText());
    const [site] = await structured(page);
    expect(site).toMatchObject({ '@type': 'WebSite', url: `${PUBLIC}/` });
    expect(site?.['name']).toBe(await page.locator('.site-name').innerText());
    expect(site?.['alternateName']).toBe('Oddacious');
  });

  test('filtered and sorted lists stay as they were', async ({ page }) => {
    for (const p of ['/?sort=oldest', '/?view=grid', '/?tag=iron']) {
      await page.goto(`${PUBLIC}${p}`);
      await expect(page.locator('.site-intro'), p).toHaveCount(0);
      expect(await structured(page), p).toEqual([]);
      await expect(meta(page, 'robots'), p).toHaveAttribute('content', 'noindex, follow');
    }
  });
});

test('home, About, Collections and categories have a preview picture, of a public item', async ({
  page,
  request,
}) => {
  const publicKeys = new Set(PUBLIC_SLUGS.flatMap((s) => manifest.mediaKeys[s]?.variants ?? []));
  for (const p of ['/', '/about', '/collections', '/category/meteorites', '/category/books']) {
    await page.goto(`${PUBLIC}${p}`);
    const url = (await meta(page, 'og:image').getAttribute('content')) ?? '';
    expect(url, p).toMatch(new RegExp(`^${MEDIA}/media/`));
    expect(publicKeys.has(url.split('/').pop() ?? ''), p).toBe(true);
    const res = await request.get(url);
    expect(res.status(), p).toBe(200);
    expect(res.headers()['content-type'], p).toBe('image/jpeg');
    await expect(meta(page, 'og:image:alt'), p).toHaveAttribute('content', /\S/);
    await expect(meta(page, 'twitter:card'), p).toHaveAttribute('content', 'summary_large_image');
  }
});

test('a category without a description names its first items', async ({ page }) => {
  await page.goto(`${PUBLIC}/category/books`);
  await expect(meta(page, 'description')).toHaveAttribute(
    'content',
    /^Books: .*First edition Dune.*\.$/,
  );
});

test('an item whose caption doesn’t name it: the title comes first, in search only', async ({
  page,
}) => {
  await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
  const search = (await meta(page, 'description').getAttribute('content')) ?? '';
  const preview = (await meta(page, 'og:description').getAttribute('content')) ?? '';
  expect(search.startsWith('Seymchan pallasite slice. Etched slice')).toBe(true);
  expect(preview.startsWith('Etched slice')).toBe(true);
});

test('indexable pages allow large previews; the others stay out of search', async ({ page }) => {
  for (const p of ['/', '/about', '/collections', '/category/books', '/item/first-edition-dune']) {
    await page.goto(`${PUBLIC}${p}`);
    await expect(meta(page, 'robots'), p).toHaveCount(1);
    await expect(meta(page, 'robots'), p).toHaveAttribute('content', 'max-image-preview:large');
  }
  for (const p of ['/search?q=iron', '/item/first-edition-dune/photo/1', '/no-such-page']) {
    await page.goto(`${PUBLIC}${p}`);
    await expect(meta(page, 'robots'), p).toHaveAttribute('content', 'noindex, follow');
  }
});

test('every item’s photos have one address: the page, its structured data and the sitemap', async ({
  page,
  request,
}) => {
  const sitemap = await (await request.get(`${PUBLIC}/sitemap.xml`)).text();
  let photos = 0;
  for (const slug of PUBLIC_SLUGS) {
    await page.goto(`${PUBLIC}/item/${slug}`);
    const graph = (await structured(page))[0]?.['@graph'] as Array<Record<string, unknown>>;
    const named = graph.filter((g) => g['@type'] === 'ImageObject').map((g) => g['contentUrl']);
    const shown = await page
      .locator('article')
      .first()
      .locator('img[srcset]')
      .evaluateAll((els) =>
        els.map((e) => ({
          src: (e as HTMLImageElement).src,
          widths: (e as HTMLImageElement).srcset
            .split(',')
            .map((s) => s.trim().split(/\s+/))
            .map(([url, w]) => ({ url, w: Number.parseInt(w ?? '', 10) })),
        })),
      );
    for (const url of named) {
      expect(
        shown.map((s) => s.src),
        slug,
      ).toContain(url);
      expect(sitemap, slug).toContain(`<image:loc>${String(url)}</image:loc>`);
      photos++;
    }
    for (const s of shown) {
      const widest = s.widths.reduce((a, b) => (b.w > a.w ? b : a));
      expect(s.src, slug).toBe(widest.url);
    }
  }
  expect(photos).toBeGreaterThan(3);
});

test('visitors still download the size that fits, not the largest in src', async ({
  browser,
  browserName,
}) => {
  // The seeded photos are small and have one size, so this gives the page's
  // own markup a second, narrower file, as real photos have.
  const small = manifest.mediaKeys['campo-del-cielo-fragment']?.variants[0] ?? '';
  const context = await browser.newContext({
    viewport: { width: 360, height: 740 },
    deviceScaleFactor: 1,
    // Chromium asks before a page it got from the test loads from localhost.
    ...(browserName === 'chromium' ? { permissions: ['local-network-access'] } : {}),
  });
  const page = await context.newPage();
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith(`${MEDIA}/media/`)) asked.push(r.url());
  });
  await page.route(`${PUBLIC}/item/seymchan-pallasite-slice`, async (route) => {
    const res = await route.fetch();
    const html = await res.text();
    const wider = html.replaceAll(
      /srcset="([^" ]+) \d+w"/g,
      `srcset="${MEDIA}/media/${small} 400w, $1 2048w"`,
    );
    expect(wider).not.toBe(html);
    await route.fulfill({ response: res, body: wider });
  });
  await page.goto(`${PUBLIC}/item/seymchan-pallasite-slice`);
  const img = page.locator('article img[srcset]').first();
  await expect
    .poll(() => img.evaluate((i: HTMLImageElement) => (i.complete ? i.naturalWidth : 0)))
    .toBeGreaterThan(0);
  const { current, src } = await img.evaluate((i: HTMLImageElement) => ({
    current: i.currentSrc,
    src: i.src,
  }));
  expect(current).toBe(`${MEDIA}/media/${small}`);
  expect(src).not.toBe(current);
  expect(asked).toContain(current);
  expect(asked).not.toContain(src);
  await context.close();
});

test('the sitemap dates nothing it doesn’t know, and lists nothing hidden', async ({ request }) => {
  const res = await request.get(`${PUBLIC}/sitemap.xml`);
  expect(res.status()).toBe(200);
  const xml = await res.text();
  for (const s of PUBLIC_SLUGS) expect(xml).toContain(`<loc>${PUBLIC}/item/${s}</loc>`);
  for (const s of HIDDEN_SLUGS) expect(xml).not.toContain(s);
  // Never the time the sitemap was made: a date is there only if it is known.
  for (const [, date] of xml.matchAll(/<lastmod>([^<]+)<\/lastmod>/g))
    expect(Date.now() - Date.parse(date ?? '')).toBeGreaterThan(0);
});

test('the IndexNow key file holds exactly the key', async ({ request }) => {
  const res = await request.get(`${PUBLIC}/${INDEXNOW_KEY}.txt`);
  expect(res.status()).toBe(200);
  expect(await res.text()).toBe(INDEXNOW_KEY);
  expect(res.headers()['content-type']).toContain('text/plain');
  expectNoCookies(res);
});

test('Settings: nothing is sent from anywhere but the live site', async ({ request }) => {
  // Without a sign-in the admin answers nothing at all (its own tests cover the rest).
  const res = await request.post(`${ADMIN}/api/search-engines`);
  expect(res.status()).toBe(403);
});

test.describe('photos on search result pages (MED-11)', () => {
  const ask = (request: APIRequestContext, referer?: string, key = KEY) =>
    request.get(`${MEDIA}/media/${key}`, {
      headers: { ...FIREFOX, ...(referer ? { referer } : {}) },
    });

  test('Google and Bing: the photo, showable there; nothing else changes', async ({ request }) => {
    for (const referer of [
      'https://www.google.com/',
      'https://www.google.co.uk/',
      'https://www.google.nl/imgres?q=x',
      'https://www.bing.com/',
    ]) {
      const res = await ask(request, referer);
      expect(res.status(), referer).toBe(200);
      expectSecurityHeaders(res, 'public', { corsOrigin: PUBLIC, searchPhoto: true });
      const h = res.headers();
      expect(h['cross-origin-resource-policy'], referer).toBe('cross-origin');
      expect(h['access-control-allow-origin']).toBe(PUBLIC);
      expect(h['cache-control']).toBe('private, max-age=86400, immutable');
      expect(h['vary']).toBe('Referer');
      expect(h['x-cg-search-photo']).toBeUndefined();
      expectNoCookies(res);
      // Straight after it, the same photo for anyone else is as before.
      const plain = await ask(request);
      expect(plain.status()).toBe(200);
      expect(plain.headers()['cross-origin-resource-policy']).toBe('same-site');
      // (The local preview server adds "Origin" itself.)
      expect(plain.headers()['vary'] ?? '').not.toContain('Referer');
    }
  });

  test('a browser that already has the photo is told so, with the same headers', async ({
    request,
  }) => {
    const etag = (await ask(request)).headers()['etag'] ?? '';
    const res = await request.get(`${MEDIA}/media/${KEY}`, {
      headers: { ...FIREFOX, referer: 'https://www.google.com/', 'if-none-match': etag },
    });
    expect(res.status()).toBe(304);
    expect(res.headers()['cross-origin-resource-policy']).toBe('cross-origin');
  });

  test('look-alikes, http, other Google hosts and broken Referers: 403', async ({ request }) => {
    for (const referer of [
      'https://elsewhere.example/',
      'https://google.com.evil.test/',
      'https://www.google.com.evil.test/',
      'https://notgoogle.com/',
      'https://sites.google.com/view/x',
      'https://duckduckgo.com/',
      'http://www.google.com/',
      'not a url',
    ]) {
      const res = await ask(request, referer);
      expect(res.status(), referer).toBe(403);
      expect(res.headers()['cross-origin-resource-policy'], referer).toBe('same-site');
    }
  });

  // Each asks for its files at the same time: one by one, some 20 requests
  // took longer than a test may while the whole suite was running.
  test('hidden photos are the same 404 for Google too', async ({ request }) => {
    const keys = HIDDEN_SLUGS.flatMap((s) => manifest.mediaKeys[s]?.variants ?? []);
    expect(keys.length).toBeGreaterThan(4);
    const bodies = await Promise.all(
      [...keys, '0'.repeat(26)].map(async (key) => {
        const res = await ask(request, 'https://www.google.com/', key);
        expect(res.status(), key).toBe(404);
        expect(res.headers()['cross-origin-resource-policy']).toBe('same-site');
        return res.text();
      }),
    );
    // The last is a file that never existed: one answer for all of them.
    expect(new Set(bodies).size).toBe(1);
  });

  test('photos only: a public video stays refused', async ({ request }) => {
    const keys = manifest.mediaKeys['gibeon-iron-meteorite']?.variants ?? [];
    const types = await Promise.all(
      keys.map(async (key) => {
        const [plain, google] = await Promise.all([
          ask(request, undefined, key),
          ask(request, 'https://www.google.com/', key),
        ]);
        const type = plain.headers()['content-type'] ?? '';
        expect(google.status(), type).toBe(type.startsWith('image/') ? 200 : 403);
        return type;
      }),
    );
    expect(types).toContain('video/mp4');
  });

  // The other website is a real server on another address (see embed.spec.ts).
  let other = '';
  let server: Server;
  test.beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(photoPage());
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const addr = server.address();
    other = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/`;
  });
  test.afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()));
  });

  /** A page of someone else's, showing our photo with and without a Referer. */
  const photoPage = (
    policy = '',
  ) => `<!doctype html><html lang="en"><title>Elsewhere</title>${policy}
    <img id="with" alt="" src="${MEDIA}/media/${KEY}">
    <img id="without" alt="" referrerpolicy="no-referrer" src="${MEDIA}/media/${KEY}?other">`;
  /** Each picture's width once it has loaded or failed: 0 is not shown. */
  const widths = async (page: Page) => {
    const width = (id: string) =>
      page.locator(id).evaluate(
        (i: HTMLImageElement) =>
          new Promise<number>((done) => {
            const say = () => done(i.naturalWidth);
            if (i.complete) say();
            else {
              i.addEventListener('load', say);
              i.addEventListener('error', say);
            }
          }),
      );
    return [await width('#with'), await width('#without')];
  };

  test('in a real browser, a page on another host can’t show it, with or without a Referer', async ({
    page,
  }) => {
    const referers: Array<Promise<string>> = [];
    page.on('request', (r) => {
      if (r.url().startsWith(MEDIA)) {
        referers.push(r.allHeaders().then((h) => h['referer'] ?? ''));
      }
    });
    await page.goto(other);
    // The first is refused (403), the second answered and thrown away by the
    // browser (`same-site`): each lock holds alone.
    expect(await widths(page)).toEqual([0, 0]);
    expect((await Promise.all(referers)).sort()).toEqual(['', other]);
  });

  test('in a real browser, Google’s and Bing’s result pages can', async ({
    browser,
    browserName,
  }) => {
    // The stand-in result page is https while the local media host is http:
    // WebKit blocks that mix on its own, so only Chromium can show this here.
    test.skip(browserName !== 'chromium', 'https page with a local http photo: Chromium only');
    const context = await browser.newContext({ permissions: ['local-network-access'] });
    for (const origin of ['https://www.google.com', 'https://www.bing.com']) {
      const page = await context.newPage();
      // Nothing goes out: the page at that address is ours, with the
      // referrer policy Google's result page sets; Bing's sends the same.
      const policy = '<meta name="referrer" content="origin">';
      await page.route(`${origin}/**`, (r) =>
        r.fulfill({ contentType: 'text/html', body: photoPage(policy) }),
      );
      await page.goto(`${origin}/search?q=x`);
      const [shown, noReferer] = await widths(page);
      expect(shown, origin).toBeGreaterThan(0);
      // Without the Referer that names it, even that page can't.
      expect(noReferer, origin).toBe(0);
      await page.close();
    }
    await context.close();
  });
});

test.describe('a category’s full list by name (D-221)', () => {
  test('closed until asked for; then every item at its real address', async ({ page }) => {
    await page.goto(`${PUBLIC}/category/meteorites`);
    const list = page.locator('.cat-index');
    const links = list.locator('a');
    const total = Number.parseInt(await page.locator('#items-h').innerText(), 10);
    await expect(list.locator('summary')).toHaveText(`All items by name (${total})`);
    await expect(links.first()).toBeHidden();

    // The keyboard opens it too.
    await list.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(links.first()).toBeVisible();
    const hrefs = await links.evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''));
    expect(hrefs.length).toBe(total);
    expect(hrefs).toContain('/item/seymchan-pallasite-slice');
    for (const h of hrefs) expect(h).toMatch(/^\/item\/[a-z0-9-]+$/);
    for (const s of HIDDEN_SLUGS) expect(hrefs).not.toContain(`/item/${s}`);
    const titles = await links.allInnerTexts();
    expect(titles).toEqual(
      [...titles].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1)),
    );
  });

  test('lists what the page counts, on every view, filter and sort', async ({ page }) => {
    for (const p of ['?view=grid', '?sort=title', '?sub=0', '?tag=iron', '?tag=iron&view=list']) {
      await page.goto(`${PUBLIC}/category/meteorites${p}`);
      const total = Number.parseInt(await page.locator('#items-h').innerText(), 10);
      await expect(page.locator('.cat-index a'), p).toHaveCount(total);
    }
  });

  test('every public item has a crawlable link: from its category, and from home’s pages', async ({
    request,
  }) => {
    const get = async (p: string) => {
      const res = await request.get(`${PUBLIC}${p}`);
      expect(res.status(), p).toBe(200);
      return res.text();
    };
    const itemLinks = (html: string) =>
      [...html.matchAll(/href="(\/item\/[a-z0-9-]+)"/g)].map((m) => m[1] ?? '');
    const paths = [...(await get('/sitemap.xml')).matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      (m) => new URL(m[1] ?? '').pathname,
    );
    const items = paths.filter((p) => p.startsWith('/item/'));
    expect(items.length).toBeGreaterThan(3);
    const categories = await Promise.all(paths.filter((p) => p.startsWith('/category/')).map(get));
    const listed = new Set(categories.flatMap(itemLinks));
    expect(items.filter((p) => !listed.has(p))).toEqual([]);
    // An item filed nowhere would still be on home's numbered pages.
    const fromHome = new Set<string>();
    let next: string | undefined = '/';
    while (next) {
      const html: string = await get(next);
      for (const p of itemLinks(html)) fromHome.add(p);
      next = /<a href="(\/\?page=\d+)" rel="next"/.exec(html)?.[1];
    }
    expect(items.filter((p) => !fromHome.has(p))).toEqual([]);
  });
});

test('an item opened from a category points to the real page; other variants stay out', async ({
  page,
}) => {
  const item = '/item/seymchan-pallasite-slice';
  for (const [query, robots] of [
    ['?in=meteorites', 'max-image-preview:large'],
    ['?in=meteorites&sub=0', 'max-image-preview:large'],
    ['?in=meteorites&sort=oldest', 'noindex, follow'],
    ['?in=meteorites&tag=olivine', 'noindex, follow'],
    ['?q=olivine&in=meteorites', 'noindex, follow'],
  ] as const) {
    await page.goto(`${PUBLIC}${item}${query}`);
    await expect(meta(page, 'robots'), query).toHaveAttribute('content', robots);
    await expect(page.locator('link[rel="canonical"]'), query).toHaveAttribute(
      'href',
      `${PUBLIC}${item}`,
    );
  }
});
