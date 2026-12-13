/**
 * D-192: the leak crawler tells "the site was erroring" from "a leak", and
 * samples real data's must-404 checks by kind. A stub site stands in for the
 * Worker; retries wait 0 ms here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  controlPathFor,
  crawl,
  healthLine,
  PRODUCTION_RATES,
  tagVariantShape,
  takeRateTurn,
  type CrawlOptions,
} from '../../../tests/leak/crawl.ts';
import {
  SAMPLE_PLAN,
  sampleArgs,
  sampleMust404,
  seededRandom,
  type Must404,
} from '../../../tests/leak/sample.ts';

const NOT_FOUND = '<html><h1>Not found</h1></html>';
type Reply = { status: number; body?: string; headers?: Record<string, string> };
/** Answers per path (path + search); a function for answers that change per try. */
type Site = Record<string, Reply | ((n: number) => Reply)>;

/** Serves `site`, counting requests per path; everything else is the not-found page. */
function serve(site: Site): Map<string, number> {
  const counts = new Map<string, number>();
  vi.stubGlobal('fetch', async (input: URL | string) => {
    const url = new URL(String(input));
    const key = url.pathname + url.search;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    const entry = site[key];
    const reply = typeof entry === 'function' ? entry(n) : entry;
    return new Response(reply?.body ?? NOT_FOUND, {
      status: reply?.status ?? 404,
      headers: { 'content-type': 'text/html', ...reply?.headers },
    });
  });
  return counts;
}

const run = (opts: Partial<CrawlOptions>) =>
  crawl({
    base: 'https://site.example',
    forbidden: [],
    must404: [],
    must200: [],
    searches: [],
    shuffles: false,
    maxRequests: 200,
    retryDelaysMs: [0, 0, 0],
    limitedDelaysMs: [0, 0],
    ...opts,
  });

const HOME: Site = { '/': { status: 200, body: '<html>home</html>' } };

describe('crawler: server errors are "couldn\'t check", not leaks (D-192)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('passes a hidden address that errors once, then answers the identical 404', async () => {
    serve({ ...HOME, '/item/hidden': (n) => (n === 1 ? { status: 500 } : { status: 404 }) });
    const r = await run({ must404: [{ label: 'hidden item #1', path: '/item/hidden' }] });
    expect(r.failures).toEqual([]);
    expect(r.serverErrors).toBe(1);
    expect(r.recovered).toBe(1);
    expect(healthLine(r)).toContain('1 request(s) got a proper answer on a later try');
  });

  it('reports a hidden address that keeps erroring as unchecked, after every retry', async () => {
    const counts = serve({ ...HOME, '/item/hidden': { status: 503 } });
    const r = await run({ must404: [{ label: 'hidden item #1', path: '/item/hidden' }] });
    expect(r.failures).toEqual(['hidden item #1: could not be checked (answered 503, 4 tries)']);
    expect(r.unchecked).toBe(1);
    expect(counts.get('/item/hidden')).toBe(4);
  });

  it('fails a hidden address that answers 200 at once, never trying it again', async () => {
    const counts = serve({ ...HOME, '/item/hidden': { status: 200, body: '<html>it</html>' } });
    const r = await run({ must404: [{ label: 'hidden item #1', path: '/item/hidden' }] });
    expect(r.failures).toEqual(['hidden item #1: answered 200, expected 404']);
    expect(r.unchecked).toBe(0);
    expect(counts.get('/item/hidden')).toBe(1);
  });

  it('a redirect is a failure too, never retried', async () => {
    const counts = serve({
      ...HOME,
      '/item/hidden': { status: 301, headers: { location: '/item/elsewhere' } },
    });
    const r = await run({ must404: [{ label: 'hidden item #1', path: '/item/hidden' }] });
    expect(r.failures).toEqual(['hidden item #1: answered 301, expected 404']);
    expect(counts.get('/item/hidden')).toBe(1);
  });

  it('a page that keeps erroring is unchecked; one that recovers is scanned and followed', async () => {
    serve({
      '/': { status: 200, body: '<html><a href="/broken">b</a><a href="/flaky">f</a></html>' },
      '/broken': { status: 500 },
      '/flaky': (n) =>
        n === 1 ? { status: 502 } : { status: 200, body: '<html><a href="/deeper">d</a></html>' },
      '/deeper': { status: 200, body: '<html>secret note</html>' },
    });
    const r = await run({ forbidden: [{ label: 'item note #1', value: 'secret note' }] });
    expect(r.failures).toContain('/broken: could not be checked (answered 500, 4 tries)');
    expect(r.failures).toContain('/deeper: contains item note #1');
    expect(r.unchecked).toBe(1);
  });

  it('tries a search again in a turn of its own (D-105: every try counts)', async () => {
    const counts = serve({
      ...HOME,
      '/search?q=iron': (n) =>
        n === 1 ? { status: 500 } : { status: 200, body: '<html>results</html>' },
    });
    const r = await run({ searches: ['iron'] });
    expect(r.failures).toEqual([]);
    expect(counts.get('/search?q=iron')).toBe(2);
    expect(r.recovered).toBe(1);
  });

  it('labels a hidden address by its label in retry lines, never its path', async () => {
    serve({ ...HOME, '/item/private-slug': (n) => (n < 3 ? { status: 500 } : { status: 404 }) });
    const lines: string[] = [];
    await run({
      must404: [{ label: 'hidden item #7', path: '/item/private-slug' }],
      log: (l) => lines.push(l),
    });
    expect(lines.filter((l) => l.startsWith('retrying'))).toEqual([
      'retrying [hidden item #7] (answered 500)',
      'retrying [hidden item #7] (answered 500)',
    ]);
    expect(lines.join('\n')).not.toContain('private-slug');
  });
});

