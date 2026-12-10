/**
 * ISBN lookup (ADM-14; M6 step 6): check digits, Open Library asked the way
 * it asks to be asked, only openlibrary.org, answers capped and checked, and
 * the chosen details filled into public book fields made on first use.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import { DomainError } from '../src/admin/domain-error.ts';
import { readItemFieldValues } from '../src/admin/fields.ts';
import {
  bookFieldHomes,
  fillFromLookup,
  lookupIsbn,
  normalizeIsbn,
  normalizeLccn,
  searchBooks,
  type LookupOptions,
} from '../src/admin/isbn.ts';
import { createItem, getItem, setItemCategories } from '../src/admin/items.ts';
import { ACTOR, insertCategory } from './db-helpers.ts';

async function failure(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    if (err instanceof DomainError) return { code: err.code, ...err.details };
    throw err;
  }
  return 'no error';
}

type Route = (url: URL) => Response;

/** A fake Open Library: records every request and answers from `routes`. */
function fakeLibrary(routes: Record<string, Route | object>) {
  const seen: Array<{ url: string; ua: string; redirect: string | undefined }> = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({
      url: url.toString(),
      ua: new Headers(init?.headers).get('user-agent') ?? '',
      redirect: init?.redirect,
    });
    const route = routes[url.pathname];
    if (route === undefined) return new Response('not found', { status: 404 });
    if (typeof route === 'function') return (route as Route)(url);
    return Response.json(route);
  }) as typeof fetch;
  const options: LookupOptions = {
    site: 'example.org',
    contact: 'hello@example.org',
    fetch: fetcher,
    pauseMs: 0,
  };
  return { seen, options };
}

const redirect = (to: string) => () =>
  new Response(null, { status: 302, headers: { location: to } });

