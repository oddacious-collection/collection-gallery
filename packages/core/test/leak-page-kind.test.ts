/**
 * The leak crawl's per-kind page counts (D-180): address shapes only, never
 * a slug or a query value, so the log says where the pages came from without
 * printing them.
 */
import { describe, expect, it } from 'vitest';
import { kindsLine, pageKind } from '../../../tests/leak/crawl.ts';

describe('pageKind', () => {
  it('keeps the first segment and hides slugs', () => {
    expect(pageKind('/item/ammonite')).toBe('/item/*');
    expect(pageKind('/category/fossils/ammonites')).toBe('/category/*');
    expect(pageKind('/')).toBe('/');
    expect(pageKind('/collections')).toBe('/collections');
  });

  it('keeps a known tail after a slug', () => {
    expect(pageKind('/item/ammonite/similar')).toBe('/item/*/similar');
    expect(pageKind('/item/ammonite/similar?offset=6')).toBe('/item/*/similar?offset');
  });

  it('lists query names sorted, never their values', () => {
    expect(pageKind('/?sort=oldest&offset=5')).toBe('/?offset&sort');
    expect(pageKind('/search?q=secret+words&q=more')).toBe('/search?q');
    expect(pageKind('/search?q=secret')).not.toContain('secret');
  });
});

describe('kindsLine', () => {
  it('shows the commonest 15, then a count', () => {
    const kinds: [string, number][] = Array.from({ length: 17 }, (_, i) => [`/k${i}`, 17 - i]);
    const line = kindsLine(kinds);
    expect(line.startsWith('/k0 17, /k1 16')).toBe(true);
    expect(line.endsWith('2 more kinds')).toBe(true);
    expect(kindsLine([])).toBe('none');
  });
});
