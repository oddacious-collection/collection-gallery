/**
 * The admin item list's filters, sorts and search (ADM-10, ADM-12, D-85).
 *
 * Everything lives in the page address, so a filtered list is a link. The
 * text search is a plain admin-only query over every text an item has
 * (title, description, notes, the original caption, URL name, every custom
 * field value, tag and category names); it never touches the public search
 * index (INV-1). At a few thousand items a scan is cheap (INV-6).
 *
 * Only the admin Worker may import this module.
 */
import { getTableColumns, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { ITEM_STATUSES, items } from '../db/schema.ts';
import { ULID_PATTERN } from '../ids.ts';
import { sortTagNames } from '../tag-order.ts';
import { slices } from './db-util.ts';

export const ADMIN_LIST_VIEWS = ['all', 'draft', 'public', 'private', 'wishlist', 'trash'] as const;
export const ADMIN_LIST_SORTS = [
  'updated',
  'newest',
  'created',
  'posted',
  'title',
  'price',
  'bought',
  'value',
] as const;
export const ADMIN_LIST_MISSING = ['alt', 'photo', 'category', 'tags'] as const;
export const ADMIN_LIST_PAGE = 100;
/**
 * The item list's "Per page" choices (D-208). The address keeps the choice
 * (`size=`), so the editor's way back (Train 12) returns to the same size;
 * a fresh visit shows {@link ADMIN_LIST_PAGE}.
 */
export const ADMIN_LIST_SIZES = [25, 50, 100, 200] as const;

const id = z.string().regex(ULID_PATTERN);
const day = z.iso.date();
/** "2024", "2024-05" or "2024-05-31" (the posted-date range). */
const looseDate = z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/);
const money = z.coerce.number().min(0).max(10_000_000_000);
const blankToUndefined = (v: unknown) => (v === '' || v === null ? undefined : v);

export const AdminListQuery = z.object({
  view: z.enum(ADMIN_LIST_VIEWS).catch('all'),
  q: z.string().trim().max(200).optional(),
  category: id.optional(),
  /** With a category: only items filed in it, not in its subcategories. */
  direct: z.literal('1').optional(),
  tag: id.optional(),
  parting: z.literal('1').optional(),
  missing: z.enum(ADMIN_LIST_MISSING).optional(),
  /** Marked "Needs fixing" (fix-marks.ts). */
  fix: z.literal('1').optional(),
  priceMin: money.optional(),
  priceMax: money.optional(),
  valueMin: money.optional(),
  valueMax: money.optional(),
  boughtFrom: day.optional(),
  boughtTo: day.optional(),
  postedFrom: looseDate.optional(),
  postedTo: looseDate.optional(),
  field: id.optional(),
  fieldValue: z.string().trim().max(200).optional(),
  sort: z.enum(ADMIN_LIST_SORTS).catch('updated'),
  dir: z.enum(['asc', 'desc']).catch('desc'),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
  /** Items per page on the item list (D-208); the scroll and browse pages have their own. */
  size: z.coerce
    .number()
    .int()
    .refine((n) => (ADMIN_LIST_SIZES as readonly number[]).includes(n))
    .optional(),
});
export type AdminListQuery = z.infer<typeof AdminListQuery>;

const PARAMS = {
  view: 'view',
  q: 'q',
  category: 'cat',
  direct: 'direct',
  tag: 'tag',
  parting: 'parting',
  missing: 'missing',
  fix: 'fix',
  priceMin: 'price_min',
  priceMax: 'price_max',
  valueMin: 'value_min',
  valueMax: 'value_max',
  boughtFrom: 'bought_from',
  boughtTo: 'bought_to',
  postedFrom: 'posted_from',
  postedTo: 'posted_to',
  field: 'field',
  fieldValue: 'field_value',
  sort: 'sort',
  dir: 'dir',
  page: 'page',
  size: 'size',
} as const satisfies Record<keyof AdminListQuery, string>;

