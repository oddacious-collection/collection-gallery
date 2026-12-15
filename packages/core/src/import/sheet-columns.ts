/**
 * The columns of the spreadsheet export and import (IMP-06, D-71), shared by
 * the admin Worker and the browser that reads the file.
 */
export const SHEET_COLUMNS = [
  'id',
  'slug',
  'title',
  'description',
  'kind',
  'status',
  'posted_at',
  'original_posted_at',
  'license',
  'watermark',
  'purchase_price_usd',
  'purchase_date',
  'open_to_parting',
  'notes',
  'categories',
  'tags',
  'source_caption',
  'suggested_tags',
  'import_key',
  'created_at',
  'updated_at',
] as const;
export type SheetColumn = (typeof SHEET_COLUMNS)[number];

/**
 * D-79: one more column per custom field, `field:<key>` (the field's address
 * name). A field with several values is a list column. Retired fields aren't
 * exported; their values stay in the database and the archive.
 */
export const FIELD_COLUMN_PREFIX = 'field:';
export type FieldColumn = `field:${string}`;
export type SheetKey = SheetColumn | FieldColumn;
const KNOWN_COLUMNS = new Set<string>(SHEET_COLUMNS);
const FIELD_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function isFieldColumn(s: string): s is FieldColumn {
  return (
    s.startsWith(FIELD_COLUMN_PREFIX) &&
    s.length <= 100 &&
    FIELD_KEY.test(s.slice(FIELD_COLUMN_PREFIX.length))
  );
}
export function isSheetKey(s: string): s is SheetKey {
  return KNOWN_COLUMNS.has(s) || isFieldColumn(s);
}
/** Field columns are allowed besides the fixed ones, up to this many. */
export const MAX_FIELD_COLUMNS = 200;
/** Shown in exports, never changed by an import. */
export const READ_ONLY_COLUMNS: readonly SheetColumn[] = ['import_key', 'created_at', 'updated_at'];
/** Columns holding several values: arrays in JSON, "; "-separated in CSV. */
export const LIST_COLUMNS: readonly SheetColumn[] = ['categories', 'tags', 'suggested_tags'];
export const LIST_SEPARATOR = '; ';
/** Rows per preview request (the browser also keeps each request under 1 MB). */
export const SHEET_BATCH = 50;
/**
 * Rows per apply request. Saving a row through the item functions takes about
 * 18 D1 queries, and a Worker request may make at most 1,000 (Workers Paid;
 * a batch counts as one): 50 rows came to 902, too close. 10 rows ≈ 180.
 */
export const SHEET_APPLY_BATCH = 10;
