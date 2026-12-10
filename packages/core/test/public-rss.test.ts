/**
 * The RSS feed (D-NEW-P-2): only public items (INV-1), newest first, only
 * what an item page shows; and a document no title or caption can break.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  createItem,
  setItemCategories,
  setItemStatus,
  trashItem,
  updateItem,
} from '../src/admin/items.ts';
import { randomKey } from '../src/ids.ts';
import { listRssItems, rssDate, rssXml, xmlText, type RssEntry } from '../src/public/rss.ts';
import { ACTOR, insertCategory, insertMedia } from './db-helpers.ts';

const SENTINEL = 'SENTINEL-ADMIN-ONLY-RSS-5e1d';

/** An item with admin-only values set, a category and a photo with its link-preview JPEG. */
async function item(title: string, description = '') {
  const row = await createItem(
    env.DB,
    {
      title,
      description,
      purchasePriceCents: 987654,
      purchaseCurrency: 'USD',
      sourceCaption: SENTINEL,
      suggestedTags: [SENTINEL],
    },
    ACTOR,
  );
  const cat = await insertCategory('Rss cat', `rss-cat-${row.id.toLowerCase()}`);
  await setItemCategories(env.DB, row.id, [cat], ACTOR);
  const mediaId = await insertMedia(row.id);
  const og = randomKey();
  await env.DB.prepare(
    `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
     VALUES (?, ?, 'image', 400, 300, 'image/webp', 1), (?, ?, 'og', 1200, 900, 'image/jpeg', 1)`,
  )
    .bind(randomKey(), mediaId, og, mediaId)
    .run();
  return { ...row, og };
}

const at = (day: string) => new Date(`${day}T00:00:00Z`);

describe('listRssItems (INV-1)', () => {
  it('lists public items newest first; draft, private, wishlist and trashed items drop out', async () => {
    // Far-future dates, so these are the newest items in this file's database.
    const older = await item('Rss older', 'An **old** rock.');
    await setItemStatus(env.DB, older.id, 'public', ACTOR, at('2099-03-01'));
    const newer = await item('Rss newer');
    await setItemStatus(env.DB, newer.id, 'public', ACTOR, at('2099-03-02'));

    // Each hidden item is newer than both, so it would lead the feed if it leaked.
    const draft = await item('Rss draft');
    const priv = await item('Rss private');
    await setItemStatus(env.DB, priv.id, 'public', ACTOR, at('2099-03-10'));
    await setItemStatus(env.DB, priv.id, 'private', ACTOR);
    const wish = await item('Rss wish');
    await updateItem(env.DB, wish.id, { kind: 'wishlist' }, ACTOR);
    const trashed = await item('Rss trashed');
    await setItemStatus(env.DB, trashed.id, 'public', ACTOR, at('2099-03-11'));
    await trashItem(env.DB, trashed.id, ACTOR);

    const feed = await listRssItems(env.DB);
    const slugs = feed.map((i) => i.slug);
    expect(slugs.slice(0, 2)).toEqual([newer.slug, older.slug]);
    for (const hidden of [draft, priv, wish, trashed]) expect(slugs).not.toContain(hidden.slug);

    // A hidden item never takes a public one's place.
    expect((await listRssItems(env.DB, 2)).map((i) => i.slug)).toEqual([newer.slug, older.slug]);

    // Only what the item page shows: no admin-only value, no internal ID.
    const first = feed[0];
    expect(Object.keys(first ?? {}).sort()).toEqual(
      ['image', 'postedAt', 'slug', 'summary', 'title'].sort(),
    );
    const json = JSON.stringify(feed);
    expect(json).not.toContain(SENTINEL);
    expect(json).not.toContain('987654');
    for (const row of [older, newer, draft, priv, wish, trashed])
      expect(json).not.toContain(row.id);

    // The page's description, and the cover's link-preview JPEG.
    const old = feed.find((i) => i.slug === older.slug);
    expect(old?.summary).toBe('An old rock.');
    expect(old?.image).toEqual({ key: older.og, width: 1200, height: 900, alt: 'Rss older' });
    expect(old?.postedAt?.startsWith('2099-03-01')).toBe(true);

    // Hiding a public item drops it at once (the edge cache adds at most 60 s).
    await setItemStatus(env.DB, newer.id, 'private', ACTOR);
    expect((await listRssItems(env.DB)).map((i) => i.slug)).not.toContain(newer.slug);
  });

  it('holds at most 30 items', async () => {
    for (let i = 0; i < 32; i++) {
      const row = await item(`Rss many ${i}`);
      await setItemStatus(env.DB, row.id, 'public', ACTOR);
    }
    expect((await listRssItems(env.DB)).length).toBe(30);
  });
});

