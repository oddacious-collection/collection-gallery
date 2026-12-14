/**
 * The list an item page belongs to (PUB-05), carried in the URL so it is
 * shareable and needs no storage (PRV-01):
 *   (none)            all public items, newest first
 *   ?in=<slug>        a category, subcategories included
 *   ?in=<slug>&sub=0  a category, items filed directly in it only
 *   ?q=<words>[&in=]  search results (optionally within a category)
 * plus the visitor's filters and sort (PUB-03, D-82), so a filtered list's
 * feed and item pages stay in that list:
 *   cat=<slug> (repeatable: any of them)   tag=<slug> (repeatable: all of them)
 *   from=YYYY-MM  to=YYYY-MM   f.<field>=<choice>  f.<field>.min=  f.<field>.max=
 *   sort=newest|oldest|title|title-desc|category|best
 * and "Something completely different" (discovery step 2):
 *   away=<top-level category slug> (repeatable, at most 3): leave those out
 */
import {
  LIST_SORTS,
  SHUFFLE_CODE,
  MAX_AWAY,
  MAX_FILTER_VALUES,
  type ListContext,
  type ListFilters,
  type ListSort,
} from '@cg/core/public';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const FIELD_PARAM = /^f\.([a-z0-9]+(?:-[a-z0-9]+)*)(\.min|\.max)?$/;

const uniqueSlugs = (values: string[]) =>
  [...new Set(values.map((v) => v.trim()).filter((v) => SLUG.test(v)))].slice(0, MAX_FILTER_VALUES);

/** The filters and sort in an address; values that make no sense are ignored. */
export function listOptionsFromUrl(url: URL): {
  filters?: ListFilters;
  sort?: ListSort;
  shuffle?: { code: string; n: number };
  away?: string[];
} {
  const p = url.searchParams;
  const filters: ListFilters = {};
  const cats = uniqueSlugs(p.getAll('cat'));
  if (cats.length) filters.categories = cats;
  const tags = uniqueSlugs(p.getAll('tag'));
  if (tags.length) filters.tags = tags;
  const from = p.get('from') ?? '';
  if (MONTH.test(from)) filters.from = from;
  const to = p.get('to') ?? '';
  if (MONTH.test(to)) filters.to = to;
  const fields = new Map<string, { key: string; value?: string; min?: number; max?: number }>();
  for (const [name, raw] of p) {
    const m = FIELD_PARAM.exec(name);
    const v = raw.trim();
    if (!m?.[1] || !v || v.length > 200) continue;
    const f = fields.get(m[1]) ?? { key: m[1] };
    if (!m[2]) f.value = v;
    else {
      const n = Number(v);
      if (!Number.isFinite(n)) continue;
      if (m[2] === '.min') f.min = n;
      else f.max = n;
    }
    fields.set(m[1], f);
  }
  if (fields.size) filters.fields = [...fields.values()].slice(0, MAX_FILTER_VALUES);
  const sortParam = p.get('sort') ?? '';
  const sort = (LIST_SORTS as readonly string[]).includes(sortParam)
    ? (sortParam as ListSort)
    : undefined;
  // Shuffle mode (D-83): the code and which surprise this is.
  const code = p.get('shuffle') ?? '';
  const n = Number.parseInt(p.get('n') ?? '1', 10);
  const shuffle = SHUFFLE_CODE.test(code)
    ? { code, n: Number.isFinite(n) ? Math.min(Math.max(n, 1), 100_000) : 1 }
    : undefined;
  const away = uniqueSlugs(p.getAll('away')).slice(0, MAX_AWAY);
  return {
    ...(Object.keys(filters).length ? { filters } : {}),
    ...(sort ? { sort } : {}),
    ...(shuffle ? { shuffle } : {}),
    ...(away.length ? { away } : {}),
  };
}

export function contextFromUrl(url: URL): ListContext {
  const q = (url.searchParams.get('q') ?? '').trim();
  const cat = url.searchParams.get('in') ?? '';
  const options = listOptionsFromUrl(url);
  if (q)
    return cat
      ? { kind: 'search', q, category: cat, ...options }
      : { kind: 'search', q, ...options };
  if (cat) {
    return {
      kind: 'category',
      slug: cat,
      descendants: url.searchParams.get('sub') !== '0',
      ...options,
    };
  }
  return { kind: 'all', ...options };
}

