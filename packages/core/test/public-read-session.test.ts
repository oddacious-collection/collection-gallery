/**
 * D1 read replication (Train 8 lane D; read-session.ts, public-version.ts).
 *
 * INV-1 with replicas: nothing a public answer (or a copy of one) is built
 * from may be older than the change-counter value that keys it. So:
 * - the counter is read in a `'first-primary'` session and the stamp carries
 *   that session's bookmark (also through the data centre copy);
 * - every public read of one request (page data, feed fragments, photo
 *   verdicts, memory refills, 404 lookups) goes to ONE session started from
 *   that bookmark; no usable bookmark: `'first-primary'`;
 * - a memory copy is kept only if its read can't be older than the value it
 *   is kept under.
 * A fake D1 records which session each query went to; the queries themselves
 * run on the real local database.
 */
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomKey } from '../src/ids.ts';
import {
  createPublicPipeline,
  getPublicItemBySlug,
  getPublicItemDetail,
  getPublicSettings,
  listContextCards,
  listContextItems,
  listPublicCategories,
  listPublicFilterFields,
  listPublicTags,
  servePublicMedia,
} from '../src/public/index.ts';
import {
  PUBLIC_VERSION_STALE_MS,
  currentPublicVersion,
  knownPublicVersion,
  resetPublicVersionForTests,
  type PublicVersionStamp,
} from '../src/public/public-version.ts';
import {
  bindPublicReads,
  drizzleRead,
  openPublicReads,
  publicReadStamp,
  publicReadsFor,
  readsAtLeast,
  type PublicReadDb,
} from '../src/public/read-session.ts';
import {
  forgetSiteMemoryForTests,
  loadPublicItemSlugs,
  remembered,
  rememberedOnly,
  useVersionSourceForTests,
} from '../src/public/site-memory.ts';
import { loadAllItems } from '../../../apps/public/src/lib/all-items.ts';
import { siteInfo } from '../../../apps/public/src/lib/site.ts';
import { PUBLIC_ORIGIN, publicEnv } from './helpers.ts';

/** What the fake's counter session hands out as its bookmark. */
const BOOKMARK = '0000001a-00000002-00004e1e-c0ffee';

interface Logged {
  /** `primary`, or `session:<constraint or bookmark>`. */
  via: string;
  sql: string;
}

/**
 * A D1 binding that records where each query went. Queries run on the real
 * local database; a session's `getBookmark()` gives `bookmark` once it was
 * opened `'first-primary'` (null: a database that gives none).
 */
function recordingDb(
  bookmark: string | null = BOOKMARK,
  options: { failFirstSession?: boolean } = {},
) {
  const log: Logged[] = [];
  /** Every session opened, by constraint or bookmark. */
  const opened: string[] = [];
  const real = env.DB;
  const handle = (via: string): PublicReadDb => ({
    prepare(query: string) {
      log.push({ via, sql: query });
      return real.prepare(query);
    },
    batch<T = unknown>(statements: D1PreparedStatement[]) {
      log.push({ via, sql: `batch of ${statements.length}` });
      return real.batch<T>(statements);
    },
  });
  const refuse = (): never => {
    throw new Error('not in this fake');
  };
  const db: D1Database = {
    ...handle('primary'),
    exec: refuse,
    dump: refuse,
    withSession(constraint) {
      const c = constraint ?? 'first-unconstrained';
      opened.push(c);
      const session = handle(`session:${c}`);
      if (options.failFirstSession && opened.length === 1) {
        session.prepare = () => {
          log.push({ via: 'failed', sql: 'public_version' });
          throw new Error('D1 DB is overloaded');
        };
      }
      return { ...session, getBookmark: () => (c === 'first-primary' ? bookmark : c) };
    },
  };
  return { db, log, opened };
}

const isCounter = (q: Logged) => q.sql.includes('public_version');

/**
 * What a page render does (the reads of the home page, the item page and its
 * 404 lookup, a feed fragment, a photo's verdict, the site settings), through
 * the accessor the Astro app uses: `Astro.locals.cfContext` is the request's
 * ExecutionContext.
 */