describe('crawler: a differing 404 is compared with an unknown address at that moment (D-192)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('passes when the same route answers unknown addresses with the same page right then', async () => {
    const odd = '<html>Not found (lighter)</html>';
    const counts = serve({ ...HOME, '/embed/item/hidden': { status: 404, body: odd } });
    // Every unknown embed answers the same lighter page.
    vi.stubGlobal(
      'fetch',
      ((inner: typeof fetch) => async (input: URL | string) => {
        const url = new URL(String(input));
        if (url.pathname.startsWith('/embed/item/leak-suite-unknown-')) {
          return new Response(odd, { status: 404, headers: { 'content-type': 'text/html' } });
        }
        return inner(input);
      })(globalThis.fetch),
    );
    const r = await run({ must404: [{ label: 'hidden item #1', path: '/embed/item/hidden' }] });
    expect(r.failures).toEqual([]);
    expect(counts.get('/embed/item/hidden')).toBe(1);
  });

  it('passes when the page differed once (a not-found page that failed to render)', async () => {
    serve({
      ...HOME,
      '/item/hidden': (n) => (n === 1 ? { status: 404, body: '' } : { status: 404 }),
    });
    const r = await run({ must404: [{ label: 'hidden item #1', path: '/item/hidden' }] });
    expect(r.failures).toEqual([]);
  });

  it('fails when the hidden address keeps answering a different page than unknown ones', async () => {
    const counts = serve({
      ...HOME,
      '/item/hidden': { status: 404, body: '<html>Not found, but this one exists</html>' },
    });
    const r = await run({ must404: [{ label: 'hidden item #1', path: '/item/hidden' }] });
    expect(r.failures).toEqual([
      'hidden item #1: 404 body differs from an unknown address on the same route (4 tries)',
    ]);
    expect(r.unchecked).toBe(0);
    expect(counts.get('/item/hidden')).toBe(4);
  });

  it('builds the control on the same route', () => {
    expect(controlPathFor('/item/abc', 't1')).toBe('/item/leak-suite-unknown-t1');
    expect(controlPathFor('/item/abc/photo/1', 't1')).toBe('/item/leak-suite-unknown-t1/photo/1');
    expect(controlPathFor('/item/abc/similar', 't')).toBe('/item/leak-suite-unknown-t/similar');
    expect(controlPathFor('/embed/item/abc', 't')).toBe('/embed/item/leak-suite-unknown-t');
    expect(controlPathFor('/category/a', 't')).toBe('/category/leak-suite-unknown-t');
    expect(controlPathFor('/embed/category/a', 't')).toBe('/embed/category/leak-suite-unknown-t');
    expect(controlPathFor('/slideshow?in=a', 't')).toBe('/slideshow?in=leak-suite-unknown-t');
    expect(controlPathFor('/dashboard?range=all', 't')).toBe('/leak-suite-unknown-t');
  });
});

