/**
 * Guard (Train 8 lane D): the public app reads only through its request's
 * read session (`publicDb(Astro.locals)`, apps/public/src/lib/db.ts), never
 * the database binding directly, so with D1 read replication on nothing a
 * page reads is older than the change-counter value that keys its copies
 * (INV-1). The binding itself (`primaryDb()`) is for writes, from a fixed
 * list of files. A new file that needs the main database belongs on that
 * list only if it writes; say why next to it.
 */
import { describe, expect, it } from 'vitest';

const SOURCES = import.meta.glob('../../../apps/public/src/**/*.{ts,astro}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const rel = (path: string) => path.replace('../../../apps/public/src/', '');

/** May mention `env.DB`: the accessor itself, and the Worker entry (the pipeline's counter and counts). */
const BINDING_ALLOWED = new Set(['lib/db.ts', 'worker.ts']);

/** May call `primaryDb()` (the main database): write paths only. */
const PRIMARY_ALLOWED: Record<string, string> = {
  'pages/beacon.ts': 'view and visit counts (writes)',
  'pages/like.ts': 'likes: writes, and the like state, which is not public data',
  'pages/contact.astro': 'the contact form: stores the message, bursts, counts (writes)',
  'pages/search.astro': 'searches that found nothing are counted (a write)',
  'lib/visitor-limiter.ts': 'limit events (a write)',
  'lib/db.ts': 'defines it',
};

/** Comments out of the way, so a comment that mentions `env.DB` is fine. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('public app database access (lane D)', () => {
  it('finds the app sources', () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(30);
    expect(Object.keys(SOURCES).map(rel)).toContain('pages/item/[slug].astro');
  });

  it('no file reads the database binding directly, except the accessor and the Worker entry', () => {
    const offenders = Object.entries(SOURCES)
      .filter(([path]) => !BINDING_ALLOWED.has(rel(path)))
      .filter(([, source]) => {
        const c = code(source);
        // env.DB, env['DB'], const { DB } = env, and opening sessions by hand.
        return (
          /\benv\s*(\.|\?\.)\s*DB\b/.test(c) ||
          /\benv\s*\[\s*['"`]DB['"`]\s*\]/.test(c) ||
          /\{[^}]*\bDB\b[^}]*\}\s*=\s*env\b/.test(c) ||
          /\bwithSession\s*\(/.test(c)
        );
      })
      .map(([path]) => rel(path));
    expect(offenders).toEqual([]);
  });

  it('only the listed write paths use the main database', () => {
    const users = Object.entries(SOURCES)
      .filter(([, source]) => /\bprimaryDb\s*\(/.test(code(source)))
      .map(([path]) => rel(path))
      .sort();
    expect(users).toEqual(Object.keys(PRIMARY_ALLOWED).sort());
  });

  it('every page that reads public data takes the read session from its own request', () => {
    for (const [path, source] of Object.entries(SOURCES)) {
      const c = code(source);
      // Wherever the accessor is called, it is handed the request's locals.
      for (const m of c.matchAll(/\bpublicDb\s*\(([^)]*)\)/g)) {
        const arg = (m[1] ?? '').trim();
        if (rel(path) === 'lib/db.ts') continue;
        expect([rel(path), arg]).toEqual([rel(path), expect.stringMatching(/locals$/)]);
      }
    }
  });
});