async function renderLikeAPage(ctx: ExecutionContext): Promise<Response> {
  const locals = { cfContext: ctx };
  const db = publicReadsFor(locals, env.DB);
  // Every call for the request hands out the very same session.
  expect(publicReadsFor(locals, env.DB)).toBe(db);
  await loadAllItems(new URL(`${PUBLIC_ORIGIN}/?view=grid`), locals);
  await siteInfo(locals);
  await Promise.all([
    getPublicItemDetail(db, 'no-such-item'),
    getPublicItemBySlug(db, 'no-such-item'),
    listContextItems(db, { kind: 'all' }, 0, 2),
    listContextCards(db, { kind: 'all' }, 0, 3),
    listPublicCategories(db),
    listPublicTags(db),
    listPublicFilterFields(db),
    getPublicSettings(db),
    loadPublicItemSlugs(db),
    servePublicMedia(db, env.MEDIA_PUBLIC, randomKey(), new Request(`${PUBLIC_ORIGIN}/media/x`)),
  ]);
  return new Response('ok');
}

beforeEach(() => {
  resetPublicVersionForTests();
  forgetSiteMemoryForTests();
});
afterEach(() => {
  useVersionSourceForTests(null);
  forgetSiteMemoryForTests();
});

describe('one read session per request, from the counter bookmark', () => {
  it('the counter is read first-primary; every read of the render uses its bookmark', async () => {
    const { db, log } = recordingDb();
    const pipeline = createPublicPipeline(
      async (_req, _env, ctx) => {
        log.push({ via: 'mark', sql: 'render starts' });
        return renderLikeAPage(ctx);
      },
      { publicVersion: () => ({ db }), cache: () => null },
    );
    const res = await pipeline(
      new Request(`${PUBLIC_ORIGIN}/`),
      publicEnv(),
      createExecutionContext(),
    );
    expect(res.status).toBe(200);
    expect(knownPublicVersion()?.bookmark).toBe(BOOKMARK);

    const start = log.findIndex((q) => q.via === 'mark');
    const before = log.slice(0, start);
    const render = log.slice(start + 1);
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((q) => isCounter(q) && q.via === 'session:first-primary')).toBe(true);
    // Enough reads to mean something: lists, details, memory refills, the verdict.
    expect(render.length).toBeGreaterThan(10);
    expect(render.filter((q) => q.via !== `session:${BOOKMARK}`)).toEqual([]);
    // The memory refills (categories, tags, settings, item addresses) were among them.
    expect(render.some((q) => q.sql.includes('category_closure'))).toBe(true);
    expect(render.some((q) => /from\s+"?settings"?/i.test(q.sql))).toBe(true);
    // And the photo verdict.
    expect(render.some((q) => q.sql.includes('media_variants'))).toBe(true);
  });

  it('a counter read without a bookmark: the request reads first-primary', async () => {
    const { db, log } = recordingDb(null);
    const pipeline = createPublicPipeline(
      async (_req, _env, ctx) => {
        log.length = 0;
        return renderLikeAPage(ctx);
      },
      { publicVersion: () => ({ db }), cache: () => null },
    );
    await pipeline(new Request(`${PUBLIC_ORIGIN}/`), publicEnv(), createExecutionContext());
    expect(knownPublicVersion()).not.toBeNull();
    expect(knownPublicVersion()?.bookmark).toBeUndefined();
    expect(log.length).toBeGreaterThan(10);
    expect(log.filter((q) => q.via !== 'session:first-primary')).toEqual([]);
  });

  it('a counter that never confirmed: the request reads first-primary', async () => {
    // The counter query (the first session opened) fails; page reads still go somewhere safe.
    const { db: failing, log } = recordingDb(BOOKMARK, { failFirstSession: true });
    let stampSeen: PublicVersionStamp | null = null;
    const pipeline = createPublicPipeline(
      async (_req, _env, ctx) => {
        stampSeen = knownPublicVersion();
        log.length = 0;
        // Not the home page (it needs the counter when caching is on); any read.
        const reads = publicReadsFor({ cfContext: ctx }, env.DB);
        await listContextCards(reads, { kind: 'all' }, 0, 3);
        return new Response('ok');
      },
      { publicVersion: () => ({ db: failing }), cache: () => null },
    );
    await pipeline(new Request(`${PUBLIC_ORIGIN}/`), publicEnv(), createExecutionContext());
    expect(stampSeen).toBeNull();
    expect(log.length).toBeGreaterThan(0);
    expect(log.filter((q) => q.via !== 'session:first-primary')).toEqual([]);
  });

  it('a stamp 60 s old or more: its bookmark is not used', () => {
    const { db, log } = recordingDb();
    const stamp = { value: '7', confirmedAt: 1_000, bookmark: BOOKMARK };
    void openPublicReads(db, stamp, 1_000 + PUBLIC_VERSION_STALE_MS - 1).prepare('SELECT 1');
    void openPublicReads(db, stamp, 1_000 + PUBLIC_VERSION_STALE_MS).prepare('SELECT 1');
    expect(log.map((q) => q.via)).toEqual([`session:${BOOKMARK}`, 'session:first-primary']);
  });

  it('a session is opened only when the request reads (a cache hit opens none)', async () => {
    const { db, opened } = recordingDb();
    const ctx = createExecutionContext();
    bindPublicReads(ctx, db, { value: '1', confirmedAt: Date.now(), bookmark: BOOKMARK });
    expect(opened).toEqual([]);
    publicReadsFor({ cfContext: ctx }, env.DB);
    publicReadsFor({ cfContext: ctx }, env.DB);
    expect(opened).toEqual([BOOKMARK]);
  });

  it('without the pipeline (no binding for the request): the main database', () => {
    expect(publicReadsFor({ cfContext: createExecutionContext() }, env.DB)).toBe(env.DB);
    expect(publicReadsFor({}, env.DB)).toBe(env.DB);
    expect(publicReadsFor(undefined, env.DB)).toBe(env.DB);
  });

  it('copies the app keys itself (photo verdicts) use the stamp the session was opened under', () => {
    const { db } = recordingDb();
    const ctx = createExecutionContext();
    const older = { value: '1', confirmedAt: Date.now(), bookmark: BOOKMARK };
    const newer = { value: '2', confirmedAt: Date.now() };
    bindPublicReads(ctx, db, older);
    // Another request confirmed a newer value meanwhile: not this request's key.
    expect(publicReadStamp({ cfContext: ctx }, () => newer)).toBe(older);
    // Without the pipeline (reads go to the main database): the isolate's stamp.
    expect(publicReadStamp({}, () => newer)).toBe(newer);
  });

  it('two requests never share a session', () => {
    const { db } = recordingDb();
    const a = createExecutionContext();
    const b = createExecutionContext();
    const stamp = { value: '1', confirmedAt: Date.now(), bookmark: BOOKMARK };
    bindPublicReads(a, db, stamp);
    bindPublicReads(b, db, stamp);
    expect(publicReadsFor({ cfContext: a }, env.DB)).not.toBe(
      publicReadsFor({ cfContext: b }, env.DB),
    );
  });
});