/** What a page shows when its address doesn't say: the view and the sort. */
interface ListDefaults {
  path: string;
  view: AdminListQuery['view'];
  sort: AdminListQuery['sort'];
}
const LIST_DEFAULTS: ListDefaults = { path: '/items', view: 'all', sort: 'updated' };
/**
 * The review scroll (/review/scroll) reads the same filters, but starts at
 * the drafts, newest first (owner, 2026-12-06).
 */
const SCROLL_DEFAULTS: ListDefaults = { path: '/review/scroll', view: 'draft', sort: 'newest' };

function parseWith(params: URLSearchParams, defaults: ListDefaults): AdminListQuery {
  const raw: Record<string, unknown> = { view: defaults.view, sort: defaults.sort };
  for (const [key, name] of Object.entries(PARAMS)) {
    const v = blankToUndefined(params.get(name));
    if (v === undefined) continue;
    const one = AdminListQuery.shape[key as keyof AdminListQuery].safeParse(v);
    if (one.success) raw[key] = one.data;
  }
  return AdminListQuery.parse(raw);
}

function hrefWith(
  q: AdminListQuery,
  change: Partial<AdminListQuery>,
  defaults: ListDefaults,
): string {
  const next = { ...q, ...change };
  const out = new URLSearchParams();
  for (const [key, name] of Object.entries(PARAMS)) {
    const v = next[key as keyof AdminListQuery];
    if (v === undefined) continue;
    if (key === 'view' && v === defaults.view) continue;
    if (key === 'sort' && v === defaults.sort) continue;
    if (key === 'dir' && v === 'desc') continue;
    if (key === 'page' && v === 1) continue;
    // Only the item list pages by `size`; the default needs no mention.
    if (key === 'size' && (defaults !== LIST_DEFAULTS || v === ADMIN_LIST_PAGE)) continue;
    // "Filed directly here" means nothing without a category.
    if (key === 'direct' && next.category === undefined) continue;
    out.set(name, String(v));
  }
  const qs = out.toString();
  return qs ? `${defaults.path}?${qs}` : defaults.path;
}

/**
 * The list query from the page address. A value that doesn't make sense is
 * dropped (the list just isn't filtered by it), never an error page.
 */
export function parseAdminListQuery(params: URLSearchParams): AdminListQuery {
  return parseWith(params, LIST_DEFAULTS);
}

/** How many items a page of the item list shows. */
export function adminListPageSize(q: AdminListQuery): number {
  return q.size ?? ADMIN_LIST_PAGE;
}

/** The address of the list with `change` applied (undefined removes a value). */
export function adminListHref(q: AdminListQuery, change: Partial<AdminListQuery> = {}): string {
  return hrefWith(q, change, LIST_DEFAULTS);
}

/** The review scroll's query: the list's filters, starting at drafts, newest first. */
export function parseScrollQuery(params: URLSearchParams): AdminListQuery {
  return parseWith(params, SCROLL_DEFAULTS);
}

/** The address of the review scroll with `change` applied. */
export function scrollHref(q: AdminListQuery, change: Partial<AdminListQuery> = {}): string {
  return hrefWith(q, change, SCROLL_DEFAULTS);
}

/** Any filter beyond the view tabs. */
export function hasAdminFilters(q: AdminListQuery): boolean {
  return (
    q.q !== undefined ||
    q.category !== undefined ||
    q.tag !== undefined ||
    q.parting !== undefined ||
    q.missing !== undefined ||
    q.fix !== undefined ||
    q.priceMin !== undefined ||
    q.priceMax !== undefined ||
    q.valueMin !== undefined ||
    q.valueMax !== undefined ||
    q.boughtFrom !== undefined ||
    q.boughtTo !== undefined ||
    q.postedFrom !== undefined ||
    q.postedTo !== undefined ||
    q.field !== undefined
  );
}

/** The end of a "YYYY", "YYYY-MM" or "YYYY-MM-DD" period, as an ISO bound. */
function periodEnd(v: string): string {
  if (v.length === 4) return `${v}-12-31T23:59:59.999Z`;
  if (v.length === 7) {
    const [y, m] = v.split('-').map(Number);
    const last = new Date(Date.UTC(y ?? 0, m ?? 1, 0)).getUTCDate();
    return `${v}-${String(last).padStart(2, '0')}T23:59:59.999Z`;
  }
  return `${v}T23:59:59.999Z`;
}

