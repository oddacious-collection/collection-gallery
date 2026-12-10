/**
 * ISBN lookup (ADM-14, D-106 (4)(5); M6 step 6), and the search by title,
 * author or Library of Congress number for books without an ISBN (Train 5).
 * The owner types an ISBN (or a title) in the item editor; the **admin
 * Worker** asks Open Library, so the admin's CSP never has to allow another
 * site. The owner then picks what to fill.
 *
 * Open Library's rules: `/isbn/{isbn}.json` (it redirects to the edition's
 * `/books/…json`), then the author records; at most 1 request a second, or 3
 * when the User-Agent names the app and a contact (the site's public address,
 * never the owner's). Defences, since the answer is someone else's data:
 * only https://openlibrary.org (redirects followed by hand, only there),
 * a time limit and a size cap on each answer, and every answer checked with
 * Zod; text is cleaned and capped before it reaches a form. Cover images are
 * never fetched (third-party copyright, ADM-14).
 *
 * Only the admin Worker may import this module.
 */
import { eq, inArray, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { categories, categoryClosure, fieldDefinitions } from '../db/schema.ts';
import { logEvent } from '../errors.ts';
import { DomainError } from './domain-error.ts';
import {
  FIELD_TEXT_MAX,
  applicableFields,
  categoryFieldIds,
  createField,
  setCategoryFields,
  setItemFieldValues,
  type FieldRow,
} from './fields.ts';
import { getItem, updateItem } from './items.ts';
import { TITLE_MAX } from './validation.ts';

export const OPEN_LIBRARY = 'https://openlibrary.org';
const TIMEOUT_MS = 8_000;
const MAX_ANSWER_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
const MAX_AUTHORS = 5;

// ------------------------------------------------------------------ ISBN

/**
 * The ISBN-13 for what the owner typed (ISBN-10 or -13, with or without
 * hyphens and spaces), or null if it isn't one (wrong length or check digit).
 */
export function normalizeIsbn(input: string): string | null {
  const s = input.replace(/[\s-]/g, '').toUpperCase();
  if (/^\d{9}[\dX]$/.test(s)) {
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += (10 - i) * (s[i] === 'X' ? 10 : Number(s[i]));
    if (sum % 11 !== 0) return null;
    const core = `978${s.slice(0, 9)}`;
    return core + isbn13Check(core);
  }
  if (/^97[89]\d{10}$/.test(s)) {
    return isbn13Check(s.slice(0, 12)) === s[12] ? s : null;
  }
  return null;
}

function isbn13Check(first12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

// ------------------------------------------------------------------ Open Library

/** Text from someone else: no control or invisible characters, spaces squeezed, capped. */
function clean(s: string, max: number): string {
  return s
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

const Ref = z.object({ key: z.string().regex(/^\/(authors|works)\/OL\d+[AW]$/) });
const Edition = z.object({
  title: z.string().max(2_000),
  subtitle: z.string().max(2_000).optional(),
  publishers: z.array(z.string().max(2_000)).max(50).optional(),
  publish_date: z.string().max(200).optional(),
  authors: z.array(Ref).max(50).optional(),
  works: z.array(Ref).max(20).optional(),
});
const Work = z.object({
  authors: z
    .array(z.object({ author: Ref }))
    .max(50)
    .optional(),
});
const Author = z.object({ name: z.string().max(2_000) });

export interface BookFound {
  isbn: string;
  title: string;
  authors: string[];
  publisher: string;
  year: string;
}

export interface LookupOptions {
  /** The site's public contact address for Open Library's User-Agent (D-106 (5)). */
  contact?: string | undefined;
  /** The site's domain, named in the User-Agent. */
  site: string;
  fetch?: typeof fetch;
  /** Pause between requests (Open Library's rate limit); tests pass 0. */
  pauseMs?: number;
}

class LookupFailed extends Error {}

/** One JSON answer from Open Library, following its redirects only within openlibrary.org. */
async function getJson(path: string, o: LookupOptions, ua: string): Promise<unknown | null> {
  const doFetch = o.fetch ?? fetch;
  let url = new URL(path, OPEN_LIBRARY);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.origin !== OPEN_LIBRARY) throw new LookupFailed('off_site_redirect');
    const res = await doFetch(url.toString(), {
      redirect: 'manual',
      headers: { 'user-agent': ua, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      await res.body?.cancel();
      if (!location) throw new LookupFailed('bad_redirect');
      url = new URL(location, url);
      continue;
    }
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new LookupFailed(`status_${res.status}`);
    }
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > MAX_ANSWER_BYTES) {
      await res.body?.cancel();
      throw new LookupFailed('too_large');
    }
    const reader = res.body?.getReader();
    if (!reader) throw new LookupFailed('no_body');
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ANSWER_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new LookupFailed('too_large');
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.byteLength;
    }
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
      throw new LookupFailed('not_json');
    }
  }
  throw new LookupFailed('too_many_redirects');
}

