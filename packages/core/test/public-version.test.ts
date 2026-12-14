/** The public change counter as an isolate sees it (I-1, public-version.ts). */
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PUBLIC_VERSION_STALE_MS,
  currentPublicVersion,
  knownPublicVersion,
  resetPublicVersionForTests,
  stampUsable,
} from '../src/public/public-version.ts';
import { createPublicPipeline } from '../src/public/index.ts';
import { PUBLIC_ORIGIN, publicEnv } from './helpers.ts';

/** A Cache API stand-in (a Map), counting calls. */
function memoryCache() {
  const store = new Map<string, Response>();
  const calls = { match: 0, put: 0 };
  const cache = {
    async match(req: Request) {
      calls.match++;
      return store.get(req.url)?.clone();
    },
    async put(req: Request, res: Response) {
      calls.put++;
      store.set(req.url, res.clone());
    },
    async delete(req: Request) {
      return store.delete(req.url);
    },
  } as unknown as Cache;
  return { cache, store, calls };
}

/** A D1 stand-in answering the counter query, counting calls. */
function fakeDb(answer: () => unknown) {
  const calls = { first: 0 };
  const db = {
    prepare: () => ({
      first: async () => {
        calls.first++;
        return answer();
      },
    }),
  } as unknown as D1Database;
  return { db, calls };
}

async function realVersion(): Promise<string> {
  const row = await env.DB.prepare('SELECT version FROM public_version WHERE id = 1').first<{
    version: number;
  }>();
  return String(row?.version);
}

let clock = 1_000_000;
const now = () => clock;
const pending: Promise<unknown>[] = [];
const waitUntil = (p: Promise<unknown>) => {
  pending.push(p);
};
const settle = () => Promise.all(pending.splice(0));

beforeEach(() => {
  resetPublicVersionForTests();
  clock = 1_000_000;
});