/** The filters and sort as address parameters (stable order). */
export function appendListOptions(p: URLSearchParams, ctx: ListContext): void {
  const f = ctx.filters;
  for (const c of f?.categories ?? []) p.append('cat', c);
  for (const t of f?.tags ?? []) p.append('tag', t);
  if (f?.from) p.set('from', f.from);
  if (f?.to) p.set('to', f.to);
  for (const field of f?.fields ?? []) {
    if (field.value !== undefined) p.set(`f.${field.key}`, field.value);
    if (field.min !== undefined) p.set(`f.${field.key}.min`, String(field.min));
    if (field.max !== undefined) p.set(`f.${field.key}.max`, String(field.max));
  }
  for (const a of ctx.away ?? []) p.append('away', a);
  if (ctx.sort) p.set('sort', ctx.sort);
  if (ctx.shuffle) {
    p.set('shuffle', ctx.shuffle.code);
    p.set('n', String(ctx.shuffle.n));
  }
}

/** The list without its sort or shuffle: the scope "Surprise me" shuffles (D-83). */
export function listScope(ctx: ListContext): ListContext {
  const rest: ListContext = { ...ctx };
  delete rest.sort;
  delete rest.shuffle;
  return rest;
}

/** The scope's query string (see listScope). */
export function scopeQuery(ctx: ListContext): string {
  return contextQuery(listScope(ctx));
}

/**
 * "Something completely different" (discovery step 2): a new shuffle of the
 * public items filed under none of this item's top-level categories. Plain
 * link to /shuffle (limited per visitor, D-105, never cached); the item's
 * own page data only, so it is the same for every visitor.
 */
export function differentHref(item: {
  categories: Array<{ trail: Array<{ slug: string }> }>;
}): string {
  const tops = [
    ...new Set(item.categories.flatMap((c) => (c.trail[0] ? [c.trail[0].slug] : []))),
  ].slice(0, MAX_AWAY);
  const p = new URLSearchParams();
  for (const t of tops) p.append('away', t);
  const s = p.toString();
  return s ? `/shuffle?${s}` : '/shuffle';
}

/** Any filter set (sort aside). */
export function hasListFilters(ctx: ListContext): boolean {
  const f = ctx.filters;
  return Boolean(
    f && (f.categories?.length || f.tags?.length || f.from || f.to || f.fields?.length),
  );
}

/** Query string (with leading "?", or "") that carries the context. */
export function contextQuery(ctx: ListContext): string {
  const p = new URLSearchParams();
  if (ctx.kind === 'search') {
    p.set('q', ctx.q);
    if (ctx.category) p.set('in', ctx.category);
  } else if (ctx.kind === 'category') {
    p.set('in', ctx.slug);
    if (!ctx.descendants) p.set('sub', '0');
  }
  appendListOptions(p, ctx);
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function itemHref(slug: string, ctx: ListContext): string {
  return `/item/${encodeURIComponent(slug)}${contextQuery(ctx)}`;
}

/** 1-based page number from `?page=`, clamped. */
export function pageFromUrl(url: URL, max = 1000): number {
  const n = Number.parseInt(url.searchParams.get('page') ?? '1', 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), max) : 1;
}

export const PAGE_SIZE = 24;

/**
 * How a list is shown (PUB-02, D-81): the vertical feed, a grid of covers, a
 * list (small cover, title, date, categories) or masonry (covers at their
 * own heights, reading left to right).
 */
export const LIST_VIEWS = ['feed', 'grid', 'list', 'masonry'] as const;
export type ListView = (typeof LIST_VIEWS)[number];

/** Each view's name, as the view switch and the phone's "Feed · Filter" button show it. */
export const LIST_VIEW_LABELS: Record<ListView, string> = {
  feed: 'Feed',
  grid: 'Grid',
  list: 'List',
  masonry: 'Masonry',
};

export function viewFromUrl(url: URL, fallback: ListView): ListView {
  const v = url.searchParams.get('view');
  return (LIST_VIEWS as readonly string[]).includes(v ?? '') ? (v as ListView) : fallback;
}

/** Items per page in the feed layout (more load as you scroll). */
export const FEED_PAGE_SIZE = 6;

/**
 * A list address naming a renamed or merged tag (D-84) answers with a 301 to
 * the same address with the tag's current name; null when there is none.
 */
export async function oldTagRedirect(
  url: URL,
  lookup: (slug: string) => Promise<string | null>,
): Promise<Response | null> {
  const tags = url.searchParams.getAll('tag');
  if (tags.length === 0) return null;
  // Every tag at once: one round trip however many there are (NFR-01).
  const found = await Promise.all(tags.map((t) => lookup(t)));
  const next = tags.map((t, i) => found[i] ?? t);
  if (!next.some((to, i) => to !== tags[i])) return null;
  const target = new URL(url);
  target.searchParams.delete('tag');
  for (const t of next) target.searchParams.append('tag', t);
  return new Response(null, {
    status: 301,
    headers: { location: `${target.pathname}${target.search}` },
  });
}
