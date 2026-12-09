/**
 * The capitals rule for category and tag names (owner, 2026-12-06).
 *
 * - Each word starts with a capital letter ("rocks of the moon" →
 *   "Rocks of the Moon").
 * - Short joining words (a, an, and, of, the, in, on, for, by, to, or) stay
 *   lower-case, unless they are the first word.
 * - Capitals are only ever added, never removed: a word the owner typed with
 *   a capital anywhere in it ("NASA", "McDonald", "iPhone") is left exactly
 *   as typed, and so is a joining word typed with a capital ("Of").
 * - A word starting with a digit ("19th") is left alone.
 * - Words are separated by spaces or "/"; leading punctuation is skipped, so
 *   "(lunar)" becomes "(Lunar)". Hyphenated words get one capital ("X-ray").
 *
 * The web address (slug) never changes: a letter is capitalized only when
 * upper-casing it is one character that lower-cases straight back (so "ß"
 * and the Turkish dotless "ı" are left alone), and the whole result is
 * checked against the original's slug as a last guard.
 *
 * Pure and dependency-free apart from `slugify`, so the admin pages' scripts
 * can show the result before saving (`@cg/core/name-case`).
 */
import { slugify } from './slug.ts';

/** Joining words that stay lower-case unless first. */
export const NAME_CASE_SMALL_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'of',
  'the',
  'in',
  'on',
  'for',
  'by',
  'to',
  'or',
]);

const UPPER = /[\p{Lu}\p{Lt}]/u;
const LETTER = /\p{L}/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

function capitalizeWord(word: string, first: boolean): string {
  if (UPPER.test(word)) return word; // capitals are only ever added
  // The letters and digits of the word, for the joining-word check: "of," → "of".
  const core = Array.from(word)
    .filter((c) => LETTER_OR_DIGIT.test(c))
    .join('');
  if (!first && NAME_CASE_SMALL_WORDS.has(core)) return word;
  const chars = Array.from(word);
  const at = chars.findIndex((c) => LETTER_OR_DIGIT.test(c));
  const ch = at < 0 ? undefined : chars[at];
  if (ch === undefined || !LETTER.test(ch)) return word; // no letter, or starts with a digit
  const up = ch.toUpperCase();
  // One character that lower-cases straight back, so the slug can't change.
  if (Array.from(up).length !== 1 || up.toLowerCase() !== ch) return word;
  chars[at] = up;
  return chars.join('');
}

/**
 * `name` with the capitals rule applied. Expects a name already cleaned by
 * the validators (NFC, spaces squeezed, D-77); any other spacing is kept.
 */
export function nameCase(name: string): string {
  let first = true;
  const out = name
    .split(/(\s+|\/)/)
    .map((part) => {
      if (part === '' || /^\s+$/u.test(part) || part === '/') return part;
      const next = capitalizeWord(part, first);
      first = false;
      return next;
    })
    .join('')
    .normalize('NFC');
  // Last guard: the web address must not change.
  return slugify(out, '') === slugify(name, '') ? out : name;
}
