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
  itemDescription,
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
