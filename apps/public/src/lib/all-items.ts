/**
 * The list of every public item, as the home page shows it (D-NEW-C-1,
 * amending PUB-01): the vertical feed by default, newest first, or grid,
 * list or masonry (?view=, D-81), with the visitor's filters and sort
 * (PUB-03). `/` and `/items` both answer with it; `/items` keeps working
 * for existing links (tag links, the item page's back link) and names `/`
 * as its canonical address. Public queries only (INV-1).
 */
import { env } from 'cloudflare:workers';
import {
  listContextCards,
  listContextItems,
  listPublicCategories,
  listPublicFilterFields,
  listPublicTags,
  publicTagRedirect,
  type ListContext,
} from '@cg/core/public';
import {
  FEED_PAGE_SIZE,
  PAGE_SIZE,
  listOptionsFromUrl,
  oldTagRedirect,
  pageFromUrl,
  viewFromUrl,
} from './context.ts';

export type AllItems = Awaited<ReturnType<typeof load>>;

async function load(url: URL) {
  const context: ListContext = { kind: 'all', ...listOptionsFromUrl(url) };
  const [categories, tags, fields] = await Promise.all([
    listPublicCategories(env.DB),
    listPublicTags(env.DB),
    listPublicFilterFields(env.DB),
  ]);
  const view = viewFromUrl(url, 'feed');
  const page = pageFromUrl(url);
  const size = view === 'feed' ? FEED_PAGE_SIZE : PAGE_SIZE;
  const offset = (page - 1) * size;
  const grid = view !== 'feed' ? await listContextCards(env.DB, context, offset, size) : null;
  const feed = view === 'feed' ? await listContextItems(env.DB, context, offset, size) : null;
  const total = grid?.total ?? feed?.total ?? 0;
  const shown = grid?.cards.length ?? feed?.items.length ?? 0;
  return { context, categories, tags, fields, view, page, size, offset, grid, feed, total, shown };
}

/**
 * The list for this address, or the answer to give instead: a 301 for a
 * renamed tag (D-84), a 404 for a page past the end.
 */
export async function loadAllItems(url: URL): Promise<AllItems | Response> {
  const moved = await oldTagRedirect(url, (t) => publicTagRedirect(env.DB, t));
  if (moved) return moved;
  const list = await load(url);
  if (list.shown === 0 && list.page > 1) return new Response(null, { status: 404 });
  return list;
}