/**
 * The current estimate (ADM-13): the latest valuation by date, then by when
 * it was entered. A correlated lookup per item, on the valuations index.
 */
const ESTIMATE_SQL = `(SELECT v.value_cents FROM valuations v WHERE v.item_id = items.id
  ORDER BY v.date DESC, v.created_at DESC, v.id DESC LIMIT 1)`;
const estimate = sql.raw(ESTIMATE_SQL);

const contains = (column: SQL, needle: string) =>
  sql`instr(lower(${column}), lower(${needle})) > 0`;

function conditions(q: AdminListQuery): SQL[] {
  const where: SQL[] = [];
  if (q.view === 'trash') where.push(sql`items.deleted_at IS NOT NULL`);
  else where.push(sql`items.deleted_at IS NULL`);
  if (q.view === 'wishlist') where.push(sql`items.kind = 'wishlist'`);
  if ((ITEM_STATUSES as readonly string[]).includes(q.view)) {
    where.push(sql`items.status = ${q.view} AND items.kind = 'owned'`);
  }
  if (q.q) {
    const t = q.q;
    where.push(sql`(
      ${contains(sql`items.title`, t)} OR ${contains(sql`items.description`, t)}
      OR ${contains(sql`items.notes`, t)} OR ${contains(sql`coalesce(items.source_caption, '')`, t)}
      OR ${contains(sql`items.slug`, t)}
      OR EXISTS (SELECT 1 FROM item_field_values v WHERE v.item_id = items.id AND ${contains(sql`v.value`, t)})
      OR EXISTS (SELECT 1 FROM item_tags it JOIN tags tg ON tg.id = it.tag_id
                 WHERE it.item_id = items.id AND tg.deleted_at IS NULL AND ${contains(sql`tg.name`, t)})
      OR EXISTS (SELECT 1 FROM item_categories ic JOIN categories c ON c.id = ic.category_id
                 WHERE ic.item_id = items.id AND ${contains(sql`c.name`, t)}))`);
  }
  if (q.category && q.direct) {
    where.push(sql`EXISTS (SELECT 1 FROM item_categories ic
      WHERE ic.item_id = items.id AND ic.category_id = ${q.category})`);
  } else if (q.category) {
    where.push(sql`EXISTS (SELECT 1 FROM item_categories ic
      JOIN category_closure cc ON cc.descendant_id = ic.category_id
      WHERE ic.item_id = items.id AND cc.ancestor_id = ${q.category})`);
  }
  if (q.fix) where.push(sql`EXISTS (SELECT 1 FROM item_fix_marks f WHERE f.item_id = items.id)`);
  if (q.tag) {
    where.push(
      sql`EXISTS (SELECT 1 FROM item_tags it WHERE it.item_id = items.id AND it.tag_id = ${q.tag})`,
    );
  }
  if (q.parting) where.push(sql`items.open_to_parting = 1`);
  if (q.missing === 'alt') {
    where.push(sql`EXISTS (SELECT 1 FROM media m WHERE m.item_id = items.id
      AND m.deleted_at IS NULL AND trim(m.alt_text) = '')`);
  } else if (q.missing === 'photo') {
    where.push(
      sql`NOT EXISTS (SELECT 1 FROM media m WHERE m.item_id = items.id AND m.deleted_at IS NULL)`,
    );
  } else if (q.missing === 'category') {
    where.push(sql`NOT EXISTS (SELECT 1 FROM item_categories ic WHERE ic.item_id = items.id)`);
  } else if (q.missing === 'tags') {
    // A tag in the trash doesn't count (D-84): it shows nowhere.
    where.push(sql`NOT EXISTS (SELECT 1 FROM item_tags it JOIN tags tg ON tg.id = it.tag_id
      WHERE it.item_id = items.id AND tg.deleted_at IS NULL)`);
  }
  if (q.priceMin !== undefined) {
    where.push(sql`items.purchase_price_cents >= ${Math.round(q.priceMin * 100)}`);
  }
  if (q.priceMax !== undefined) {
    where.push(sql`items.purchase_price_cents <= ${Math.round(q.priceMax * 100)}`);
  }
  if (q.valueMin !== undefined) {
    where.push(sql`${estimate} >= ${Math.round(q.valueMin * 100)}`);
  }
  if (q.valueMax !== undefined) {
    where.push(sql`${estimate} <= ${Math.round(q.valueMax * 100)}`);
  }
  if (q.boughtFrom) where.push(sql`items.purchase_date >= ${q.boughtFrom}`);
  if (q.boughtTo) where.push(sql`items.purchase_date <= ${q.boughtTo}`);
  if (q.postedFrom) where.push(sql`items.posted_at >= ${q.postedFrom}`);
  if (q.postedTo) where.push(sql`items.posted_at <= ${periodEnd(q.postedTo)}`);
  if (q.field) {
    where.push(
      q.fieldValue
        ? sql`EXISTS (SELECT 1 FROM item_field_values v WHERE v.item_id = items.id
            AND v.field_id = ${q.field} AND ${contains(sql`v.value`, q.fieldValue)})`
        : sql`EXISTS (SELECT 1 FROM item_field_values v WHERE v.item_id = items.id AND v.field_id = ${q.field})`,
    );
  }
  return where;
}

