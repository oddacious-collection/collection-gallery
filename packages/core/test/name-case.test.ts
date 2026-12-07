/** The capitals rule for category and tag names (Train 1 lane A, owner 2026-12-06). */
import { describe, expect, it } from 'vitest';
import { nameCase } from '../src/name-case.ts';
import { slugify } from '../src/slug.ts';

describe('nameCase', () => {
  it('capitalizes each word, keeping joining words lower-case unless first', () => {
    expect(nameCase('rocks of the moon')).toBe('Rocks of the Moon');
    expect(nameCase('the moon')).toBe('The Moon');
    expect(nameCase('a stone for a king')).toBe('A Stone for a King');
    expect(nameCase('rocks and minerals')).toBe('Rocks and Minerals');
    expect(nameCase('made by hand in or on a box to keep')).toBe(
      'Made by Hand in or on a Box to Keep',
    );
    expect(nameCase('an apple')).toBe('An Apple');
  });

  it('only ever adds capitals', () => {
    expect(nameCase('NASA')).toBe('NASA');
    expect(nameCase('McDonald')).toBe('McDonald');
    expect(nameCase('iPhone cases')).toBe('iPhone Cases');
    expect(nameCase('eBay finds')).toBe('eBay Finds');
    expect(nameCase('Rocks Of The Moon')).toBe('Rocks Of The Moon');
    expect(nameCase('NWA 13679')).toBe('NWA 13679');
    expect(nameCase('Rocks of the Moon')).toBe('Rocks of the Moon');
  });

  it('handles digits, punctuation and accents', () => {
    expect(nameCase('19th century')).toBe('19th Century');
    expect(nameCase('rocks (lunar)')).toBe('Rocks (Lunar)');
    expect(nameCase('moon/mars')).toBe('Moon/Mars');
    expect(nameCase('x-ray')).toBe('X-ray');
    expect(nameCase('éclair')).toBe('Éclair');
    expect(nameCase("o'brien")).toBe("O'brien");
    expect(nameCase('rocks & minerals')).toBe('Rocks & Minerals');
    expect(nameCase('l/ll')).toBe('L/Ll');
    expect(nameCase('1984')).toBe('1984');
    expect(nameCase('')).toBe('');
  });

  it('never changes the web address', () => {
    // Upper-casing these changes length or doesn't round-trip, so they stay.
    expect(nameCase('ßtraße')).toBe('ßtraße');
    expect(nameCase('ılık')).toBe('ılık');
    const samples = [
      'rocks of the moon',
      'ǆungla',
      'ǰ test',
      'ﬁsh and chips',
      'über alles',
      'ńew',
      'çà et là',
      'stone tools',
    ];
    for (const s of samples) expect(slugify(nameCase(s), '')).toBe(slugify(s, ''));
  });

  it('is idempotent', () => {
    for (const s of ['rocks of the moon', 'iPhone', 'x-ray', 'the of', 'moon/mars']) {
      expect(nameCase(nameCase(s))).toBe(nameCase(s));
    }
  });
});