/** Names the app and the site's public address, never the owner (D-106 (5)). */
const userAgent = (o: LookupOptions) =>
  `CollectionGallery/1.0 (+https://${o.site}${o.contact ? `; ${o.contact}` : ''})`;

const pause = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * Looks a book up. Returns null when Open Library doesn't know the ISBN.
 * Throws DomainError('invalid', not_an_isbn) for a bad ISBN and
 * DomainError('conflict', lookup_failed) when Open Library can't be asked
 * or answers something unexpected.
 */
export async function lookupIsbn(input: string, o: LookupOptions): Promise<BookFound | null> {
  const isbn = normalizeIsbn(input);
  if (!isbn) throw new DomainError('invalid', { reason: 'not_an_isbn' });
  const ua = userAgent(o);
  // 3 a second when identified with a contact, else 1 (Open Library's rules).
  const gap = o.pauseMs ?? (o.contact ? 400 : 1_100);
  try {
    const raw = await getJson(`/isbn/${isbn}.json`, o, ua);
    if (raw === null) return null;
    const edition = Edition.parse(raw);
    let authorKeys = (edition.authors ?? []).map((a) => a.key);
    const work = edition.works?.[0];
    if (authorKeys.length === 0 && work) {
      await pause(gap);
      const w = Work.safeParse(await getJson(`${work.key}.json`, o, ua));
      if (w.success) authorKeys = (w.data.authors ?? []).map((a) => a.author.key);
    }
    const authors: string[] = [];
    for (const key of authorKeys.slice(0, MAX_AUTHORS)) {
      await pause(gap);
      const a = Author.safeParse(await getJson(`${key}.json`, o, ua));
      const name = a.success ? clean(a.data.name, FIELD_TEXT_MAX) : '';
      if (name && !authors.includes(name)) authors.push(name);
    }
    const main = clean(edition.title, TITLE_MAX);
    const sub = clean(edition.subtitle ?? '', TITLE_MAX);
    const title = clean(sub ? `${main}: ${sub}` : main, TITLE_MAX);
    return {
      isbn,
      title,
      authors,
      publisher: clean(edition.publishers?.[0] ?? '', FIELD_TEXT_MAX),
      year: /\b(1[4-9]\d\d|20\d\d)\b/.exec(edition.publish_date ?? '')?.[1] ?? '',
    };
  } catch (err) {
    if (err instanceof DomainError) throw err;
    const reason =
      err instanceof LookupFailed
        ? err.message
        : err instanceof z.ZodError
          ? 'bad_answer'
          : 'network';
    logEvent('warn', 'isbn_lookup_failed', { reason });
    throw new DomainError('conflict', { reasons: ['lookup_failed'] });
  }
}

// ------------------------------------------------------------------ title search

/** At most this many candidates are shown to pick from. */
export const SEARCH_LIMIT = 5;
const SEARCH_TEXT_MAX = 300;
/** Publishers named on a candidate (Open Library lists every edition's, in no useful order). */
const CANDIDATE_PUBLISHERS = 3;

/**
 * A Library of Congress Control Number in its normalized form (LC's rules:
 * spaces dropped, the serial after a hyphen padded to 6 digits): an optional
 * letter prefix, a 2- or 4-digit year, a 6-digit serial. Null if it isn't one.
 */
export function normalizeLccn(input: string): string | null {
  let s = input.replace(/\s/g, '').toLowerCase();
  const dash = s.indexOf('-');
  if (dash >= 0) {
    const serial = s.slice(dash + 1);
    if (!/^\d{1,6}$/.test(serial)) return null;
    s = s.slice(0, dash) + serial.padStart(6, '0');
  }
  return /^[a-z]{0,3}(?:\d{2}|\d{4})\d{6}$/.test(s) ? s : null;
}