const SORT_SQL: Record<AdminListQuery['sort'], string> = {
  updated: 'items.updated_at',
  // When it was published here, else first posted elsewhere (an imported
  // draft's Instagram date, D-206), else when it was added.
  newest: 'coalesce(items.posted_at, items.original_posted_at, items.created_at)',
  created: 'items.created_at',
  posted: 'items.posted_at',
  title: 'lower(items.title)',
  price: 'items.purchase_price_cents',
  bought: 'items.purchase_date',
  value: ESTIMATE_SQL,
};

/** An item, plus its current estimate in cents (null without valuations). */
export type AdminListRow = typeof items.$inferSelect & { estimateCents: number | null };

/** One page of the filtered, sorted list, and how many items match in all. */
export async function searchAdminItems(
  d1: D1Database,
  q: AdminListQuery,
  pageSize = ADMIN_LIST_PAGE,
): Promise<{ rows: AdminListRow[]; total: number }> {
  const db = drizzle(d1);
  const where = sql.join(conditions(q), sql` AND `);
  const column = sql.raw(SORT_SQL[q.sort]);
  const dir = sql.raw(q.dir === 'asc' ? 'ASC' : 'DESC');
  // Items without a value for the sort column go last either way.
  const order = sql`${column} IS NULL, ${column} ${dir}, items.id ${dir}`;
  const offset = (q.page - 1) * pageSize;
  const [rows, counted] = await Promise.all([
    db
      .select({ ...getTableColumns(items), estimateCents: sql<number | null>`${estimate}` })
      .from(items)
      .where(where)
      .orderBy(order)
      .limit(pageSize)
      .offset(offset),
    db.get<{ n: number }>(sql`SELECT count(*) AS n FROM items WHERE ${where}`),
  ]);
  return { rows, total: counted?.n ?? 0 };
}

/** The live tags of each listed item, A–Z (D-92): the bulk bar's "Remove a tag" list. */
export async function tagNamesForItems(
  d1: D1Database,
  itemIds: readonly string[],
): Promise<Map<string, string[]>> {
  const db = drizzle(d1);
  const out = new Map<string, string[]>();
  for (const part of slices(itemIds)) {
    const rows = await db.all<{ itemId: string; name: string }>(sql`
      SELECT it.item_id AS itemId, t.name AS name
      FROM item_tags it JOIN tags t ON t.id = it.tag_id AND t.deleted_at IS NULL
      WHERE it.item_id IN (${sql.join(
        part.map((id) => sql`${id}`),
        sql`, `,
      )})`);
    for (const r of rows) out.set(r.itemId, [...(out.get(r.itemId) ?? []), r.name]);
  }
  for (const [id, names] of out) out.set(id, sortTagNames(names));
  return out;
}
