/**
 * D-116 / D-128: the production leak crawl's private facts. The queries run
 * here against a real (migrated) D1, so a schema change that breaks one
 * fails this test, not the first production run. Also: read-only by
 * construction, labels never carry values, public text is not mistaken for a
 * leak, and the crawler keeps private search words out of its reports.
 */
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { crawl } from '../../../tests/leak/crawl.ts';
import {
  COUNT_QUERY,
  FACT_QUERIES,
  PUBLIC_SETTING_KEYS_SQL,
  PUBLIC_TEXT_QUERIES,
  assertReadOnly,
  deriveFacts,
  readProductionFacts,
  segments,
} from '../../../tests/leak/production-facts.ts';
import { randomKey, ulid } from '../src/ids.ts';
import { PUBLIC_SETTING_KEYS } from '../src/public/index.ts';

const now = '2026-12-06T00:00:00.000Z';
const select = async (sql: string) =>
  (await env.DB.prepare(sql).all<Record<string, unknown>>()).results;

async function item(
  slug: string,
  title: string,
  opts: {
    status?: string;
    kind?: string;
    trashed?: boolean;
    description?: string;
    notes?: string;
  } = {},
) {
  const id = ulid();
  await env.DB.prepare(
    `INSERT INTO items (id, slug, kind, status, title, description, notes, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      slug,
      opts.kind ?? 'owned',
      opts.status ?? 'public',
      title,
      opts.description ?? '',
      opts.notes ?? '',
      now,
      now,
      opts.trashed ? now : null,
    )
    .run();
  return id;
}

async function category(slug: string, name: string, ...itemIds: string[]) {
  const id = ulid();
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO categories (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(id, name, slug, now, now),
    env.DB.prepare(
      'INSERT INTO category_closure (ancestor_id, descendant_id, depth) VALUES (?, ?, 0)',
    ).bind(id, id),
    ...itemIds.map((i) =>
      env.DB.prepare('INSERT INTO item_categories (item_id, category_id) VALUES (?, ?)').bind(
        i,
        id,
      ),
    ),
  ]);
  return id;
}

async function media(itemId: string) {
  const id = ulid();
  const original = randomKey();
  const variant = randomKey();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO media (id, item_id, position, is_cover, kind, original_key, width, height, created_at)
       VALUES (?, ?, 0, 1, 'image', ?, 800, 600, ?)`,
    ).bind(id, itemId, original, now),
    env.DB.prepare(
      `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
       VALUES (?, ?, 'image', 400, 300, 'image/webp', 1)`,
    ).bind(variant, id),
  ]);
  return { id, original, variant };
}