describe('crawler: tag lists shown another way are crawled once (D-192)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it("crawls every tag's own list and Grid, other views and sorts for the first tag only", async () => {
    const links = [
      '/?tag=a&amp;view=list',
      '/?tag=b&amp;view=list',
      '/?tag=a&amp;view=grid',
      '/?tag=b&amp;view=grid',
      '/?tag=a&amp;sort=oldest',
      '/?tag=c&amp;sort=oldest',
    ];
    const page = { status: 200, body: '<html>list</html>' };
    const counts = serve({
      '/': {
        status: 200,
        body: `<html>${links.map((l) => `<a href="${l}">x</a>`).join('')}</html>`,
      },
      '/?tag=a&view=list': page,
      '/?tag=b&view=list': page,
      '/?tag=a&view=grid': page,
      '/?tag=b&view=grid': page,
      '/?tag=a&sort=oldest': page,
      '/?tag=b': page,
      '/?tag=c': page,
    });
    const r = await run({});
    expect(r.failures).toEqual([]);
    const fetched = [...counts.keys()].filter((k) => k.startsWith('/?tag'));
    expect(fetched.sort()).toEqual(
      [
        '/?tag=a&view=list',
        '/?tag=a&view=grid',
        '/?tag=b&view=grid',
        '/?tag=a&sort=oldest',
        // b's List and c's oldest-first are crawled as their own lists instead.
        '/?tag=b',
        '/?tag=c',
      ].sort(),
    );
  });

  it('names the variant shapes', () => {
    const shape = (p: string) => tagVariantShape(new URL(p, 'http://x'));
    expect(shape('/?tag=a')).toBeNull();
    expect(shape('/?tag=a&view=grid')).toBeNull();
    expect(shape('/?tag=a&view=grid&page=2')).toBeNull();
    expect(shape('/?view=list')).toBeNull();
    expect(shape('/category/x?tag=a&view=list')).toBeNull();
    expect(shape('/?tag=a&view=list')).toBe('view=list');
    expect(shape('/?tag=b&view=feed')).toBe('view=feed');
    expect(shape('/?tag=a&sort=oldest&view=grid&page=3')).toBe('sort=oldest&view=grid');
  });
});

describe("sampling real data's must-404 checks (D-192)", () => {
  const items = (n: number, group: (i: number) => string, extra: Partial<Must404> = {}) =>
    Array.from({ length: n }, (_, i) =>
      ['', '/photo/1', '/similar'].map((tail) => ({
        label: `hidden item #${i + 1} (${tail})`,
        path: `/item/slug-${i + 1}${tail}`,
        pool: 'hidden item',
        unit: `hidden item #${i + 1}`,
        group: group(i),
        ...extra,
      })),
    ).flat();

  it('checks every kind, keeps units whole, and fills at random to the planned number', () => {
    // 200 items: 190 drafts, 9 private, 1 wishlist.
    const all = items(200, (i) =>
      i < 190 ? 'draft/owned' : i < 199 ? 'private/owned' : 'draft/wishlist',
    );
    const { chosen, report } = sampleMust404(all, SAMPLE_PLAN, seededRandom(1));
    const units = new Map<string, string[]>();
    for (const m of chosen)
      units.set(m.unit as string, [...(units.get(m.unit as string) ?? []), m.path]);
    expect(units.size).toBe(40);
    for (const paths of units.values()) expect(paths).toHaveLength(3);
    const groups = (g: string) => chosen.filter((m) => m.group === g).length / 3;
    expect(groups('draft/wishlist')).toBe(1);
    expect(groups('private/owned')).toBeGreaterThanOrEqual(3);
    expect(report).toEqual([{ pool: 'hidden item', units: 40, of: 200, groups: 3 }]);
    // Kept in the original order.
    expect(chosen.map((m) => all.indexOf(m))).toEqual(
      [...chosen.map((m) => all.indexOf(m))].sort((a, b) => a - b),
    );
  });

  it('is repeatable from its seed, and differs between seeds', () => {
    const all = items(300, () => 'draft/owned');
    const pick = (seed: number) =>
      sampleMust404(all, SAMPLE_PLAN, seededRandom(seed)).chosen.map((m) => m.path);
    expect(pick(42)).toEqual(pick(42));
    expect(pick(42)).not.toEqual(pick(43));
  });

  it('always checks unusual addresses, whole pools within the plan, and anything outside a pool', () => {
    const odd = items(1, () => 'draft/owned', { always: true }).map((m) => ({
      ...m,
      unit: 'odd',
      path: m.path.replace('slug-1', 'Slug_Ünusual'),
    }));
    const all: Must404[] = [
      ...items(100, () => 'draft/owned'),
      ...odd,
      { label: 'hidden category #1', path: '/category/x' },
      { label: 'master key #1', path: '/media/k1', pool: 'private-bucket file', group: 'master' },
      {
        label: 'document key #1',
        path: '/media/d1',
        pool: 'private-bucket file',
        group: 'document',
      },
    ];
    const { chosen } = sampleMust404(all, SAMPLE_PLAN, seededRandom(7));
    const paths = chosen.map((m) => m.path);
    for (const m of odd) expect(paths).toContain(m.path);
    expect(paths).toContain('/category/x');
    expect(paths).toContain('/media/k1');
    expect(paths).toContain('/media/d1');
  });

  it('gives each private-bucket kind at least one spot check', () => {
    const all: Must404[] = [
      ...Array.from({ length: 500 }, (_, i) => ({
        label: `master key #${i + 1}`,
        path: `/media/m${i}`,
        pool: 'private-bucket file',
        group: 'master',
      })),
      {
        label: 'captions key #1',
        path: '/media/c1',
        pool: 'private-bucket file',
        group: 'captions',
      },
    ];
    const { chosen } = sampleMust404(all, SAMPLE_PLAN, seededRandom(3));
    expect(chosen).toHaveLength(10);
    expect(chosen.map((m) => m.path)).toContain('/media/c1');
  });

  it('reads --full and --seed', () => {
    expect(sampleArgs(['node', 'x', '--full'])).toMatchObject({ full: true });
    expect(sampleArgs(['node', 'x', '--seed', '123'])).toEqual({ full: false, seed: 123 });
    expect(() => sampleArgs(['node', 'x', '--seed', 'abc'])).toThrow();
    expect(Number.isInteger(sampleArgs(['node', 'x']).seed)).toBe(true);
  });
});

