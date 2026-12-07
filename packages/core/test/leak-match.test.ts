/**
 * D-138: the crawler's one-pass marker matcher must find exactly what one
 * `includes` per marker found (case-insensitive on the lowercased text,
 * case-sensitive on the text as it is), whatever the marker lengths,
 * overlaps, repeats or characters.
 */
import { describe, expect, it } from 'vitest';
import { type Marker, markerMatcher } from '../../../tests/leak/match.ts';

/** The old way, kept as the reference. */
function naive(markers: Marker[], text: string): number[] {
  const lower = text.toLowerCase();
  return markers.flatMap((m, i) =>
    (m.caseSensitive ? text.includes(m.value) : lower.includes(m.value.toLowerCase())) ? [i] : [],
  );
}

/** A small seeded generator, so a failure can be replayed. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('marker matcher (D-138)', () => {
  it('finds plain, overlapping, repeated, short and case-sensitive markers', () => {
    const markers: Marker[] = [
      { value: 'Paid too much at the show' },
      { value: 'aaaaaa' },
      { value: 'aaaaaaa' },
      { value: 'EUR', caseSensitive: true },
      { value: 'eur', caseSensitive: true },
      { value: 'abc' },
      { value: '' },
      { value: 'ÉLÉPHANT rose' },
      { value: 'İstanbul' },
      { value: 'not here at all' },
      { value: 'end of text' },
    ];
    const text = 'xx PAID TOO MUCH AT THE SHOW aaaaaaa EUR ABC éléphant ROSE İstanbul end of text';
    expect(markerMatcher(markers)(text)).toEqual(naive(markers, text));
    expect(markerMatcher(markers)(text)).toContain(0);
    expect(markerMatcher(markers)('')).toEqual(naive(markers, ''));
    expect(markerMatcher(markers)('aaaaa')).toEqual(naive(markers, 'aaaaa'));
  });

  it('agrees with includes on random markers and texts', () => {
    const next = rng(20261207);
    const alphabet = 'abAB cd-é<>"İ0';
    const word = (n: number) =>
      Array.from({ length: n }, () => alphabet[Math.floor(next() * alphabet.length)]).join('');
    for (let round = 0; round < 200; round++) {
      const text = word(Math.floor(next() * 400));
      const markers: Marker[] = Array.from({ length: 60 }, () => {
        // Half taken from the text (so many match), half made up.
        const len = 1 + Math.floor(next() * 14);
        const from = Math.floor(next() * Math.max(1, text.length - len));
        const value = next() < 0.5 && text.length > len ? text.slice(from, from + len) : word(len);
        return {
          value: next() < 0.3 ? value.toUpperCase() : value,
          caseSensitive: next() < 0.25,
        };
      });
      expect(markerMatcher(markers)(text), `round ${round}`).toEqual(naive(markers, text));
    }
  });
});