describe('currentPublicVersion', () => {
  it('reads the real counter from the database (migration 0026)', async () => {
    const stamp = await currentPublicVersion({ db: env.DB, cache: null, waitUntil, now });
    // With the bookmark of the 'first-primary' session it was read in (lane D).
    expect(stamp).toEqual({
      value: await realVersion(),
      confirmedAt: clock,
      bookmark: expect.stringMatching(/^[0-9a-f-]+$/) as unknown as string,
    });
    expect(knownPublicVersion()).toEqual(stamp);
  });

  it('is null before the first confirmation, and stays null if that fails', async () => {
    expect(knownPublicVersion()).toBeNull();
    const { db } = fakeDb(() => {
      throw new Error('D1 DB is overloaded');
    });
    await expect(currentPublicVersion({ db, cache: null, waitUntil, now })).resolves.toBeNull();
    expect(knownPublicVersion()).toBeNull();
  });

  it('asks at most every 2 s per isolate', async () => {
    const { db, calls } = fakeDb(() => ({ version: 5 }));
    await currentPublicVersion({ db, cache: null, waitUntil, now });
    clock += 1_999;
    await currentPublicVersion({ db, cache: null, waitUntil, now });
    expect(calls.first).toBe(1);
    clock += 1;
    await currentPublicVersion({ db, cache: null, waitUntil, now });
    expect(calls.first).toBe(2);
  });

  it('one read in flight: concurrent requests share it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { db, calls } = fakeDb(async () => {
      await gate;
      return { version: 7 };
    });
    const all = Array.from({ length: 20 }, () =>
      currentPublicVersion({ db, cache: null, waitUntil, now }),
    );
    release();
    const stamps = await Promise.all(all);
    expect(calls.first).toBe(1);
    for (const s of stamps) expect(s?.value).toBe('7');
  });

  it('never throws: on failure it returns the last stamp, unchanged, which then ages', async () => {
    let fail = false;
    const { db } = fakeDb(() => {
      if (fail) throw new Error('D1 DB is overloaded');
      return { version: 9 };
    });
    const first = await currentPublicVersion({ db, cache: null, waitUntil, now });
    fail = true;
    clock += 30_000;
    const again = await currentPublicVersion({ db, cache: null, waitUntil, now });
    expect(again).toEqual(first);
    expect(stampUsable(again, clock)).toBe(true);
    clock = (first?.confirmedAt ?? 0) + PUBLIC_VERSION_STALE_MS;
    const late = await currentPublicVersion({ db, cache: null, waitUntil, now });
    expect(late).toEqual(first);
    // 60 s after the last confirmation: nothing may be served on it.
    expect(stampUsable(late, clock)).toBe(false);
  });

  it('a missing row or a junk value confirms nothing', async () => {
    for (const answer of [null, { version: null }, { version: 'abc' }]) {
      resetPublicVersionForTests();
      const { db } = fakeDb(() => answer);
      expect(await currentPublicVersion({ db, cache: null, waitUntil, now })).toBeNull();
    }
  });

  it('shares the value through the data centre copy for up to 10 s, keeping its confirmation time', async () => {
    const { cache, store, calls } = memoryCache();
    const a = fakeDb(() => ({ version: 11 }));
    await currentPublicVersion({ db: a.db, cache, waitUntil, now, origin: PUBLIC_ORIGIN });
    await settle();
    expect(calls.put).toBe(1);
    // The copy lives on the site's own origin, under a path no page uses.
    expect([...store.keys()]).toEqual([`${PUBLIC_ORIGIN}/.cg-cache/public-version`]);

    // Another isolate, 4 s later: the copy, with the first read's time.
    resetPublicVersionForTests();
    const confirmed = clock;
    clock += 4_000;
    const b = fakeDb(() => ({ version: 12 }));
    const s = await currentPublicVersion({
      db: b.db,
      cache,
      waitUntil,
      now,
      origin: PUBLIC_ORIGIN,
    });
    expect(s).toEqual({ value: '11', confirmedAt: confirmed });
    expect(b.calls.first).toBe(0);

    // Past 10 s since the copy was read: back to the database.
    resetPublicVersionForTests();
    clock = confirmed + 10_001;
    const c = await currentPublicVersion({
      db: b.db,
      cache,
      waitUntil,
      now,
      origin: PUBLIC_ORIGIN,
    });
    expect(c).toEqual({ value: '12', confirmedAt: clock });
    expect(b.calls.first).toBe(1);
  });

  it('never goes back to an older data centre copy than its own reading', async () => {
    const { cache } = memoryCache();
    const old = fakeDb(() => ({ version: 20 }));
    await currentPublicVersion({ db: old.db, cache, waitUntil, now });
    await settle();
    // This isolate reads the database itself (cache off) and sees 21.
    resetPublicVersionForTests();
    clock += 1_000;
    const fresh = fakeDb(() => ({ version: 21 }));
    await currentPublicVersion({ db: fresh.db, cache: null, waitUntil, now });
    // Next ask finds the older copy (20, read 3 s ago): it keeps 21.
    clock += 2_000;
    const s = await currentPublicVersion({ db: fresh.db, cache, waitUntil, now });
    expect(s?.value).toBe('21');
  });

  it('ignores a data centre copy that claims a time in the future or is malformed', async () => {
    const { cache, store } = memoryCache();
    const key = `${PUBLIC_ORIGIN}/.cg-cache/public-version`;
    const { db, calls } = fakeDb(() => ({ version: 30 }));
    for (const [body, at] of [
      ['31', String(clock + 60_000)],
      ['not a number', String(clock)],
      ['32', 'x'],
    ] as const) {
      resetPublicVersionForTests();
      store.set(key, new Response(body, { headers: { 'x-cg-confirmed-at': at } }));
      const s = await currentPublicVersion({ db, cache, waitUntil, now, origin: PUBLIC_ORIGIN });
      expect(s?.value).toBe('30');
    }
    expect(calls.first).toBe(3);
  });

  it('a throwing cache falls back to the database', async () => {
    const cache = {
      match: vi.fn(async () => {
        throw new Error('cache down');
      }),
      put: vi.fn(async () => {
        throw new Error('cache down');
      }),
    } as unknown as Cache;
    const { db } = fakeDb(() => ({ version: 40 }));
    const s = await currentPublicVersion({ db, cache, waitUntil, now });
    await settle();
    expect(s?.value).toBe('40');
  });

  it('sees a change made through a trigger after the next check', async () => {
    const deps = { db: env.DB, cache: null, waitUntil, now };
    const before = await currentPublicVersion(deps);
    const t = new Date().toISOString();
    await env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .bind(`pv-test-${clock}`, 'x', t)
      .run();
    clock += 2_000;
    const after = await currentPublicVersion(deps);
    expect(after?.value).not.toBe(before?.value);
    expect(BigInt(after?.value ?? 0) > BigInt(before?.value ?? 0)).toBe(true);
  });
});

describe('stampUsable', () => {
  it('only under 60 s since confirmation, and never from the future', () => {
    expect(stampUsable(null, 0)).toBe(false);
    expect(stampUsable({ value: '1', confirmedAt: 0 }, 59_999)).toBe(true);
    expect(stampUsable({ value: '1', confirmedAt: 0 }, 60_000)).toBe(false);
    expect(stampUsable({ value: '1', confirmedAt: 10_000 }, 0)).toBe(false);
  });
});

describe('the pipeline confirms the counter before routing (I-1)', () => {
  it('the app already sees a fresh stamp', async () => {
    let seen: ReturnType<typeof knownPublicVersion> = null;
    const pipeline = createPublicPipeline(
      async () => {
        seen = knownPublicVersion();
        return new Response('ok');
      },
      { publicVersion: () => ({ db: env.DB }), cache: () => null },
    );
    const res = await pipeline(
      new Request(`${PUBLIC_ORIGIN}/`),
      publicEnv(),
      createExecutionContext(),
    );
    expect(res.status).toBe(200);
    expect(seen).not.toBeNull();
    expect((seen as { value: string } | null)?.value).toBe(await realVersion());
  });

  it('a failing database never breaks the request here', async () => {
    const { db } = fakeDb(() => {
      throw new Error('D1 DB is overloaded');
    });
    const pipeline = createPublicPipeline(async () => new Response('ok'), {
      publicVersion: () => ({ db }),
      cache: () => null,
    });
    const res = await pipeline(
      new Request(`${PUBLIC_ORIGIN}/`),
      publicEnv(),
      createExecutionContext(),
    );
    expect(res.status).toBe(200);
    expect(knownPublicVersion()).toBeNull();
  });
});