/** Characters Open Library's search reads as query syntax: never sent. */
const searchText = (s: string) =>
  clean(s.replace(/[:"\\()[\]{}^~*?|&!/<>=]/g, ' ').replace(/(^|\s)[+-]+/g, ' '), SEARCH_TEXT_MAX);

const SearchDoc = z.object({
  key: z.string().regex(/^(?:\/works\/)?OL\d+W$/),
  title: z.string().max(2_000),
  subtitle: z.string().max(2_000).optional(),
  author_name: z.array(z.string().max(2_000)).max(200).optional(),
  first_publish_year: z.number().int().optional(),
  publisher: z.array(z.string().max(2_000)).max(5_000).optional(),
  edition_count: z.number().int().nonnegative().optional(),
});
const SearchAnswer = z.object({ docs: z.array(z.unknown()).max(100) });

/** One book Open Library suggests for a title search: a work, not a particular edition. */
export interface BookCandidate {
  /** Open Library's page for it (for the owner to check). */
  url: string;
  title: string;
  authors: string[];
  /** When it was first published (not necessarily the owner's copy). */
  firstYear: string;
  /** A few of the publishers of its editions. */
  publishers: string[];
  /** How many editions Open Library knows. */
  editions: number;
}

export interface BookSearch {
  title?: string | undefined;
  author?: string | undefined;
  /** A Library of Congress number: when given, the search is by it alone. */
  lccn?: string | undefined;
}

const fieldsParam = 'key,title,subtitle,author_name,first_publish_year,publisher,edition_count';

/**
 * Searches Open Library for books by title (and author), or by Library of
 * Congress number, for books without an ISBN. One request; only what the
 * owner typed is sent, with the same User-Agent, limits and checks as the
 * ISBN lookup. Returns up to SEARCH_LIMIT candidates (maybe none).
 * Throws DomainError('invalid', search_needs_title | not_an_lccn) and
 * DomainError('conflict', lookup_failed).
 */
export async function searchBooks(input: BookSearch, o: LookupOptions): Promise<BookCandidate[]> {
  const title = searchText(input.title ?? '');
  const author = searchText(input.author ?? '');
  const lccnInput = (input.lccn ?? '').trim();
  const lccn = lccnInput ? normalizeLccn(lccnInput) : null;
  if (lccnInput && !lccn) throw new DomainError('invalid', { reason: 'not_an_lccn' });
  if (!lccn && !title) throw new DomainError('invalid', { reason: 'search_needs_title' });
  const params = new URLSearchParams();
  if (lccn) {
    params.set('q', `lccn:${lccn}`);
  } else {
    params.set('title', title);
    if (author) params.set('author', author);
  }
  params.set('fields', fieldsParam);
  params.set('limit', String(SEARCH_LIMIT));
  try {
    const raw = await getJson(`/search.json?${params.toString()}`, o, userAgent(o));
    if (raw === null) return [];
    const answer = SearchAnswer.parse(raw);
    const out: BookCandidate[] = [];
    for (const d of answer.docs) {
      const doc = SearchDoc.safeParse(d);
      if (!doc.success) continue;
      const v = doc.data;
      const main = clean(v.title, TITLE_MAX);
      const sub = clean(v.subtitle ?? '', TITLE_MAX);
      const authors: string[] = [];
      for (const a of v.author_name ?? []) {
        const name = clean(a, FIELD_TEXT_MAX);
        if (name && !authors.includes(name)) authors.push(name);
        if (authors.length === MAX_AUTHORS) break;
      }
      const publishers: string[] = [];
      for (const p of v.publisher ?? []) {
        const name = clean(p, FIELD_TEXT_MAX);
        if (name && !publishers.some((q) => q.toLowerCase() === name.toLowerCase())) {
          publishers.push(name);
        }
        if (publishers.length === CANDIDATE_PUBLISHERS) break;
      }
      const year = v.first_publish_year;
      out.push({
        url: `${OPEN_LIBRARY}/works/${v.key.replace(/^\/works\//, '')}`,
        title: clean(sub ? `${main}: ${sub}` : main, TITLE_MAX),
        authors,
        firstYear: year !== undefined && year >= 1400 && year <= 2100 ? String(year) : '',
        publishers,
        editions: v.edition_count ?? 0,
      });
      if (out.length === SEARCH_LIMIT) break;
    }
    return out.filter((c) => c.title !== '');
  } catch (err) {
    if (err instanceof DomainError) throw err;
    const reason =
      err instanceof LookupFailed
        ? err.message
        : err instanceof z.ZodError
          ? 'bad_answer'
          : 'network';
    logEvent('warn', 'book_search_failed', { reason });
    throw new DomainError('conflict', { reasons: ['lookup_failed'] });
  }
}

// ------------------------------------------------------------------ filling an item

/** The book fields (D-106 (5)): public, created when the lookup is first used. */
export const BOOK_FIELDS = [
  { key: 'authors', label: 'Authors', type: 'text', multiple: true },
  { key: 'publisher', label: 'Publisher', type: 'text', multiple: false },
  { key: 'year', label: 'Year', type: 'number', multiple: false },
  { key: 'isbn', label: 'ISBN', type: 'text', multiple: false },
] as const;
export type BookFieldKey = (typeof BOOK_FIELDS)[number]['key'];

/**
 * The categories an item's book fields can live on: its categories and their
 * ancestors, a category named "Books" first (D-106 (5): "on Books").
 */
export async function bookFieldHomes(
  d1: D1Database,
  itemId: string,
): Promise<Array<{ id: string; name: string }>> {
  const item = await getItem(d1, itemId);
  if (item.categoryIds.length === 0) return [];
  const db = drizzle(d1);
  const rows = await db
    .selectDistinct({ id: categories.id, name: categories.name, depth: categoryClosure.depth })
    .from(categoryClosure)
    .innerJoin(categories, eq(categories.id, categoryClosure.ancestorId))
    .where(inArray(categoryClosure.descendantId, item.categoryIds));
  const seen = new Map<string, { id: string; name: string; depth: number }>();
  for (const r of rows) {
    const old = seen.get(r.id);
    if (!old || r.depth > old.depth) seen.set(r.id, r);
  }
  const isBooks = (n: string) => /^books?$/i.test(n.trim());
  return [...seen.values()]
    .sort(
      (a, b) =>
        Number(isBooks(b.name)) - Number(isBooks(a.name)) ||
        b.depth - a.depth ||
        a.name.localeCompare(b.name),
    )
    .map(({ id, name }) => ({ id, name }));
}

const FillInput = z.strictObject({
  categoryId: z.string().min(1).max(32),
  title: z.string().max(TITLE_MAX).optional(),
  authors: z.array(z.string().max(FIELD_TEXT_MAX)).max(MAX_AUTHORS).optional(),
  publisher: z.string().max(FIELD_TEXT_MAX).optional(),
  year: z
    .string()
    .regex(/^\d{4}$/)
    .optional(),
  isbn: z.string().max(20).optional(),
});
export type FillInput = z.input<typeof FillInput>;

/**
 * Fills an item from a lookup with what the owner chose. The book fields are
 * found by key (or created, public, the first time) and picked by the chosen
 * category if they don't already apply to the item.
 */
export async function fillFromLookup(
  d1: D1Database,
  itemId: string,
  input: FillInput,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const data = FillInput.parse(input);
  if (data.isbn !== undefined && data.isbn !== '' && !normalizeIsbn(data.isbn)) {
    throw new DomainError('invalid', { reason: 'not_an_isbn' });
  }
  const homes = await bookFieldHomes(d1, itemId);
  if (!homes.some((h) => h.id === data.categoryId)) {
    throw new DomainError('invalid', { reason: 'not_items_category' });
  }
  const wanted = BOOK_FIELDS.filter((f) => {
    const v = data[f.key];
    return v !== undefined && (Array.isArray(v) ? v.length > 0 : v !== '');
  });

  if (wanted.length > 0) {
    const db = drizzle(d1);
    // Live fields only. A retired field may hold the plain key, so the one
    // made instead is "authors-2": match those too (same type), plain first.
    const live = await db.select().from(fieldDefinitions).where(isNull(fieldDefinitions.retiredAt));
    const byKey = new Map<string, FieldRow>();
    for (const f of wanted) {
      const match = live
        .filter((d) => d.type === f.type && new RegExp(`^${f.key}(-[0-9]+)?$`).test(d.key))
        .sort((a, b) => a.key.length - b.key.length || a.key.localeCompare(b.key))[0];
      if (match) byKey.set(f.key, match);
    }
    for (const f of wanted) {
      if (byKey.has(f.key)) continue;
      // createField makes the key from the label ("Authors" → authors).
      const row = await createField(
        d1,
        { label: f.label, type: f.type, visibility: 'public', multiple: f.multiple },
        actor,
        now,
      );
      byKey.set(f.key, row);
    }
    const applying = new Set((await applicableFields(d1, itemId)).map((f) => f.id));
    const missing = wanted
      .map((f) => byKey.get(f.key)?.id)
      .filter((id): id is string => id !== undefined && !applying.has(id));
    if (missing.length > 0) {
      const picks = await categoryFieldIds(d1, data.categoryId);
      await setCategoryFields(d1, data.categoryId, [...picks, ...missing], actor, now);
    }
    const values: Record<string, string | string[]> = {};
    for (const f of wanted) {
      const id = byKey.get(f.key)?.id;
      const v = data[f.key];
      if (id && v !== undefined) values[id] = v;
    }
    await setItemFieldValues(d1, itemId, values, actor, now);
  }
  if (data.title) await updateItem(d1, itemId, { title: data.title }, actor, now);
}