describe('ISBN lookup (ADM-14)', () => {
  it('checks ISBN-10 and ISBN-13 check digits and gives the ISBN-13', () => {
    expect(normalizeIsbn('0-306-40615-2')).toBe('9780306406157');
    expect(normalizeIsbn('978-0-306-40615-7')).toBe('9780306406157');
    expect(normalizeIsbn('080442957X')).toBe('9780804429573');
    expect(normalizeIsbn('978 0 306 40615 6')).toBeNull();
    expect(normalizeIsbn('0306406153')).toBeNull();
    expect(normalizeIsbn('12345')).toBeNull();
    expect(normalizeIsbn('9790306406154')).not.toBe(undefined);
  });

  it('follows the redirect to the edition, then the authors, naming the site and its public address', async () => {
    const { seen, options } = fakeLibrary({
      '/isbn/9780306406157.json': redirect('/books/OL1M.json'),
      '/books/OL1M.json': {
        title: 'The  Book​',
        subtitle: 'A tale',
        publishers: ['Plenum\nPress'],
        publish_date: 'March 1979',
        authors: [{ key: '/authors/OL1A' }, { key: '/authors/OL2A' }],
        covers: [123],
      },
      '/authors/OL1A.json': { name: 'Ann Author' },
      '/authors/OL2A.json': { name: 'Bob Writer' },
    });
    const found = await lookupIsbn('0-306-40615-2', options);
    expect(found).toEqual({
      isbn: '9780306406157',
      title: 'The Book: A tale',
      authors: ['Ann Author', 'Bob Writer'],
      publisher: 'Plenum Press',
      year: '1979',
    });
    expect(seen.map((s) => new URL(s.url).pathname)).toEqual([
      '/isbn/9780306406157.json',
      '/books/OL1M.json',
      '/authors/OL1A.json',
      '/authors/OL2A.json',
    ]);
    for (const s of seen) {
      expect(new URL(s.url).origin).toBe('https://openlibrary.org');
      expect(s.ua).toBe('CollectionGallery/1.0 (+https://example.org; hello@example.org)');
      expect(s.redirect).toBe('manual');
    }
    // Covers are never fetched (third-party copyright).
    expect(seen.some((s) => s.url.includes('covers'))).toBe(false);
  });

  it('takes the authors from the work when the edition has none; unknown ISBNs give null', async () => {
    const { options } = fakeLibrary({
      '/isbn/9780306406157.json': {
        title: 'Workless',
        works: [{ key: '/works/OL9W' }],
      },
      '/works/OL9W.json': { authors: [{ author: { key: '/authors/OL3A' } }] },
      '/authors/OL3A.json': { name: 'Cy Work' },
    });
    expect((await lookupIsbn('9780306406157', options))?.authors).toEqual(['Cy Work']);
    expect(await lookupIsbn('9780804429573', options)).toBeNull();
    expect(await failure(lookupIsbn('123', options))).toEqual({
      code: 'invalid',
      reason: 'not_an_isbn',
    });
  });

  it('refuses redirects off openlibrary.org, huge or odd answers, and failures', async () => {
    const offSite = fakeLibrary({
      '/isbn/9780306406157.json': redirect('https://evil.example/books/OL1M.json'),
    });
    expect(await failure(lookupIsbn('9780306406157', offSite.options))).toEqual({
      code: 'conflict',
      reasons: ['lookup_failed'],
    });
    expect(offSite.seen).toHaveLength(1);

    const huge = fakeLibrary({
      '/isbn/9780306406157.json': () => new Response('{"title":"' + 'x'.repeat(300_000) + '"}'),
    });
    expect(await failure(lookupIsbn('9780306406157', huge.options))).toEqual({
      code: 'conflict',
      reasons: ['lookup_failed'],
    });

    const odd = fakeLibrary({ '/isbn/9780306406157.json': { title: 42 } });
    expect(await failure(lookupIsbn('9780306406157', odd.options))).toEqual({
      code: 'conflict',
      reasons: ['lookup_failed'],
    });

    const down = fakeLibrary({
      '/isbn/9780306406157.json': () => new Response('busy', { status: 503 }),
    });
    expect(await failure(lookupIsbn('9780306406157', down.options))).toEqual({
      code: 'conflict',
      reasons: ['lookup_failed'],
    });

    const loop = fakeLibrary({ '/isbn/9780306406157.json': redirect('/isbn/9780306406157.json') });
    expect(await failure(lookupIsbn('9780306406157', loop.options))).toEqual({
      code: 'conflict',
      reasons: ['lookup_failed'],
    });
  });

  it('fills the chosen details into public book fields, made on Books the first time', async () => {
    const books = (await createCategory(env.DB, { name: 'Books' }, ACTOR)).id;
    const scifi = (
      await createCategory(env.DB, { name: 'Science fiction', parentId: books }, ACTOR)
    ).id;
    const book = await createItem(env.DB, { title: 'Untitled book' }, ACTOR);
    await setItemCategories(env.DB, book.id, [scifi], ACTOR);
    const homes = await bookFieldHomes(env.DB, book.id);
    expect(homes[0]).toEqual({ id: books, name: 'Books' });
    expect(homes.map((h) => h.id)).toContain(scifi);

    await fillFromLookup(
      env.DB,
      book.id,
      {
        categoryId: books,
        title: 'The Book: A tale',
        authors: ['Ann Author', 'Bob Writer'],
        publisher: 'Plenum Press',
        year: '1979',
        isbn: '9780306406157',
      },
      ACTOR,
    );
    expect((await getItem(env.DB, book.id)).title).toBe('The Book: A tale');
    const fields = await env.DB.prepare(
      "SELECT id, key, type, visibility, multiple FROM field_definitions WHERE key IN ('authors','publisher','year','isbn') AND retired_at IS NULL",
    ).all<{ id: string; key: string; type: string; visibility: string; multiple: number }>();
    const byKey = new Map(fields.results.map((f) => [f.key, f]));
    expect(byKey.get('authors')).toMatchObject({ type: 'text', visibility: 'public', multiple: 1 });
    expect(byKey.get('year')).toMatchObject({ type: 'number', visibility: 'public' });
    const values = await readItemFieldValues(env.DB, book.id);
    expect(values[byKey.get('authors')?.id ?? '']).toEqual(['Ann Author', 'Bob Writer']);
    expect(values[byKey.get('isbn')?.id ?? '']).toEqual(['9780306406157']);

    // A second book reuses the same fields; only what's chosen is filled.
    const second = await createItem(env.DB, { title: 'Keep my title' }, ACTOR);
    await setItemCategories(env.DB, second.id, [books], ACTOR);
    await fillFromLookup(env.DB, second.id, { categoryId: books, publisher: 'Other' }, ACTOR);
    expect((await getItem(env.DB, second.id)).title).toBe('Keep my title');
    const again = await env.DB.prepare(
      "SELECT count(*) AS n FROM field_definitions WHERE key LIKE 'publisher%'",
    ).first<{ n: number }>();
    expect(again?.n).toBe(1);

    // Only one of the item's own categories (or their parents) can hold them.
    const other = await insertCategory('Rocks', `rocks-${Math.random().toString(36).slice(2, 8)}`);
    expect(
      await failure(fillFromLookup(env.DB, second.id, { categoryId: other, year: '2000' }, ACTOR)),
    ).toEqual({ code: 'invalid', reason: 'not_items_category' });
  });
});

