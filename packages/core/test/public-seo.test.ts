/**
 * Search engines and sharing (PUB-14, RGT-04, RGT-06, D-93): descriptions,
 * structured-data escaping, robots.txt and the sitemap's contents.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import { listSitemap } from '../src/public/catalog.ts';
import {
  AI_TRAINING_CRAWLERS,
  categoryFallback,
  itemDescription,
  itemSearchDescription,
  jsonLd,
  SECURITY_TXT_EXPIRES,
  robotsTxt,
  securityTxt,
  sitemapXml,
  summarize,
} from '../src/public/seo.ts';
import { ACTOR, insertCategory, insertMedia } from './db-helpers.ts';

describe('descriptions', () => {
  it('keep short text, and cut long text at a word with an ellipsis', () => {
    expect(summarize('  A   small   rock. ')).toBe('A small rock.');
    const long = 'word '.repeat(60);
    const s = summarize(long);
    expect(s.length).toBeLessThanOrEqual(155);
    expect(s.endsWith('…')).toBe(true);
    expect(s).not.toMatch(/\s…$/);
  });

  it('use the caption; without one, the title, public fields and category', () => {
    const base = {
      title: 'NWA 6254',
      fields: [
        { label: 'Weight (g)', values: ['10'], type: 'number' },
        { label: 'Notes', values: ['long'], type: 'long_text' },
      ],
      categories: [{ trail: [{ name: 'Meteorites' }, { name: 'Carbonaceous' }] }],
    };
    expect(itemDescription({ ...base, description: 'A **CK3** chondrite.' })).toBe(
      'A CK3 chondrite.',
    );
    expect(itemDescription({ ...base, description: '' })).toBe(
      'NWA 6254. Weight (g): 10. In Meteorites › Carbonaceous',
    );
  });
});

describe('descriptions for search results (D-218)', () => {
  const base = { title: 'Seymchan pallasite slice', fields: [], categories: [] };
  it('start with the title when the caption’s start doesn’t say what the item is', () => {
    expect(itemSearchDescription({ ...base, description: 'Look at this beauty!' })).toBe(
      'Seymchan pallasite slice. Look at this beauty!',
    );
    // The name only turns up after what a result shows.
    const late = `${'Some words about nothing much. '.repeat(6)}Seymchan pallasite slice.`;
    const out = itemSearchDescription({ ...base, description: late });
    expect(out.startsWith('Seymchan pallasite slice. Some words')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(155);
  });

  it('leave a caption that does, whatever its case, accents or markup', () => {
    for (const description of [
      'A slice of the **SEYMCHAN** pallasite.',
      'Séymchan, a pallasite from Russia.',
    ])
      expect(itemSearchDescription({ ...base, description })).toBe(
        itemDescription({ ...base, description }),
      );
  });

  it('never repeat the title when there is no caption, or a title of small words', () => {
    expect(itemSearchDescription({ ...base, description: '' })).toBe('Seymchan pallasite slice');
    expect(itemSearchDescription({ ...base, title: 'To the', description: 'Hello.' })).toBe(
      'Hello.',
    );
  });

  it('a title that ends a sentence gets no second full stop', () => {
    expect(itemSearchDescription({ ...base, title: 'What a rock!', description: 'Heavy.' })).toBe(
      'What a rock! Heavy.',
    );
  });

  it('a category without one: its size and as many first items as fit whole', () => {
    expect(categoryFallback('Minerals', 57, ['Azurite', 'Beryl', 'Calcite'])).toBe(
      'Minerals: 57 items, including Azurite, Beryl and Calcite.',
    );
    expect(categoryFallback('Minerals', 2, ['Azurite', 'Beryl'])).toBe(
      'Minerals: Azurite and Beryl.',
    );
    expect(categoryFallback('Minerals', 1, ['Azurite'])).toBe('Minerals: Azurite.');
    expect(categoryFallback('Minerals', 3, [])).toBe('Minerals: 3 items.');
    expect(categoryFallback('Minerals', 3, ['x'.repeat(200)])).toBe('Minerals: 3 items.');
    const long = categoryFallback('Books', 80, Array(20).fill('A fairly long book title'));
    expect(long.length).toBeLessThanOrEqual(155);
    expect(long).toMatch(/title and A fairly long book title\.$/);
  });
});

// Written as code points so this file stays free of invisible characters.
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

describe('structured data', () => {
  it('cannot close its <script> block, and still parses to the same data', () => {
    const data = { name: '</script><script>alert(1)</script> & co', sep: `a${LS}b${PS}c` };
    const out = jsonLd(data);
    expect(out).not.toMatch(new RegExp(`[<>&${LS}${PS}]`));
    expect(JSON.parse(out)).toEqual(data);
  });
});

describe('robots.txt (RGT-06, D-93)', () => {
  it('blocks everything off production', () => {
    expect(robotsTxt(false, 'https://x/sitemap.xml')).toBe('User-agent: *\nDisallow: /\n');
  });

  it('on production: search welcome, AI training crawlers not, sitemap named', () => {
    const txt = robotsTxt(true, 'https://example.org/sitemap.xml');
    const groups = txt.split('\n\n');
    expect(groups[0]).toContain('User-agent: *');
    expect(groups[0]).not.toMatch(/^Disallow: \/$/m); // search engines may crawl
    for (const ua of AI_TRAINING_CRAWLERS) expect(txt).toContain(`User-agent: ${ua}\n`);
    expect(groups[1]).toMatch(/Disallow: \/$/m);
    // Meta's AI search (D-216) is refused under its own comment, apart from the training list.
    const meta = groups.find((g) => /^User-agent: meta-webindexer$/m.test(g));
    expect(meta).toBe(
      "# Nor is the crawler for Meta's AI search.\nUser-agent: meta-webindexer\nDisallow: /",
    );
    // It makes the link previews on Facebook, WhatsApp and Messenger: never named.
    expect(txt).not.toMatch(/facebookexternalhit/i);
    // The search crawlers themselves are never named (only "-Extended" training tokens).
    expect(txt).not.toMatch(/User-agent: (Googlebot|Bingbot|Applebot)$/m);
    expect(txt).toContain('Sitemap: https://example.org/sitemap.xml');
  });

  it('refuses variants of pages, never a page that is the only way to an item (D-221)', () => {
    const rules = (robotsTxt(true, 'https://example.org/sitemap.xml').split('\n\n')[0] ?? '')
      .split('\n')
      .filter((l) => l.startsWith('Disallow: '))
      .map((l) => l.slice('Disallow: '.length));
    // As search engines read a rule: from the start, `*` is anything.
    const refused = (path: string) =>
      rules.some((r) =>
        new RegExp(
          `^${r
            .split('*')
            .map((s) => s.replace(/[.?+^$()[\]{}|\\]/g, '\\$&'))
            .join('.*')}`,
        ).test(path),
      );
    for (const p of [
      '/?tag=iron',
      '/?view=grid',
      '/?cat=books&sort=title',
      '/category/minerals?sub=0&view=list',
      '/item/beryl?in=minerals&tag=green',
      '/contact?item=beryl&photo=1',
      '/item/beryl/similar',
      '/item/beryl/similar?view=list',
    ])
      expect(refused(p), p).toBe(true);
    for (const p of [
      '/',
      '/?page=2',
      '/collections',
      '/contact',
      '/category/minerals',
      '/category/minerals?page=2',
      '/category/tag-sort-view',
      '/item/beryl',
      '/item/similar',
      '/item/beryl?in=minerals',
      '/item/beryl?in=minerals&sub=0',
      '/item/beryl/photo/1',
      '/sitemap.xml',
    ])
      expect(refused(p), p).toBe(false);
  });

  it('D-97: AI search fetchers that cite and link are not turned away (but Meta’s is, D-216)', () => {
    const txt = robotsTxt(true, 'https://example.org/sitemap.xml');
    for (const ua of [
      'OAI-SearchBot',
      'ChatGPT-User',
      'PerplexityBot',
      'Claude-SearchBot',
      'Claude-User',
    ]) {
      expect(txt).not.toContain(`User-agent: ${ua}
`);
    }
  });
});

describe('security.txt (SEC-15, RFC 9116)', () => {
  it('names the contact page, an expiry and its own address; never an email address', () => {
    const text = securityTxt('https://example.test');
    expect(text).toContain('Contact: https://example.test/contact');
    expect(text).toContain(`Expires: ${SECURITY_TXT_EXPIRES}`);
    expect(text).toContain('Canonical: https://example.test/.well-known/security.txt');
    expect(text).not.toContain('@');
  });

  it('is renewed before it lapses (at most a year ahead, at least 30 days left)', () => {
    const left = Date.parse(SECURITY_TXT_EXPIRES) - Date.now();
    expect(left).toBeGreaterThan(30 * 86_400_000);
    expect(left).toBeLessThanOrEqual(366 * 86_400_000);
  });
});

describe('sitemap (PUB-14, INV-1)', () => {
  it('escapes URLs and lists images', () => {
    const xml = sitemapXml([
      { loc: 'https://x/item/a?b=1&c=2', images: [{ loc: 'https://x/media/k' }] },
    ]);
    expect(xml).toContain('<loc>https://x/item/a?b=1&amp;c=2</loc>');
    expect(xml).toContain('<image:loc>https://x/media/k</image:loc>');
  });

  it('gives a page its date only when there is one (D-219)', () => {
    const xml = sitemapXml([
      { loc: 'https://x/a', lastmod: '2027-01-01T10:47:00.000Z' },
      { loc: 'https://x/b', lastmod: null },
    ]);
    expect(xml).toContain(
      '<loc>https://x/a</loc>\n    <lastmod>2027-01-01T10:47:00.000Z</lastmod>',
    );
    expect(xml.match(/<lastmod>/g)).toHaveLength(1);
  });

  it('lists public items with their photos, and never a private or draft item', async () => {
    const cat = await insertCategory('Sitemap cat', `sitemap-cat-${Date.now()}`);
    const pub = await createItem(env.DB, { title: 'Sitemap public' }, ACTOR);
    const draft = await createItem(env.DB, { title: 'Sitemap draft' }, ACTOR);
    for (const it of [pub, draft]) {
      await setItemCategories(env.DB, it.id, [cat], ACTOR);
      await insertMedia(it.id);
    }
    await setItemStatus(env.DB, pub.id, 'public', ACTOR);
    const data = await listSitemap(env.DB);
    const slugs = data.items.map((i) => i.slug);
    expect(slugs).toContain(pub.slug);
    expect(slugs).not.toContain(draft.slug);

    await setItemStatus(env.DB, pub.id, 'private', ACTOR);
    expect((await listSitemap(env.DB)).items.map((i) => i.slug)).not.toContain(pub.slug);
  });
});
