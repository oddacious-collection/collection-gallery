/**
 * Guard (Train 8 lane D): the public app reads only through its request's
 * read session (`publicDb(Astro.locals)`, apps/public/src/lib/db.ts), never
 * the database binding directly, so with D1 read replication on nothing a
 * page reads is older than the change-counter value that keys its copies
 * (INV-1). The binding itself (`primaryDb()`) is for writes, from a fixed
 * list of files. A new file that needs the main database belongs on that
 * list only if it writes; say why next to it.
 *
 * The checks read the raw source, comments included (no comment stripping to
 * fool with a `//` inside a string): a comment that names a forbidden thing
 * fails too, so reword it.
 */
import { describe, expect, it } from 'vitest';

const APP = import.meta.glob('../../../apps/public/src/**/*.{ts,astro}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const CORE = import.meta.glob('../src/public/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const rel = (path: string) =>
  path.replace('../../../apps/public/src/', 'app:').replace('../src/public/', 'core:');
const ALL = { ...APP, ...CORE };

/** May mention `env.DB`: the accessor itself, and the Worker entry (the pipeline's counter and counts). */
const BINDING_ALLOWED = new Set(['app:lib/db.ts', 'app:worker.ts']);

/** May name `withSession` at all: the counter read and the one place that opens read sessions. */
const SESSION_ALLOWED = new Set(['core:read-session.ts', 'core:public-version.ts']);

/** May call `primaryDb()` (the main database): write paths only. */
const PRIMARY_ALLOWED: Record<string, string> = {
  'app:pages/beacon.ts': 'view and visit counts (writes)',
  'app:pages/like.ts': 'likes: writes, and the like state, which is not public data',
  'app:pages/contact.astro': 'the contact form: stores the message, bursts, counts (writes)',
  'app:pages/search.astro': 'searches that found nothing are counted (a write)',
  'app:lib/visitor-limiter.ts': 'limit events (a write)',
  'app:lib/db.ts': 'defines it',
};

const offenders = (sources: Record<string, string>, bad: (source: string) => boolean) =>
  Object.entries(sources)
    .filter(([, source]) => bad(source))
    .map(([path]) => rel(path))
    .sort();

describe('public database access (lane D)', () => {
  it('finds the sources', () => {
    expect(Object.keys(APP).length).toBeGreaterThan(30);
    expect(Object.keys(APP).map(rel)).toContain('app:pages/item/[slug].astro');
    expect(Object.keys(CORE).map(rel)).toContain('core:read-session.ts');
  });

  it('no app file reads the database binding directly, except the accessor and the Worker entry', () => {
    const app = Object.fromEntries(
      Object.entries(APP).filter(([path]) => !BINDING_ALLOWED.has(rel(path))),
    );
    // env.DB, env?.DB, env['DB'], and `x.env.DB` through a namespace import.
    expect(
      offenders(
        app,
        (s) =>
          /\benv\s*(\.|\?\.)\s*DB\b/.test(s) || /\benv\s*(\?\.)?\s*\[\s*['"`]DB['"`]\s*\]/.test(s),
      ),
    ).toEqual([]);
  });

  it('no app file renames `env` (an alias would hide env.DB from the check above)', () => {
    const app = Object.fromEntries(
      Object.entries(APP).filter(([path]) => !BINDING_ALLOWED.has(rel(path))),
    );
    expect(
      offenders(
        app,
        (s) =>
          // import { env as cfEnv } from 'cloudflare:workers'
          /\benv\s+as\s+[\w$]+/.test(s) ||
          // const e = env;  const { DB } = env;  f(env)
          /=\s*env\s*(;|,|\)|$)/m.test(s) ||
          /\(\s*env\s*\)/.test(s) ||
          // import * as cf from 'cloudflare:workers'
          /import\s*\*\s*as\s+[\w$]+\s+from\s+['"]cloudflare:workers['"]/.test(s),
      ),
    ).toEqual([]);
  });

  it('only the read-session module and the counter name withSession; nothing asks for an unconstrained session', () => {
    const others = Object.fromEntries(
      Object.entries(ALL).filter(([path]) => !SESSION_ALLOWED.has(rel(path))),
    );
    // The bare token: also catches db['withSession'](...).
    expect(offenders(others, (s) => /withSession/.test(s))).toEqual([]);
    // A session that may start on any copy, however old: never, anywhere.
    expect(offenders(ALL, (s) => /first-unconstrained/.test(s))).toEqual([]);
  });

  it('only the listed write paths use the main database', () => {
    expect(offenders(APP, (s) => /\bprimaryDb\b/.test(s))).toEqual(
      Object.keys(PRIMARY_ALLOWED).sort(),
    );
  });

  it('every call of the accessor is handed the request locals', () => {
    for (const [path, source] of Object.entries(APP)) {
      if (rel(path) === 'app:lib/db.ts') continue;
      for (const m of source.matchAll(/\bpublicDb\s*\(([^)]*)\)/g)) {
        expect([rel(path), (m[1] ?? '').trim()]).toEqual([
          rel(path),
          expect.stringMatching(/locals$/),
        ]);
      }
    }
  });
});