const CHANNEL = {
  title: 'Rocks & <Things>',
  link: 'https://example.org/',
  description: "Pat's collection of collections.",
  self: 'https://example.org/rss.xml',
};

const entry = (over: Partial<RssEntry> = {}): RssEntry => ({
  title: 'A rock',
  link: 'https://example.org/item/a-rock',
  summary: 'A small rock.',
  postedAt: '2026-12-10T09:30:00.000Z',
  image: {
    url: 'https://media.example.org/media/abc',
    width: 1200,
    height: 900,
    alt: 'The rock',
  },
  ...over,
});

/** Every `&` starts one of XML's five entities; no `<` outside the template's own tags. */
function wellFormed(doc: string) {
  expect(doc).not.toMatch(/&(?!(amp|lt|gt|quot|apos);)/);
  const tags = doc.match(/<[^>]*>/g) ?? [];
  for (const t of tags) {
    expect(t).toMatch(/^<(\?xml [^<>]*\?|\/?[a-zA-Z:]+(\s+[a-zA-Z:]+="[^"<>]*")*\s*\/?)>$/);
  }
  // Open and close tags balance, in order.
  const stack: string[] = [];
  for (const t of tags) {
    if (t.startsWith('<?') || t.endsWith('/>')) continue;
    const name = /^<\/?([a-zA-Z:]+)/.exec(t)?.[1] ?? '';
    if (t.startsWith('</')) expect(stack.pop()).toBe(name);
    else stack.push(name);
  }
  expect(stack).toEqual([]);
}

// Written as code points so this file stays free of invisible characters.
const NUL = String.fromCharCode(0);
const BELL = String.fromCharCode(7);
const ESC = String.fromCharCode(0x1b);
const LONE = String.fromCharCode(0xd800);
const FFFE = String.fromCharCode(0xfffe);

describe('rssXml', () => {
  it('is RSS 2.0 with its own address, item links as permanent IDs, dates and covers', () => {
    const doc = rssXml(CHANNEL, [entry()]);
    wellFormed(doc);
    expect(doc.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"')).toBe(true);
    expect(doc).toContain('<title>Rocks &amp; &lt;Things&gt;</title>');
    expect(doc).toContain(
      '<atom:link href="https://example.org/rss.xml" rel="self" type="application/rss+xml"/>',
    );
    expect(doc).toContain('<link>https://example.org/item/a-rock</link>');
    expect(doc).toContain('<guid isPermaLink="true">https://example.org/item/a-rock</guid>');
    expect(doc).toContain('<pubDate>Thu, 10 Dec 2026 09:30:00 GMT</pubDate>');
    expect(doc).toContain('<lastBuildDate>Thu, 10 Dec 2026 09:30:00 GMT</lastBuildDate>');
    expect(doc).toContain('<description>Pat&apos;s collection of collections.</description>');
    expect(doc).toContain(
      '<media:content url="https://media.example.org/media/abc" type="image/jpeg" medium="image" width="1200" height="900">',
    );
    // No tracking parameters on any link.
    expect(doc).not.toMatch(/utm_|[?&]ref=/);
  });

  it('leaves out what an item lacks', () => {
    const doc = rssXml(CHANNEL, [entry({ postedAt: null, summary: '', image: null })]);
    wellFormed(doc);
    expect(doc).not.toContain('<pubDate>');
    expect(doc).not.toContain('<lastBuildDate>');
    expect(doc).not.toContain('<media:content');
    expect(doc).not.toMatch(/<item>[\s\S]*<description>/);
    expect(rssXml(CHANNEL, [])).toContain('</channel>');
  });

  it('escapes hostile titles, summaries, alt text and links', () => {
    const hostile = `</title><script>alert(1)</script> & ]]> "q" 'a' ${NUL}${BELL}${ESC}${LONE}${FFFE}end`;
    const doc = rssXml({ ...CHANNEL, title: hostile, description: hostile }, [
      entry({
        title: hostile,
        summary: hostile,
        link: `https://example.org/item/x"><evil a="`,
        image: { url: 'https://m/"onload="x', width: 1.5, height: 2.9, alt: hostile },
      }),
    ]);
    wellFormed(doc);
    expect(doc).not.toContain('<script>');
    expect(doc).not.toContain(']]>');
    expect(doc).toContain('&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt; &amp; ]]&gt;');
    expect(doc).toContain('&quot;q&quot; &apos;a&apos; end');
    expect(doc).toContain('width="1" height="2"');
    for (const bad of [NUL, BELL, ESC, LONE, FFFE]) expect(doc).not.toContain(bad);
  });

  it('keeps text XML allows, and dates it can read', () => {
    expect(xmlText('Tab\there, new\nline, é, 🪨')).toBe('Tab\there, new\nline, é, 🪨');
    expect(rssDate('not a date')).toBeNull();
    expect(rssDate(null)).toBeNull();
  });
});