describe('the bookmark travels with the counter', () => {
  function memoryCache() {
    const store = new Map<string, Response>();
    const cache = {
      async match(req: Request) {
        return store.get(req.url)?.clone();
      },
      async put(req: Request, res: Response) {
        store.set(req.url, res.clone());
      },
      async delete(req: Request) {
        return store.delete(req.url);
      },
    } as unknown as Cache;
    return { cache, store };
  }
  const pending: Promise<unknown>[] = [];
  const waitUntil = (p: Promise<unknown>) => void pending.push(p);

  it('the data centre copy carries it, and a copy without one (older code) still counts', async () => {
    const { db } = recordingDb();
    const { cache, store } = memoryCache();
    let clock = 5_000_000;
    const now = () => clock;
    const first = await currentPublicVersion({ db, cache, waitUntil, now });
    await Promise.all(pending.splice(0));
    expect(first?.bookmark).toBe(BOOKMARK);
    const [copy] = [...store.values()];
    expect(copy?.headers.get('x-cg-bookmark')).toBe(BOOKMARK);

    // Another isolate in the same data centre: takes value and bookmark from the copy.
    resetPublicVersionForTests();
    clock += 1_000;
    const { db: unused, log } = recordingDb();
    const second = await currentPublicVersion({ db: unused, cache, waitUntil, now });
    expect(log).toEqual([]);
    expect(second).toEqual(first);

    // A copy without the header (written before this change): value only.
    const [key] = [...store.keys()];
    const headers = new Headers(copy?.headers);
    headers.delete('x-cg-bookmark');
    store.set(key as string, new Response(first?.value, { headers }));
    resetPublicVersionForTests();
    const third = await currentPublicVersion({ db: unused, cache, waitUntil, now });
    expect(third?.value).toBe(first?.value);
    expect(third?.bookmark).toBeUndefined();

    // A malformed bookmark is never handed to withSession.
    headers.set('x-cg-bookmark', 'not a bookmark; drop table');
    store.set(key as string, new Response(first?.value, { headers }));
    resetPublicVersionForTests();
    expect((await currentPublicVersion({ db: unused, cache, waitUntil, now }))?.bookmark).toBe(
      undefined,
    );
  });

  it('the real local database: first-primary session for the counter, reads still work', async () => {
    const stamp = await currentPublicVersion({ db: env.DB, cache: null, waitUntil });
    expect(stamp).not.toBeNull();
    const reads = openPublicReads(env.DB, stamp);
    expect(reads).not.toBe(env.DB);
    await expect(listPublicCategories(reads)).resolves.toBeInstanceOf(Array);
  });
});