describe('book search by title or Library of Congress number (Train 5)', () => {
  const GLORY = {
    numFound: 2,
    docs: [
      {
        key: '/works/OL59730W',
        title: 'Glory  Road',
        author_name: ['Robert A. Heinlein', 'Robert A. Heinlein'],
        first_publish_year: 1963,
        publisher: ['Berkley', 'berkley', 'Avon Books', 'Gregg Press', 'Four Square'],
        edition_count: 42,
        cover_i: 123,
      },
      // An odd entry is skipped, not the whole answer.
      { key: '../../evil', title: 'Bad' },
      { key: 'OL43043690W', title: 'Glory Road', subtitle: 'A novel', first_publish_year: 63 },
    ],
  };

  it('normalizes Library of Congress numbers by LC’s rules', () => {
    expect(normalizeLccn('63-16185')).toBe('63016185');
    expect(normalizeLccn(' 63016185 ')).toBe('63016185');
    expect(normalizeLccn('2004-48014')).toBe('2004048014');
    expect(normalizeLccn('n78-890351')).toBe('n78890351');
    expect(normalizeLccn('63-1618555')).toBeNull();
    expect(normalizeLccn('abcd63016185')).toBeNull();
    expect(normalizeLccn('6301')).toBeNull();
    expect(normalizeLccn('lccn:1')).toBeNull();
  });

  it('sends only what was typed, with the site’s address, and gives a few clean candidates', async () => {
    let asked: URL | null = null;
    const { seen, options } = fakeLibrary({
      '/search.json': (url: URL) => {
        asked = url;
        return Response.json(GLORY);
      },
    });
    const found = await searchBooks({ title: 'Glory Road', author: 'Heinlein' }, options);
    expect(found).toEqual([
      {
        url: 'https://openlibrary.org/works/OL59730W',
        title: 'Glory Road',
        authors: ['Robert A. Heinlein'],
        firstYear: '1963',
        publishers: ['Berkley', 'Avon Books', 'Gregg Press'],
        editions: 42,
      },
      {
        url: 'https://openlibrary.org/works/OL43043690W',
        title: 'Glory Road: A novel',
        authors: [],
        firstYear: '',
        publishers: [],
        editions: 0,
      },
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.ua).toBe('CollectionGallery/1.0 (+https://example.org; hello@example.org)');
    expect(seen[0]?.redirect).toBe('manual');
    const url = asked as unknown as URL;
    expect(url.origin).toBe('https://openlibrary.org');
    expect([...url.searchParams.keys()].sort()).toEqual(['author', 'fields', 'limit', 'title']);
    expect(url.searchParams.get('title')).toBe('Glory Road');
    expect(url.searchParams.get('author')).toBe('Heinlein');
    expect(url.searchParams.get('limit')).toBe('5');
    // Never asks for covers.
    expect(url.searchParams.get('fields')).not.toContain('cover');
  });

  it('searches by Library of Congress number alone, and never passes query syntax on', async () => {
    const asked: URL[] = [];
    const { options } = fakeLibrary({
      '/search.json': (url: URL) => {
        asked.push(url);
        return Response.json({ docs: [] });
      },
    });
    expect(await searchBooks({ title: 'ignored', lccn: '63-16185' }, options)).toEqual([]);
    expect(asked[0]?.searchParams.get('q')).toBe('lccn:63016185');
    expect(asked[0]?.searchParams.has('title')).toBe(false);

    await searchBooks({ title: 'author:"x" OR (title:y) -dune +z', author: '*' }, options);
    expect(asked[1]?.searchParams.get('title')).toBe('author x OR title y dune z');
    expect(asked[1]?.searchParams.has('author')).toBe(false);
  });

  it('refuses an empty search, a bad number, and odd or failed answers', async () => {
    const { seen, options } = fakeLibrary({});
    expect(await failure(searchBooks({ author: 'Heinlein' }, options))).toEqual({
      code: 'invalid',
      reason: 'search_needs_title',
    });
    expect(await failure(searchBooks({ title: ' :: ' }, options))).toEqual({
      code: 'invalid',
      reason: 'search_needs_title',
    });
    expect(await failure(searchBooks({ lccn: 'not a number' }, options))).toEqual({
      code: 'invalid',
      reason: 'not_an_lccn',
    });
    expect(seen).toEqual([]);

    const failed = { code: 'conflict', reasons: ['lookup_failed'] };
    const odd = fakeLibrary({ '/search.json': { docs: 'nope' } });
    expect(await failure(searchBooks({ title: 'x' }, odd.options))).toEqual(failed);
    const off = fakeLibrary({ '/search.json': redirect('https://evil.example/search.json') });
    expect(await failure(searchBooks({ title: 'x' }, off.options))).toEqual(failed);
    const big = fakeLibrary({
      '/search.json': () => new Response('x'.repeat(300 * 1024), { status: 200 }),
    });
    expect(await failure(searchBooks({ title: 'x' }, big.options))).toEqual(failed);
    const down = fakeLibrary({ '/search.json': () => new Response('', { status: 503 }) });
    expect(await failure(searchBooks({ title: 'x' }, down.options))).toEqual(failed);
  });
});
