/**
 * The RSS feed (D-NEW-P-2): every page links it, it parses as XML, it lists
 * public items only (INV-1), and it carries the public host's headers and no
 * cookies (INV-3), like any page.
 */
import { expect, test } from './test.ts';
import { PUBLIC, expectNoCookies, expectSecurityHeaders } from './helpers.ts';
import { HIDDEN_SLUGS, SENTINELS } from './seed-data.ts';

test('pages link the feed; it parses and lists public items only', async ({ page, request }) => {
  for (const path of ['/', '/collections', '/item/gibeon-iron-meteorite']) {
    const html = await (await request.get(`${PUBLIC}${path}`)).text();
    expect(html, path).toMatch(
      /<link rel="alternate" type="application\/rss\+xml" title="[^"]+" href="\/rss.xml"/,
    );
  }

  const res = await request.get(`${PUBLIC}/rss.xml`);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('application/rss+xml; charset=utf-8');
  expect(res.headers()['cache-control'] ?? '').not.toMatch(/no-store|private/);
  expectSecurityHeaders(res, 'public');
  expectNoCookies(res);
  const xml = await res.text();
  for (const s of SENTINELS) expect(xml.includes(s), `feed contains ${s}`).toBe(false);

  // Parsed by a real XML parser (the browser's).
  await page.goto(`${PUBLIC}/about`);
  const feed = await page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return null;
    const items = [...doc.getElementsByTagName('item')];
    return {
      root: doc.documentElement.nodeName,
      version: doc.documentElement.getAttribute('version'),
      self: doc
        .getElementsByTagNameNS('http://www.w3.org/2005/Atom', 'link')[0]
        ?.getAttribute('href'),
      items: items.map((i) => ({
        title: i.getElementsByTagName('title')[0]?.textContent ?? '',
        link: i.getElementsByTagName('link')[0]?.textContent ?? '',
        guid: i.getElementsByTagName('guid')[0]?.textContent ?? '',
        date: i.getElementsByTagName('pubDate')[0]?.textContent ?? '',
      })),
    };
  }, xml);
  expect(feed).not.toBeNull();
  if (!feed) return;
  expect(feed.root).toBe('rss');
  expect(feed.version).toBe('2.0');
  expect(new URL(feed.self ?? '').pathname).toBe('/rss.xml');
  expect(feed.items.length).toBeGreaterThan(0);
  expect(feed.items.length).toBeLessThanOrEqual(30);

  const slugs = feed.items.map((i) => new URL(i.link).pathname.replace(/^\/item\//, ''));
  expect(slugs).toContain('gibeon-iron-meteorite');
  for (const hidden of HIDDEN_SLUGS) expect(slugs).not.toContain(hidden);
  for (const i of feed.items) {
    expect(new URL(i.link).pathname).toMatch(/^\/item\/[a-z0-9-]+$/);
    expect(new URL(i.link).search).toBe('');
    expect(i.guid).toBe(i.link);
    expect(i.title).not.toBe('');
  }
  // Newest first.
  const times = feed.items.map((i) => Date.parse(i.date)).filter((t) => !Number.isNaN(t));
  expect(times).toEqual([...times].sort((a, b) => b - a));

  // An item link opens the item.
  const first = feed.items[0];
  if (first) {
    const item = await request.get(`${PUBLIC}${new URL(first.link).pathname}`);
    expect(item.status()).toBe(200);
  }
});