describe('crawler: Train 8 limits (rates, and 429 means "later")', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('tries a page again after a 429 and checks it then', async () => {
    serve({
      '/': (n) => (n === 1 ? { status: 429 } : { status: 200, body: '<html>secret note</html>' }),
    });
    const r = await run({ forbidden: [{ label: 'item note #1', value: 'secret note' }] });
    expect(r.failures).toEqual(['/: contains item note #1']);
    expect(r.limited).toBe(1);
    expect(r.recovered).toBe(1);
    expect(healthLine(r)).toContain('1 "try again later" (429) answer(s)');
  });

  it('never passes a hidden address on a 429: still refused after the retries, it is unchecked', async () => {
    const counts = serve({ ...HOME, '/item/hidden': { status: 429 } });
    const r = await run({ must404: [{ label: 'hidden item #1', path: '/item/hidden' }] });
    expect(r.failures).toEqual(['hidden item #1: could not be checked (answered 429, 3 tries)']);
    expect(r.unchecked).toBe(1);
    expect(counts.get('/item/hidden')).toBe(3);
  });

  it('a 429 on a search is still a refusal, never tried again (D-105)', async () => {
    const counts = serve({ ...HOME, '/search?q=iron': { status: 429 } });
    const r = await run({ searches: ['iron'] });
    expect(r.failures).toEqual([
      '/search?q=iron: limited (429); is someone else on this address using search or Surprise me?',
    ]);
    expect(counts.get('/search?q=iron')).toBe(1);
  });

  it('spaces pages at the page rate and files only at the total rate', () => {
    const gates = { total: 0, pages: 0 };
    const rates = { totalPerSecond: 10, pagesPerSecond: 2 };
    // A page at 0 takes its turn; the next page must wait 500 ms.
    expect(takeRateTurn(gates, rates, true, 0)).toBe(0);
    expect(takeRateTurn(gates, rates, true, 50)).toBe(450);
    // A file only waits for the total rate (100 ms), not behind the page.
    expect(takeRateTurn(gates, rates, false, 50)).toBe(50);
    expect(takeRateTurn(gates, rates, false, 100)).toBe(0);
    expect(takeRateTurn(gates, rates, false, 150)).toBe(50);
    expect(takeRateTurn(gates, rates, false, 200)).toBe(0);
    // The waiting page gets its turn at 500, and nothing was booked ahead.
    expect(takeRateTurn(gates, rates, true, 499)).toBe(1);
    expect(takeRateTurn(gates, rates, true, 500)).toBe(0);
    expect(takeRateTurn(gates, rates, false, 520)).toBe(80);
    // Production's numbers: at most 108 pages and 720 requests a minute.
    const prod = { total: 0, pages: 0 };
    let pages = 0;
    let all = 0;
    for (let t = 0; t < 60_000; t++) {
      if (takeRateTurn(prod, PRODUCTION_RATES, true, t) === 0) pages++;
      if (takeRateTurn(prod, PRODUCTION_RATES, false, t) === 0) all++;
    }
    expect(pages).toBeLessThanOrEqual(108);
    expect(pages + all).toBeLessThanOrEqual(720);
  });
});