describe('memory copies and read sessions (I-1 with replicas)', () => {
  const clock = { version: '1', confirmedAt: 0 };
  beforeEach(() => {
    clock.version = '1';
    clock.confirmedAt = Date.now();
    useVersionSourceForTests({
      known: () => ({ value: clock.version, confirmedAt: clock.confirmedAt }),
      now: () => Date.now(),
    });
  });

  it('a read through a session opened under the current value is kept', async () => {
    const { db } = recordingDb();
    const reads = openPublicReads(db, { value: '1', confirmedAt: Date.now(), bookmark: BOOKMARK });
    await remembered('tags', reads, async () => ['a']);
    expect(rememberedOnly('tags')).toEqual(['a']);
  });

  it('a session opened under an older value: used once, never kept under the newer one', async () => {
    const { db } = recordingDb();
    // This request's session came from value 1's bookmark; meanwhile another
    // request confirmed value 2. A replica might still be at value 1.
    const reads = openPublicReads(db, { value: '1', confirmedAt: Date.now(), bookmark: BOOKMARK });
    clock.version = '2';
    expect(await remembered('tags', reads, async () => ['maybe old'])).toEqual(['maybe old']);
    expect(rememberedOnly('tags')).toBeUndefined();
    expect(readsAtLeast(reads, { value: '2', confirmedAt: Date.now() })).toBe(false);
  });

  it('the database binding itself (the main database) may always be kept', async () => {
    await remembered('tags', env.DB, async () => ['b']);
    expect(rememberedOnly('tags')).toEqual(['b']);
  });

  it('a session this code did not open is never trusted for memory', () => {
    const session = env.DB.withSession('first-unconstrained');
    expect(readsAtLeast(session, { value: '1', confirmedAt: Date.now() })).toBe(false);
  });

  it('a session opened without a usable stamp is never trusted for memory', () => {
    const reads = openPublicReads(env.DB, null);
    expect(readsAtLeast(reads, { value: '1', confirmedAt: Date.now() })).toBe(false);
  });
});

describe('Drizzle over a read session', () => {
  it('uses only prepare and batch (a session has nothing else)', async () => {
    const session = env.DB.withSession('first-primary');
    const touched = new Set<string>();
    const strict = new Proxy(
      {},
      {
        get(_t, prop) {
          touched.add(String(prop));
          if (prop === 'prepare') return (q: string) => session.prepare(q);
          if (prop === 'batch') return (s: D1PreparedStatement[]) => session.batch(s);
          if (prop === 'getBookmark') return () => session.getBookmark();
          return undefined;
        },
      },
    ) as PublicReadDb;
    const db = drizzleRead(strict);
    await db.all('SELECT 1 AS one');
    await db.batch([db.run('SELECT 1'), db.run('SELECT 2')]);
    await listPublicCategories(strict);
    await getPublicSettings(strict);
    // Only the session's own members were ever asked for (`then`: awaiting a
    // value looks for it; `getBookmark`/`withSession`: telling a session
    // from a binding). Never `exec` or `dump`.
    const allowed = new Set(['batch', 'getBookmark', 'prepare', 'then', 'withSession']);
    expect([...touched].filter((p) => !allowed.has(p))).toEqual([]);
    expect(touched.has('prepare') && touched.has('batch')).toBe(true);
  });

  it('the adapter refuses what a session cannot do', () => {
    const session = env.DB.withSession('first-primary');
    const client = drizzleRead(session).$client;
    expect(() => client.exec('SELECT 1')).toThrow(/not available/);
    expect(() => client.withSession()).toThrow(/not available/);
  });
});
