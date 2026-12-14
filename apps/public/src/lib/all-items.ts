/**
 * The list of every public item, as the home page shows it (D-NEW-C-1,
 * amending PUB-01): the vertical feed by default, newest first, or grid,
 * list or masonry (?view=, D-81), with the visitor's filters and sort
 * (PUB-03). `/` answers with it; the old `/items` is a 301 to `/` with its
 * query string (D-NEW-P-1). Public queries only (INV-1).
 *
 * Every query starts at once, so the page waits for one database round trip
 * on an edge-cache miss (NFR-01), not one after another.
 */
import {
  listContextCards,
  listContextItems,
  listPublicCategories,
  listPublicFilterFields,
  listPublicTags,
  publicTagRedirect,
  type ListContext,
  type PublicReadDb,
} from '@cg/core/public';
import {
  FEED_PAGE_SIZE,
  PAGE_SIZE,
  listOptionsFromUrl,
  oldTagRedirect,
  pageFromUrl,
  viewFromUrl,
} from './context.ts';
import { publicDb } from './db.ts';

export type AllItems = Awaited<ReturnType<typeof load>>;

async function load(url: URL, db: PublicReadDb) {
  const context: ListContext = { kind: 'all', ...listOptionsFromUrl(url) };
  const view = viewFromUrl(url, 'feed');
  const page = pageFromUrl(url);
  const size = view === 'feed' ? FEED_PAGE_SIZE : PAGE_SIZE;
  const offset = (page - 1) * size;
  // The feed's items need the categories too (their trails): one read for both.
  const categoriesPending = listPublicCategories(db);
  const [categories, tags, fields, grid, feed] = await Promise.all([
    categoriesPending,
    listPublicTags(db),
    listPublicFilterFields(db),
    view !== 'feed' ? listContextCards(db, context, offset, size) : null,
    view === 'feed'
      ? listContextItems(db, context, offset, size, { categories: categoriesPending })
      : null,
  ]);
  const total = grid?.total ?? feed?.total ?? 0;
  const shown = grid?.cards.length ?? feed?.items.length ?? 0;
  return { context, categories, tags, fields, view, page, size, offset, grid, feed, total, shown };
}

/**
 * The list for this address, or the answer to give instead: a 301 for a
 * renamed tag (D-84), a 404 for a page past the end. The list loads while
 * the tags are checked (a renamed tag is rare; its list is then unused).
 */
export async function loadAllItems(url: URL, locals: object): Promise<AllItems | Response> {
  // Public reads: this request's read session (lib/db.ts, Train 8 lane D).
  const db = publicDb(locals);
  const [moved, list] = await Promise.all([
    oldTagRedirect(url, (t) => publicTagRedirect(db, t)),
    load(url, db),
  ]);
  if (moved) return moved;
  if (list.shown === 0 && list.page > 1) return new Response(null, { status: 404 });
  return list;
}