/** A small collection: what is public, what isn't, and admin-only records. */
async function seed() {
  const pub = await item('gibeon-slice', 'Gibeon slice', {
    description: 'An etched **Gibeon** slice from Namibia, bought in Tucson.',
    notes: 'Paid too much at the Tucson show in the parking lot',
  });
  const draft = await item('campo-del-cielo', 'Campo del Cielo shard', {
    status: 'draft',
    description: 'Unannounced find from the 2019 trip, still being cleaned.',
  });
  const priv = await item('moon-rock', 'Lunar meteorite NWA 12345', { status: 'private' });
  const wish = await item('a-pallasite', 'Imilac pallasite end cut', {
    kind: 'wishlist',
    status: 'private',
  });
  const trashed = await item('old-thing', 'Thrown away chondrite', { trashed: true });
  // A hidden item titled exactly like a public one: its title is public text.
  const twin = await item('gibeon-slice-2', 'Gibeon slice', { status: 'draft' });
  await env.DB.prepare(
    'INSERT INTO slug_redirects (old_slug, item_id, created_at) VALUES (?, ?, ?), (?, ?, ?)',
  )
    .bind('moon-rock-old', priv, now, 'gibeon-old', pub, now)
    .run();
  const pubCat = await category('irons', 'Iron meteorites', pub, draft);
  const hiddenCat = await category('secret-shelf', 'Secret shelf of drafts', draft);
  const [pubTag, hiddenTag] = [ulid(), ulid()];
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO tags (id, name, slug, created_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)',
    ).bind(
      pubTag,
      'Etched irons',
      'etched-irons',
      now,
      hiddenTag,
      'Unreleased finds',
      'unreleased-finds',
      now,
    ),
    env.DB.prepare('INSERT INTO item_tags (item_id, tag_id) VALUES (?, ?), (?, ?), (?, ?)').bind(
      pub,
      pubTag,
      draft,
      pubTag,
      draft,
      hiddenTag,
    ),
  ]);
  const pubMedia = await media(pub);
  const draftMedia = await media(draft);
  const field = ulid();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO field_definitions (id, key, label, type, visibility, created_at, updated_at)
       VALUES (?, 'shelf', 'Storage shelf location', 'text', 'admin', ?, ?)`,
    ).bind(field, now, now),
    env.DB.prepare(
      'INSERT INTO item_field_values (item_id, field_id, position, value) VALUES (?, ?, 0, ?)',
    ).bind(pub, field, 'Cabinet B drawer 4'),
    env.DB.prepare(
      `INSERT INTO valuations (id, item_id, date, value_cents, source, note, created_at)
       VALUES (?, ?, '2026-01-01', 123400, 'Appraiser Jane Doe', 'Insurance estimate for the policy renewal', ?)`,
    ).bind(ulid(), pub, now),
    env.DB.prepare(
      `INSERT INTO provenance_events (id, item_id, date, type, counterparty, description, created_at)
       VALUES (?, ?, '2019', 'acquired', 'Dealer Smith Minerals', 'Bought with a certificate of authenticity', ?)`,
    ).bind(ulid(), pub, now),
    env.DB.prepare(
      `INSERT INTO documents (id, item_id, key, filename, mime, size, created_at)
       VALUES (?, ?, ?, 'receipt-tucson.pdf', 'application/pdf', 1, ?)`,
    ).bind(ulid(), pub, randomKey(), now),
    env.DB.prepare(
      `INSERT INTO permission_requests (id, received_at, name, email, message)
       VALUES (?, ?, 'Visitor Person', 'visitor@example.test', 'May I use the photo in my thesis please?')`,
    ).bind(ulid(), now),
    env.DB.prepare(
      `INSERT INTO security_events (id, at, kind, result, visitor, ip, name, email)
       VALUES (?, ?, 'contact', 'refused', '198.51.100.7', '198.51.100.7', 'Robot Sender', 'robot@example.test')`,
    ).bind(ulid(), now),
    env.DB.prepare(
      `INSERT INTO audit_log (id, at, actor_email, action, target_type, target_id)
       VALUES (?, ?, 'owner@example.test', 'item.update', 'item', ?)`,
    ).bind(ulid(), now, pub),
    env.DB.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES ('site_name', 'My Meteorite Collection', ?)",
    ).bind(now),
    // A "Needs fixing" note on the public item (Train 1, admin browsing).
    env.DB.prepare('INSERT INTO item_fix_marks (item_id, note, marked_at) VALUES (?, ?, ?)').bind(
      pub,
      'Reshoot the etched face in daylight',
      now,
    ),
  ]);
  return { pub, draft, priv, wish, trashed, twin, pubCat, hiddenCat, pubMedia, draftMedia };
}

describe('production facts: queries', () => {
  it('are single SELECTs only (read-only by construction)', () => {
    for (const sql of [COUNT_QUERY, ...FACT_QUERIES.map((q) => q.sql), ...PUBLIC_TEXT_QUERIES]) {
      expect(() => assertReadOnly(sql)).not.toThrow();
    }
    expect(() => assertReadOnly('DELETE FROM items')).toThrow();
    expect(() => assertReadOnly('SELECT 1; DELETE FROM items')).toThrow();
    expect(() => assertReadOnly('  update items set title = 1')).toThrow();
  });

  it('use the same public settings as the public site', () => {
    expect([...PUBLIC_SETTING_KEYS_SQL].sort()).toEqual([...PUBLIC_SETTING_KEYS].sort());
  });

  it('refuse to run on a broken query path (no count row)', async () => {
    await expect(readProductionFacts(async () => [])).rejects.toThrow(/query path/);
  });
});

describe('production facts: a small collection', () => {
  it('finds every kind of private value and none of the public ones', async () => {
    const s = await seed();
    const facts = await readProductionFacts(select, { searchCount: 3, random: () => 0 });
    const values = facts.forbidden.map((f) => f.value.toLowerCase());
    /** Some needle would find `v` on a page (needles are pieces of values). */
    const has = (v: string) => values.some((x) => v.toLowerCase().includes(x));

    expect(facts.totals.hidden).toBeGreaterThanOrEqual(5);
    // Hidden items: titles, description, slugs (bounded), and their pages 404.
    for (const v of [
      'Campo del Cielo shard',
      'Lunar meteorite NWA 12345',
      'Imilac pallasite end cut',
      'Thrown away chondrite',
      'Unannounced find from the 2019 trip, still being cleaned.',
      '/item/moon-rock"',
      '/item/moon-rock-old?',
    ]) {
      expect(has(v), v).toBe(true);
    }
    const paths = facts.must404.map((m) => m.path);
    for (const p of [
      '/item/campo-del-cielo',
      '/item/campo-del-cielo/photo/1',
      '/item/campo-del-cielo/similar',
      '/embed/item/campo-del-cielo',
      '/item/moon-rock-old',
      '/item/a-pallasite',
      '/item/old-thing',
      '/category/secret-shelf',
      '/embed/category/secret-shelf',
      '/slideshow?in=secret-shelf',
      `/media/${s.pubMedia.original}`,
      `/media/${s.draftMedia.original}`,
      `/media/${s.draftMedia.variant}`,
    ]) {
      expect(paths, p).toContain(p);
    }
    // Admin-only text, on a public item too.
    for (const v of [
      'Paid too much at the Tucson show in the parking',
      'Storage shelf location',
      'Cabinet B drawer 4',
      'Appraiser Jane Doe',
      'Insurance estimate for the policy renewal',
      'Dealer Smith Minerals',
      'Bought with a certificate of authenticity',
      'receipt-tucson.pdf',
      'visitor@example.test',
      'Visitor Person',
      'May I use the photo in my thesis please?',
      '198.51.100.7',
      'robot@example.test',
      'owner@example.test',
      'Secret shelf of drafts',
      'Unreleased finds',
      'Reshoot the etched face in daylight',
    ]) {
      expect(has(v), v).toBe(true);
    }
    // IDs are matched case-sensitively; storage keys are forbidden too.
    expect(facts.forbidden).toContainEqual(
      expect.objectContaining({ value: s.draft, caseSensitive: true }),
    );
    expect(values).toContain(s.pubMedia.original.toLowerCase());

    // Public things are neither forbidden nor must-404.
    expect(paths).not.toContain('/item/gibeon-slice');
    expect(paths).not.toContain('/item/gibeon-old');
    expect(paths).not.toContain('/category/irons');
    expect(paths).not.toContain(`/media/${s.pubMedia.variant}`);
    for (const v of [
      'Gibeon slice',
      'Iron meteorites',
      'Etched irons',
      'My Meteorite Collection',
      'from Namibia',
    ]) {
      expect(has(v), v).toBe(false);
    }
    // The twin's title is public text: counted as skipped, not checked.
    const titles = facts.counts.find((c) => c.kind === 'hidden item title');
    expect(titles?.publicText).toBeGreaterThanOrEqual(1);
    // A hidden slug never matches inside the public one's longer slug.
    expect(values.some((v) => '/item/gibeon-slice-2-public"'.includes(v))).toBe(false);

    // Labels name the kind and a number, never the value.
    for (const f of facts.forbidden) {
      expect(f.label).toMatch(/ #\d+$/);
      expect(f.label.toLowerCase()).not.toContain(f.value.toLowerCase());
    }
    const privateWords = ['campo', 'moon-rock', 'pallasite', 'old-thing', 'secret-shelf'];
    for (const m of facts.must404) {
      for (const w of [...privateWords, s.pubMedia.original, s.draftMedia.variant]) {
        expect(m.label).not.toContain(w);
      }
    }
    // D-192: sample pools and groups. An item's four addresses are one unit;
    // groups are fixed words (status/kind/trash), never values.
    const campo = facts.must404.filter((m) => m.path.includes('campo-del-cielo'));
    expect(campo).toHaveLength(4);
    expect(new Set(campo.map((m) => m.unit)).size).toBe(1);
    for (const m of campo) {
      expect(m.pool).toBe('hidden item');
      expect(m.group).toMatch(/^[a-z]+\/[a-z]+(\/trashed)?$/);
    }
    expect(facts.must404.find((m) => m.path === `/media/${s.pubMedia.original}`)?.pool).toBe(
      'private-bucket file',
    );
    expect(facts.must404.find((m) => m.path === `/media/${s.draftMedia.variant}`)).toMatchObject({
      pool: 'public-bucket file',
      group: expect.stringMatching(/^hidden photo: [a-z]+\/[a-z]+/),
    });
    expect(facts.must404.find((m) => m.path === '/category/secret-shelf')?.pool).toBeUndefined();
    for (const m of facts.must404) {
      for (const w of privateWords) expect(m.group ?? '').not.toContain(w);
    }
    // A few hidden titles to search for, labelled.
    expect(facts.searches).toHaveLength(3);
    for (const q of facts.searches) {
      expect(q.label).toMatch(/^search for hidden item title #\d+$/);
      expect(q.q).not.toBe('Gibeon slice');
    }
  });

  it('on an empty database: nothing to check, and says so', () => {
    const facts = deriveFacts({
      rows: [],
      publicTexts: [],
      totals: { items: 0, hidden: 0, media: 0, categories: 0 },
    });
    expect(facts.forbidden).toEqual([]);
    expect(facts.must404).toEqual([]);
    expect(facts.counts.every((c) => c.values === 0)).toBe(true);
  });
});

describe('production facts: segments', () => {
  it('cuts at HTML and Markdown characters and line breaks, keeping telling pieces', () => {
    // "Smith" and "Sons" are too short to be telling on their own.
    expect(segments('Smith & Sons **collection** of irons', 6)).toEqual(['collection', 'of irons']);
    expect(segments("O'Brien's note\nsecond line here", 6)).toEqual(['s note', 'second line here']);
    expect(segments('short', 6)).toEqual([]);
    const long = 'x'.repeat(100);
    expect(segments(long, 12)).toEqual(['x'.repeat(48)]);
    expect(
      segments(Array.from({ length: 20 }, (_, i) => `line number ${i}`).join('\n'), 12),
    ).toHaveLength(8);
  });
});

describe('crawler: private search words stay out of reports', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('labels them, flags a leak on the results page, and ignores only the named cookie', async () => {
    const secret = 'Hidden Title Words';
    const pages: Record<string, { status: number; body: string; cookie?: string }> = {
      '/leak-suite-unknown-page': { status: 404, body: 'Not found' },
      '/': {
        status: 200,
        body: '<html><a href="/items">x</a></html>',
        cookie: 'CF_Authorization=abc',
      },
      '/items': { status: 200, body: '<html>items</html>', cookie: 'tracker=1' },
    };
    vi.stubGlobal('fetch', async (input: URL | string) => {
      const url = new URL(String(input));
      const key = url.pathname + url.search;
      if (url.pathname === '/search') {
        // Echoes the words (not a leak) and shows an admin note (a leak).
        return new Response(
          `<html>Search: ${url.searchParams.get('q') ?? ''}. Note: Paid too much at the show</html>`,
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      const page = pages[key];
      const headers = new Headers({ 'content-type': 'text/html' });
      if (page?.cookie) headers.append('set-cookie', page.cookie);
      return new Response(page?.body ?? 'Not found', { status: page?.status ?? 404, headers });
    });
    const result = await crawl({
      base: 'https://site.example',
      forbidden: [{ label: 'item note #1', value: 'Paid too much at the show' }],
      must404: [],
      must200: [],
      searches: [],
      secretSearches: [{ label: 'search for hidden item title #1', q: secret }],
      shuffles: false,
      ignoreCookies: ['CF_Authorization'],
      maxRequests: 50,
    });
    const report = result.failures.join('\n');
    expect(report).toContain('[search for hidden item title #1]: contains item note #1');
    expect(report).not.toContain('Hidden');
    expect(report).not.toContain(encodeURIComponent(secret));
    expect(report).toContain('/items: sets a cookie');
    expect(report).not.toMatch(/^\/: sets a cookie/m);
  });
});

describe('crawler: the site’s own code and fixed text are not leaks', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('skips private words in build output and in robots.txt’s own text, never keys or added text', async () => {
    const robots = ['# Crawlers that collect pages are not welcome.', 'User-agent: *', ''].join(
      '\n',
    );
    let robotsBody = robots;
    const key = randomKey();
    let script = 'document.createElement(x);';
    vi.stubGlobal('fetch', async (input: URL | string) => {
      const path = new URL(String(input)).pathname;
      const reply = (body: string, type = 'text/html') =>
        new Response(body, { status: 200, headers: { 'content-type': type } });
      if (path === '/') return reply('<html><script src="/_astro/app.js"></script></html>');
      if (path === '/_astro/app.js') return reply(script, 'application/javascript');
      if (path === '/robots.txt') return reply(robotsBody, 'text/plain');
      return new Response('Not found', { status: 404 });
    });
    const run = () =>
      crawl({
        base: 'https://site.example',
        forbidden: [
          { label: 'hidden item title #3', value: 'Element', words: true },
          { label: 'hidden category name #12', value: 'Crawlers', words: true },
          { label: 'master key #1', value: key },
        ],
        must404: [],
        must200: [],
        searches: [],
        shuffles: false,
        buildOutput: ['/_astro/'],
        fixedText: { '/robots.txt': robots },
        maxRequests: 20,
      });
    expect((await run()).failures).toEqual([]);

    // A key in build output, or private words added to robots.txt, are still found.
    script = `document.createElement(x); fetch('/media/${key}')`;
    robotsBody = `${robots}Disallow: /crawlers-and-more\n`;
    const report = (await run()).failures.join('\n');
    expect(report).toContain('/_astro/app.js: contains master key #1');
    expect(report).toContain('/robots.txt: contains hidden category name #12');
    expect(report).not.toContain('hidden item title #3');
  });
});

describe('private words are marked as words', () => {
  it('titles, names and notes are words; keys and IDs are not', () => {
    const facts = deriveFacts({
      rows: [
        { kind: 'hidden item title', v: 'A Private Title' },
        { kind: 'item note', v: 'a note long enough to check' },
        { kind: 'master', v: randomKey() },
        { kind: 'internal ID', v: '01HZZZZZZZZZZZZZZZZZZZZZZZ' },
      ],
      publicTexts: [],
      totals: { items: 1, hidden: 1, media: 1, categories: 0 },
    });
    const words = Object.fromEntries(facts.forbidden.map((f) => [f.label, f.words === true]));
    expect(words).toEqual({
      'hidden item title #1': true,
      'item note #1': true,
      'master key #1': false,
      'internal ID #1': false,
    });
  });
});

describe('a private column from a newer migration (Train 5, #113)', () => {
  const column = async () =>
    (
      await env.DB.prepare(
        "SELECT count(*) AS n FROM pragma_table_info('media') WHERE name = 'previous_captions_key'",
      ).first<{ n: number }>()
    )?.n ?? 0;

  it('is skipped while the column does not exist, and checked once it does', async () => {
    const video = await media(await item('previous-captions-test', 'Previous captions test'));
    if ((await column()) === 0) {
      // Not migrated yet: nothing to read, and the run must not fail.
      await expect(readProductionFacts(select)).resolves.toBeDefined();
      await env.DB.exec('ALTER TABLE media ADD COLUMN previous_captions_key TEXT');
    }
    const key = randomKey();
    await env.DB.prepare('UPDATE media SET previous_captions_key = ? WHERE original_key = ?')
      .bind(key, video.original)
      .run();
    const facts = await readProductionFacts(select);
    expect(facts.must404.map((m) => m.path)).toContain(`/media/${key}`);
    expect(facts.forbidden.map((f) => f.value)).toContain(key);
  });
});
