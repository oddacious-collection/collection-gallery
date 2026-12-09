/**
 * The leak crawler paces every request the Worker may count against a
 * per-visitor limit (D-105), so it is never refused. Since R-14, search
 * words in item, feed and slideshow addresses count as a search unless the
 * Worker remembers that search; the crawler mirrors that, erring towards
 * pacing.
 */
import { describe, expect, it } from 'vitest';
import {
  TRUST_SEARCH_MS,
  type SearchRun,
  limitedActionOf,
  noteSearchRun,
  searchKeyOf,
} from '../../../tests/leak/crawl.ts';
import { SEARCH_MEMORY_SECONDS } from '../src/public/search-memory.ts';
import { RECENT_SEARCH_MS } from '../src/visitor-limit.ts';

const BASE = 'http://localhost:4321';
const MIN = 60_000;

describe('crawler pacing (D-105, R-14)', () => {
  it('paces Surprise me and search pages; search words elsewhere unless the search is remembered', () => {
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

  it('a search is one key across its pages, views and items; anything else is another', () => {
    const key = searchKeyOf('/search?q=iron', BASE);
    expect(key).not.toBeNull();
    for (const same of [
      '/search?q=iron&page=3',
      '/search?q=iron%20&view=feed',
      '/item/gibeon-iron-meteorite?q=iron',
      '/item/seymchan-pallasite-slice?q=iron&shuffle=abcd1234&n=4',
      '/feed?q=iron&offset=10&limit=5',
      '/slideshow?q=iron&i=7',
    ]) {
      expect(searchKeyOf(same, BASE), same).toBe(key);
    }
    for (const other of [
      '/search?q=Iron', // the Worker treats these as one; the crawler errs towards pacing
      '/search?q=iron&sort=title',
      '/search?q=iron&tag=olivine',
      '/item/a?q=iron&in=meteorites',
      '/search?q=iron&in=meteorites', // the search page may ignore this in=
    ]) {
      expect(searchKeyOf(other, BASE), other).not.toBe(key);
    }
    expect(searchKeyOf('/search?q=iron&in=meteorites', BASE)).not.toBe(
      searchKeyOf('/item/a?q=iron&in=meteorites', BASE),
    );
  });

  it('trusts a run for a minute less than the Worker remembers, and never extends it', () => {
    expect(SEARCH_MEMORY_SECONDS * 1000).toBe(RECENT_SEARCH_MS);
    expect(TRUST_SEARCH_MS).toBe(RECENT_SEARCH_MS - MIN);
    const runs = new Map<string, SearchRun>();
    const key = searchKeyOf('/search?q=iron', BASE) ?? '';
    const item = '/item/gibeon-iron-meteorite?q=iron';
    const at = (now: number) => limitedActionOf(item, BASE, { at: runs, now });

    expect(at(0)).toBe('search'); // never ran: paced
    noteSearchRun(runs, key, 1_000);
    expect(at(1_000)).toBeNull();
    expect(at(1_000 + TRUST_SEARCH_MS - 1)).toBeNull();
    expect(at(1_000 + TRUST_SEARCH_MS)).toBe('search');
    expect(at(999)).toBe('search'); // clock oddities: paced
    // The search page itself is always paced.
    expect(limitedActionOf('/search?q=iron', BASE, { at: runs, now: 2_000 })).toBe('search');

    // Answers well inside the Worker's memory don't start a new one…
    noteSearchRun(runs, key, 1_000 + 3 * MIN);
    expect(runs.get(key)).toEqual({ at: 1_000, sure: true });
    expect(at(1_000 + 4.5 * MIN)).toBe('search');
    // …near its end the Worker may or may not run it again: unsure, paced…
    noteSearchRun(runs, key, 1_000 + RECENT_SEARCH_MS + 10_000);
    expect(runs.get(key)).toEqual({ at: 1_000 + RECENT_SEARCH_MS + 10_000, sure: false });
    noteSearchRun(runs, key, 1_000 + RECENT_SEARCH_MS + 30_000);
    expect(runs.get(key)).toEqual({ at: 1_000 + RECENT_SEARCH_MS + 30_000, sure: false });
    expect(at(1_000 + RECENT_SEARCH_MS + 31_000)).toBe('search');
    // …until a request comes surely after any memory: a new run, trusted.
    const later = 1_000 + RECENT_SEARCH_MS + 30_000 + RECENT_SEARCH_MS + 30_000;
    noteSearchRun(runs, key, later);
    expect(runs.get(key)).toEqual({ at: later, sure: true });
    expect(at(later + 1_000)).toBeNull();
  });

  it('never trusts past a run it may have missed (staging, 2026-12-09)', () => {
    const runs = new Map<string, SearchRun>();
    const key = searchKeyOf('/search?q=meteorites', BASE) ?? '';
    const feed = '/feed?q=meteorites&offset=0&limit=5';
    const s = (m: number, sec = 0) => m * MIN + sec * 1_000;
    // What the Worker does, paced requests at these times:
    noteSearchRun(runs, key, s(0)); // runs: remembered until 5:00
    noteSearchRun(runs, key, s(5, 10)); // lapsed: runs again, until 10:10
    noteSearchRun(runs, key, s(5, 35)); // remembered: no run
    noteSearchRun(runs, key, s(10, 20)); // lapsed: runs again, until 15:20
    noteSearchRun(runs, key, s(12)); // remembered: no run
    // The old rule noted runs at 0:00, 5:35 and 12:00 only, and trusted the
    // last until 16:00, past 15:20: feed pages went unpaced and were refused.
    expect(runs.get(key)?.sure).toBe(false);
    expect(limitedActionOf(feed, BASE, { at: runs, now: s(15, 30) })).toBe('search');
    expect(limitedActionOf(feed, BASE, { at: runs, now: s(12, 1) })).toBe('search');
  });

  it('keeps one record across phases: a phase B search page inside phase A memory does not extend the trust (staging, 2026-12-09)', () => {
    // The crawler keeps one map for the whole process (crawl.ts `searchRuns`).
    const runs = new Map<string, SearchRun>();
    const key = searchKeyOf('/search?q=chondrite', BASE) ?? '';
    const feed = '/feed?q=chondrite&offset=0&limit=5';
    noteSearchRun(runs, key, 0); // phase A: the Worker runs it and remembers it until 5:00
    noteSearchRun(runs, key, 3 * MIN); // phase B's search page: remembered, not run again
    // At 4:45 the Worker's memory is nearly gone: the feed page must be paced.
    expect(limitedActionOf(feed, BASE, { at: runs, now: 4.75 * MIN })).toBe('search');
    // A fresh map per phase (the old bug) would have trusted it until 7:00.
    const fresh = new Map<string, SearchRun>();
    noteSearchRun(fresh, key, 3 * MIN);
    expect(limitedActionOf(feed, BASE, { at: fresh, now: 4.75 * MIN })).toBeNull();
  });
});
