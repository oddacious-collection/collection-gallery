/**
 * Guard (D-206, INV-1): the date an item was first posted elsewhere
 * (`original_posted_at`) is admin-only. Public code may read only its year,
 * through one fixed expression (the credit line's © year). The check reads
 * the raw source of the public app and the core public layer, comments
 * included: a comment naming the column outside that expression fails too.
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
const ALL = { ...APP, ...CORE };

/** The one allowed use: four characters, the year. */
const YEAR_ONLY = 'substr(coalesce(items.original_posted_at, items.posted_at), 1, 4)';

describe('public code reads only the year of original_posted_at (D-206)', () => {
  it('sees the public source files', () => {
    expect(Object.keys(APP).length).toBeGreaterThan(10);
    expect(Object.keys(CORE).length).toBeGreaterThan(5);
  });

  it('names the column only inside the year-only expression, once', () => {
    const uses: string[] = [];
    for (const [path, src] of Object.entries(ALL)) {
      const all = src.split('original_posted_at').length - 1;
      const allowed = src.split(YEAR_ONLY).length - 1;
      if (all !== allowed) uses.push(`${path}: ${all - allowed} other mention(s)`);
      for (let i = 0; i < allowed; i++) uses.push(`${path}: year only`);
    }
    expect(uses).toEqual(['../src/public/catalog.ts: year only']);
  });

  it('never uses the Drizzle field (which would select the full date)', () => {
    const offenders = Object.entries(ALL)
      .filter(([, src]) => src.includes('originalPostedAt'))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
