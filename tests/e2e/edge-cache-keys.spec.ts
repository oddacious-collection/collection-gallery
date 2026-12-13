/**
 * Train 8 lane A2 against the built public Worker. Local runs leave the edge
 * cache off (EDGE_CACHE_SECONDS unset), so this checks what holds either
 * way: the clean-address rules (cache-keys.ts), the busy page staying
 * internal (I-2), and which answers may be kept (no `no-store` on pages,
 * fragments, embeds and the sitemap; `no-store` on a search's fragment).
 * The cache itself is tested in core (edge-cache-counter.test.ts).
 */
import { expect, test } from './test.ts';
import { PUBLIC, expectNoCookies } from './helpers.ts';

const ITEM = '/item/gibeon-iron-meteorite';

test('an unknown parameter is redirected to the clean address; tracking ones are dropped', async ({
  request,
}) => {
  for (const [from, to] of [
    [`${ITEM}?junk=1`, ITEM],
    [`${ITEM}?sort=oldest&cb=9&utm_source=x`, `${ITEM}?sort=oldest`],
    ['/about?page=2', '/about'],
    ['/feed?offset=0&limit=2&nocache=1', '/feed?limit=2&offset=0'],
  ] as const) {
    const res = await request.get(`${PUBLIC}${from}`, { maxRedirects: 0 });
    expect(res.status(), from).toBe(301);
    expect(res.headers()['location'], from).toBe(to);
    expectNoCookies(res);
  }
  // Tracking parameters alone: the page itself, rendered without them.
  const shared = await request.get(`${PUBLIC}${ITEM}?utm_source=reddit&fbclid=abc`, {
    maxRedirects: 0,
  });
  expect(shared.status()).toBe(200);
  const html = await shared.text();
  expect(html).not.toContain('utm_source');
  expect(html).not.toContain('fbclid');
  // A page with tracking parameters is the plain page: not marked as a variant.
  expect(html).not.toContain('noindex, follow');
});

test('links the site makes are never redirected', async ({ page }) => {
  const seen = new Set<string>();
  for (const start of ['/', '/collections', ITEM, '/category/meteorites']) {
    await page.goto(`${PUBLIC}${start}`);
    const hrefs = await page.$$eval('a[href^="/"]', (as) =>
      as.map((a) => a.getAttribute('href') ?? ''),
    );
    for (const h of hrefs) {
      if (/^\/(contact|search|shuffle|slideshow|like|media)/.test(h)) continue;
      seen.add(h);
    }
  }
  expect(seen.size).toBeGreaterThan(5);
  for (const href of seen) {
    const res = await page.request.get(`${PUBLIC}${href}`, { maxRedirects: 0 });
    // A 301 here would be a link the clean-address rules don't know.
    expect(res.status(), href).not.toBe(301);
  }
});

test('the busy page is internal: from outside, /busy is the ordinary 404', async ({ request }) => {
  const missing = await (await request.get(`${PUBLIC}/no-such-page-here`)).text();
  // Astro also serves 500.astro (the busy page, lane B) as /500.
  for (const path of ['/busy', '/500']) {
    const res = await request.get(`${PUBLIC}${path}`);
    expect(res.status(), path).toBe(404);
    expect(await res.text(), path).toBe(missing);
  }
});

test('pages, fragments, embeds and the sitemap may be kept; a search fragment may not', async ({
  request,
}) => {
  for (const path of [
    ITEM,
    '/feed?offset=0&limit=2',
    '/embed/item/gibeon-iron-meteorite',
    '/sitemap.xml',
  ]) {
    const res = await request.get(`${PUBLIC}${path}`);
    expect(res.status(), path).toBe(200);
    expect(res.headers()['cache-control'] ?? '', path).not.toMatch(/no-store|private/);
  }
  const search = await request.get(`${PUBLIC}/feed?q=iron&offset=0&limit=2`);
  expect(search.headers()['cache-control']).toBe('no-store');
});

test('HEAD answers like GET, without a body', async ({ request }) => {
  const head = await request.head(`${PUBLIC}${ITEM}`);
  expect(head.status()).toBe(200);
  expect(head.headers()['content-type']).toContain('text/html');
  expect(await head.text()).toBe('');
});
