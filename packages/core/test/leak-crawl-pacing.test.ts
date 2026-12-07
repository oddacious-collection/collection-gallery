/**
 * The leak crawler paces every request the Worker may count against a
 * per-visitor limit (D-105), so it is never refused. Since R-14, search
 * words in item, feed and slideshow addresses count as searches too.
 */
import { describe, expect, it } from 'vitest';
import { limitedActionOf } from '../../../tests/leak/crawl.ts';

const BASE = 'http://localhost:4321';

describe('crawler pacing (D-105, R-14)', () => {
  it('paces Surprise me and every page that runs a search from its address', () => {
    expect(limitedActionOf('/shuffle', BASE)).toBe('shuffle');
    expect(limitedActionOf('/shuffle/leaktest?q=iron&n=3', BASE)).toBe('shuffle');
    for (const path of [
      '/search?q=iron',
      '/search?q=iron&page=2&view=list',
      '/item/gibeon-iron-meteorite?q=iron',
      '/item/gibeon-iron-meteorite?in=meteorites&q=iron',
      '/feed?q=iron&offset=0&limit=5',
      '/slideshow?q=iron&i=2',
      'http://localhost:4321/item/a?q=%20iron',
    ]) {
      expect(limitedActionOf(path, BASE), path).toBe('search');
    }
  });

  it('leaves everything else unpaced', () => {
    for (const path of [
      '/search',
      '/search?q=',
      '/search?q=%20%20',
      '/item/gibeon-iron-meteorite',
      '/item/gibeon-iron-meteorite?in=meteorites',
      '/item/gibeon-iron-meteorite/photo/1?q=iron',
      '/feed?in=meteorites&offset=0&limit=5',
      '/slideshow',
      '/items?q=iron',
      '/category/meteorites?q=iron',
      '/embed/item/gibeon-iron-meteorite?q=iron',
      '/media/abc?q=iron',
    ]) {
      expect(limitedActionOf(path, BASE), path).toBeNull();
    }
  });
});
