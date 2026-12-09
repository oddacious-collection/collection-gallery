/**
 * Custom fields (ADM-08, §4.4; D-78, D-79).
 *
 * A field is defined once (name, type, visibility, choices) and categories
 * pick the fields that apply; a pick applies to the category's subcategories
 * too (CNT-04). An item shows each applicable field once.
 *
 * Nothing is lost by accident (D-78, INV-2):
 * - a field that holds values can't be deleted, only retired (the database
 *   enforces it too: values RESTRICT the delete);
 * - a type change is refused unless every value converts;
 * - removing a choice that's in use, or turning off "several values" while an
 *   item has several, is refused;
 * - values of fields that no longer apply to an item are kept, hidden;
 * - value changes are in the item's revision history.
 *
 * Private never leaks (INV-1): visibility only matters to the public
 * data-access layer, which shows public, live, applicable fields of public
 * items. Making a field public needs the owner to confirm how many public
 * items will start showing it.
 *
 * Only the admin Worker may import this module.
 */
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import {
  FIELD_TYPES,
  FIELD_VISIBILITIES,
  categories,
  categoryFields,
  fieldDefinitions,
  itemFieldValues,
} from '../db/schema.ts';
import { ulid } from '../ids.ts';
import { slugify, uniqueSlug } from '../slug.ts';
import { audit, run, slices, type Db, type Op } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { itemFieldsChange, type FieldValues } from './items.ts';
import { reindexCategoryOps, reindexFieldOps, reindexItemOps } from './search-index.ts';
import { DESCRIPTION_MAX, hasInvisible, singleLine } from './validation.ts';

export { FIELD_TYPES } from '../db/schema.ts';
export type FieldRow = typeof fieldDefinitions.$inferSelect;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_LABEL_MAX = 100;
export const FIELD_OPTION_MAX = 100;
export const FIELD_MAX_OPTIONS = 100;
export const FIELD_TEXT_MAX = 500;
export const FIELD_URL_MAX = 2_000;
/** Values per field per item, for fields that allow several (D-79). */
export const FIELD_MAX_VALUES = 50;
export const MAX_FIELDS_PER_CATEGORY = 100;

export const FIELD_TYPE_LABEL: Record<FieldType, string> = {
  text: 'Text',
  long_text: 'Long text',
  number: 'Number',
  date: 'Date',
  bool: 'Yes / no',
  select: 'Choice list',
  url: 'Link',
};

const Options = z
  .array(singleLine(FIELD_OPTION_MAX))
  .min(1)
  .max(FIELD_MAX_OPTIONS)
  .refine((o) => new Set(o).size === o.length, 'Each choice must be different.');

function checkShape(
  f: { type?: FieldType; options?: string[] | null; multiple?: boolean },
  ctx: z.RefinementCtx,
): void {
  if (f.type === 'select' && (f.options === undefined || f.options === null)) {
    ctx.addIssue({ code: 'custom', path: ['options'], message: 'A choice list needs choices.' });
  }
  if (f.type !== undefined && f.type !== 'select' && f.options) {
    ctx.addIssue({ code: 'custom', path: ['options'], message: 'Only a choice list has choices.' });
  }
  if (f.multiple && f.type !== undefined && f.type !== 'text') {
    ctx.addIssue({
      code: 'custom',
      path: ['multiple'],
      message: 'Only text fields can hold several values.',
    });
  }
}

export const FieldCreate = z
  .strictObject({
    label: singleLine(FIELD_LABEL_MAX),
    type: z.enum(FIELD_TYPES),
    options: Options.nullable().default(null),
    visibility: z.enum(FIELD_VISIBILITIES).default('admin'),
    multiple: z.boolean().default(false),
  })
  .superRefine(checkShape);
export type FieldCreateInput = z.input<typeof FieldCreate>;

/** Visibility has its own call (it needs a confirmation). */
export const FieldUpdate = z
  .strictObject({
    label: singleLine(FIELD_LABEL_MAX),
    type: z.enum(FIELD_TYPES),
    options: Options.nullable(),
    multiple: z.boolean(),
  })
  .partial();
export type FieldUpdateInput = z.input<typeof FieldUpdate>;

// ------------------------------------------------------------------ values

export type ParsedValue = { ok: true; value: string } | { ok: false; message: string };

const DATE_PATTERN = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

/** A plain decimal, e.g. "-12.5": no exponent, at most 15 + 10 digits. */
function canonicalNumber(raw: string): string | null {
  const t = raw.replace(/[\s,]/g, '');
  const m = /^(-?)(\d{1,15})(?:\.(\d{1,10}))?$/.exec(t);
  if (!m) return null;
  // Leading zeros, keeping one digit (a loop: CodeQL flagged /^0+(?=\d)/).
  const digits = m[2] ?? '0';
  let lead = 0;
  while (lead < digits.length - 1 && digits[lead] === '0') lead++;
  const int = digits.slice(lead);
  // Trailing zeros of the fraction, by loop too (CodeQL flagged /0+$/).
  const fracDigits = m[3] ?? '';
  let end = fracDigits.length;
  while (end > 0 && fracDigits[end - 1] === '0') end--;
  const frac = fracDigits.slice(0, end);
  const body = frac ? `${int}.${frac}` : int;
  return body === '0' ? '0' : `${m[1] ?? ''}${body}`;
}

function validDate(raw: string): boolean {
  const m = DATE_PATTERN.exec(raw);
  if (!m) return false;
  const year = Number(m[1]);
  if (year < 1) return false;
  if (m[2] === undefined) return true;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return false;
  if (m[3] === undefined) return true;
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * One value in its stored, canonical form (D-79): numbers as plain decimals,
 * dates as YYYY, YYYY-MM or YYYY-MM-DD, yes/no as 1 or 0. `raw` is trimmed
 * first; callers treat an empty string as "no value".
 */
export function parseFieldValue(
  field: Pick<FieldRow, 'type' | 'options'>,
  raw: string,
): ParsedValue {
  const v = raw.trim();
  if (hasInvisible(v)) {
    return { ok: false, message: 'contains an invisible character; retype it' };
  }
  switch (field.type) {
    case 'text':
      if (v.length > FIELD_TEXT_MAX)
        return { ok: false, message: `is over ${FIELD_TEXT_MAX} characters` };
      if (/[\r\n]/.test(v)) return { ok: false, message: 'must be one line' };
      return { ok: true, value: v.replace(/\s+/g, ' ') };
    case 'long_text':
      return v.length > DESCRIPTION_MAX
        ? { ok: false, message: `is over ${DESCRIPTION_MAX} characters` }
        : { ok: true, value: v };
    case 'number': {
      const n = canonicalNumber(v);
      return n === null
        ? { ok: false, message: 'is not a number (like 12 or 3.75)' }
        : { ok: true, value: n };
    }
    case 'date':
      return validDate(v)
        ? { ok: true, value: v }
        : { ok: false, message: 'is not a date (a year like 1923, 1923-05 or 1923-05-31)' };
    case 'bool': {
      const lower = v.toLowerCase();
      if (['yes', 'true', '1'].includes(lower)) return { ok: true, value: '1' };
      if (['no', 'false', '0'].includes(lower)) return { ok: true, value: '0' };
      return { ok: false, message: 'must be yes or no' };
    }
    case 'select': {
      const options = parseOptions(field.options);
      return options.includes(v)
        ? { ok: true, value: v }
        : { ok: false, message: `must be one of: ${options.join(', ')}` };
    }
    case 'url': {
      if (v.length > FIELD_URL_MAX) return { ok: false, message: 'is too long' };
      let url: URL;
      try {
        url = new URL(v);
      } catch {
        return { ok: false, message: 'is not a web address (starting https://)' };
      }
      return url.protocol === 'https:' || url.protocol === 'http:'
        ? { ok: true, value: url.href }
        : { ok: false, message: 'must start with https:// or http://' };
    }
  }
}

export function parseOptions(options: string | null): string[] {
  if (!options) return [];
  const parsed = z.array(z.string()).safeParse(JSON.parse(options));
  return parsed.success ? parsed.data : [];
}

/** A stored value as the owner would type it (the editor and the spreadsheet). */
export function displayFieldValue(field: Pick<FieldRow, 'type'>, value: string): string {
  if (field.type === 'bool') return value === '1' ? 'yes' : 'no';
  return value;
}

// ------------------------------------------------------------------ reads

async function getRow(db: Db, fieldId: string): Promise<FieldRow> {
  const [row] = await db
    .select()
    .from(fieldDefinitions)
    .where(eq(fieldDefinitions.id, fieldId))
    .limit(1);
  if (!row) throw new DomainError('not_found');
  return row;
}

export interface FieldSummary extends FieldRow {
  /** Items holding at least one value of this field. */
  itemCount: number;
  categoryIds: string[];
}

/** Every field, retired ones last, each with its use. */
export async function listFields(d1: D1Database): Promise<FieldSummary[]> {
  const db = drizzle(d1);
  const [rows, counts, picks] = await db.batch([
    db.select().from(fieldDefinitions).orderBy(asc(fieldDefinitions.label)),
    db
      .select({
        fieldId: itemFieldValues.fieldId,
        n: sql<number>`count(DISTINCT ${itemFieldValues.itemId})`,
      })
      .from(itemFieldValues)
      .groupBy(itemFieldValues.fieldId),
    db.select().from(categoryFields),
  ]);
  const countOf = new Map(counts.map((c) => [c.fieldId, c.n]));
  const catsOf = new Map<string, string[]>();
  for (const p of picks) catsOf.set(p.fieldId, [...(catsOf.get(p.fieldId) ?? []), p.categoryId]);
  return rows
    .map((r) => ({ ...r, itemCount: countOf.get(r.id) ?? 0, categoryIds: catsOf.get(r.id) ?? [] }))
    .sort((a, b) => Number(a.retiredAt !== null) - Number(b.retiredAt !== null));
}

export async function getField(d1: D1Database, fieldId: string): Promise<FieldSummary> {
  const found = (await listFields(d1)).find((f) => f.id === fieldId);
  if (!found) throw new DomainError('not_found');
  return found;
}

/**
 * How many public items would show this field if it were public: public,
 * owned, not trashed, holding a value, and in a category (or below one)
 * that picks it.
 */
export async function publicItemsWithField(d1: D1Database, fieldId: string): Promise<number> {
  const row = await d1
    .prepare(
      `SELECT count(DISTINCT v.item_id) AS n
       FROM item_field_values v JOIN items i ON i.id = v.item_id
       WHERE v.field_id = ?1 AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL
         AND EXISTS (
           SELECT 1 FROM item_categories ic
           JOIN category_closure cc ON cc.descendant_id = ic.category_id
           JOIN category_fields cf ON cf.category_id = cc.ancestor_id AND cf.field_id = v.field_id
           WHERE ic.item_id = i.id)`,
    )
    .bind(fieldId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** The fields a category picks itself (not inherited), in its order. */
export async function categoryFieldIds(d1: D1Database, categoryId: string): Promise<string[]> {
  const db = drizzle(d1);
  const rows = await db
    .select({ fieldId: categoryFields.fieldId })
    .from(categoryFields)
    .where(eq(categoryFields.categoryId, categoryId))
    .orderBy(asc(categoryFields.position));
  return rows.map((r) => r.fieldId);
}

/**
 * The live fields that apply to an item, each once, in order: the item's
 * categories in tree order, and for each, the picks of its ancestors (from
 * the top) and then its own, in each category's order (CNT-04, D-79).
 */
export async function applicableFields(d1: D1Database, itemId: string): Promise<FieldRow[]> {
  const db = drizzle(d1);
  const [picks, [tree, fields]] = await Promise.all([
    db.all<{ cat: string; anc: string; depth: number; fieldId: string; position: number }>(sql`
      SELECT ic.category_id AS cat, cc.ancestor_id AS anc, cc.depth AS depth,
             cf.field_id AS fieldId, cf.position AS position
      FROM item_categories ic
      JOIN category_closure cc ON cc.descendant_id = ic.category_id
      JOIN category_fields cf ON cf.category_id = cc.ancestor_id
      WHERE ic.item_id = ${itemId}`),
    db.batch([
      db
        .select({ id: categories.id, parentId: categories.parentId })
        .from(categories)
        .orderBy(asc(categories.position), asc(categories.name)),
      db.select().from(fieldDefinitions).where(isNull(fieldDefinitions.retiredAt)),
    ]),
  ]);
  const order = treeOrder(tree);
  const live = new Map(fields.map((f) => [f.id, f]));
  const sorted = [...picks].sort(
    (a, b) =>
      (order.get(a.cat) ?? 0) - (order.get(b.cat) ?? 0) ||
      b.depth - a.depth ||
      a.position - b.position,
  );
  const out: FieldRow[] = [];
  const seen = new Set<string>();
  for (const p of sorted) {
    const f = live.get(p.fieldId);
    if (f && !seen.has(f.id)) {
      seen.add(f.id);
      out.push(f);
    }
  }
  return out;
}

/** Depth-first display order of the category tree (siblings as listed). */
function treeOrder(rows: Array<{ id: string; parentId: string | null }>): Map<string, number> {
  const children = new Map<string | null, string[]>();
  for (const r of rows) children.set(r.parentId, [...(children.get(r.parentId) ?? []), r.id]);
  const order = new Map<string, number>();
  const walk = (parent: string | null) => {
    for (const id of children.get(parent) ?? []) {
      order.set(id, order.size);
      walk(id);
    }
  };
  walk(null);
  return order;
}

export interface ItemFieldsView {
  fields: Array<{ field: FieldRow; values: string[] }>;
  /** Values kept for fields that no longer apply or are retired (D-78). */
  hiddenValueCount: number;
}

/** What the item editor shows. */
export async function itemFieldsView(d1: D1Database, itemId: string): Promise<ItemFieldsView> {
  const db = drizzle(d1);
  const [fields, rows] = await Promise.all([
    applicableFields(d1, itemId),
    db
      .select()
      .from(itemFieldValues)
      .where(eq(itemFieldValues.itemId, itemId))
      .orderBy(asc(itemFieldValues.fieldId), asc(itemFieldValues.position)),
  ]);
  const valuesOf = new Map<string, string[]>();
  for (const r of rows) valuesOf.set(r.fieldId, [...(valuesOf.get(r.fieldId) ?? []), r.value]);
  const shown = new Set(fields.map((f) => f.id));
  return {
    fields: fields.map((field) => ({ field, values: valuesOf.get(field.id) ?? [] })),
    hiddenValueCount: rows.filter((r) => !shown.has(r.fieldId)).length,
  };
}

// ------------------------------------------------------------------ field writes

async function keyTaken(db: Db, key: string): Promise<boolean> {
  const [row] = await db
    .select({ id: fieldDefinitions.id })
    .from(fieldDefinitions)
    .where(eq(fieldDefinitions.key, key))
    .limit(1);
  return row !== undefined;
}

export async function createField(
  d1: D1Database,
  input: FieldCreateInput,
  actor: string,
  now: Date = new Date(),
): Promise<FieldRow> {
  const data = FieldCreate.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  const key = await uniqueSlug(slugify(data.label) || 'field', (c) => keyTaken(db, c));
  const row: FieldRow = {
    id: ulid(now.getTime()),
    key,
    label: data.label,
    type: data.type,
    options: data.options ? JSON.stringify(data.options) : null,
    visibility: data.visibility,
    multiple: data.multiple,
    retiredAt: null,
    createdAt: at,
    updatedAt: at,
  };
  await run(db, [
    db.insert(fieldDefinitions).values(row),
    audit(db, 'field', actor, 'field.create', row.id, { key, type: row.type }, at),
  ]);
  return row;
}

async function fieldValueRows(db: Db, fieldId: string) {
  return db.select().from(itemFieldValues).where(eq(itemFieldValues.fieldId, fieldId));
}

/**
 * Rename, change type, choices or "several values" (D-78). Refused, with
 * examples, when existing values wouldn't survive the change; otherwise the
 * values are rewritten in the new type's form in the same transaction.
 */
export async function updateField(
  d1: D1Database,
  fieldId: string,
  patch: FieldUpdateInput,
  actor: string,
  now: Date = new Date(),
): Promise<FieldRow> {
  const data = FieldUpdate.parse(patch);
  const db = drizzle(d1);
  const at = now.toISOString();
  const current = await getRow(db, fieldId);
  const next: FieldRow = {
    ...current,
    ...(data.label !== undefined ? { label: data.label } : {}),
    ...(data.type !== undefined ? { type: data.type } : {}),
    ...(data.multiple !== undefined ? { multiple: data.multiple } : {}),
    ...(data.options !== undefined
      ? { options: data.options ? JSON.stringify(data.options) : null }
      : {}),
    updatedAt: at,
  };
  if (next.type !== 'select') next.options = null;
  if (next.type !== 'text') next.multiple = false;
  if (next.type === 'select' && parseOptions(next.options).length === 0) {
    throw new DomainError('invalid', {
      issues: [{ path: 'options', message: 'A choice list needs choices.' }],
    });
  }
  if (data.multiple === true && next.type !== 'text') {
    throw new DomainError('invalid', {
      issues: [{ path: 'multiple', message: 'Only text fields can hold several values.' }],
    });
  }

  const ops: Op[] = [];
  const valuesChange =
    next.type !== current.type ||
    next.options !== current.options ||
    next.multiple !== current.multiple;
  if (valuesChange) {
    const rows = await fieldValueRows(db, fieldId);
    if (!next.multiple && rows.some((r) => r.position > 0)) {
      throw new DomainError('conflict', { reasons: ['several_values_in_use'] });
    }
    const bad: string[] = [];
    for (const r of rows) {
      const parsed = parseFieldValue(next, r.value);
      if (!parsed.ok) {
        if (bad.length < 5) bad.push(r.value);
        continue;
      }
      if (parsed.value !== r.value) {
        ops.push(
          db
            .update(itemFieldValues)
            .set({ value: parsed.value })
            .where(
              and(
                eq(itemFieldValues.itemId, r.itemId),
                eq(itemFieldValues.fieldId, r.fieldId),
                eq(itemFieldValues.position, r.position),
              ),
            ),
        );
      }
    }
    if (bad.length > 0) {
      throw new DomainError('conflict', { reasons: ['values_dont_convert'], examples: bad });
    }
  }
  ops.unshift(
    db
      .update(fieldDefinitions)
      .set({
        label: next.label,
        type: next.type,
        options: next.options,
        multiple: next.multiple,
        updatedAt: at,
      })
      .where(eq(fieldDefinitions.id, fieldId)),
  );
  ops.push(
    audit(db, 'field', actor, 'field.update', fieldId, { changed: Object.keys(data) }, at),
    // A type change can rewrite values, and yes/no values aren't indexed.
    ...(valuesChange ? reindexFieldOps(db, fieldId) : []),
  );
  await run(db, ops);
  return next;
}

/**
 * Public or admin-only (CNT-05). Making a field public needs `confirmCount`:
 * the number of public items that will start showing it, as the owner was
 * shown it (D-78). If it changed in between, nothing happens.
 */
export async function setFieldVisibility(
  d1: D1Database,
  fieldId: string,
  visibility: (typeof FIELD_VISIBILITIES)[number],
  confirmCount: number | null,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const at = now.toISOString();
  const current = await getRow(db, fieldId);
  if (current.visibility === visibility) return;
  if (visibility === 'public') {
    const count = await publicItemsWithField(d1, fieldId);
    if (confirmCount !== count) {
      throw new DomainError('conflict', { reasons: ['confirm_count'], count });
    }
  }
  await run(db, [
    db
      .update(fieldDefinitions)
      .set({ visibility, updatedAt: at })
      .where(eq(fieldDefinitions.id, fieldId)),
    audit(db, 'field', actor, 'field.visibility', fieldId, { visibility }, at),
    ...reindexFieldOps(db, fieldId),
  ]);
}

/** Retire (hide, keep values, never public) or bring back (D-78). */
export async function setFieldRetired(
  d1: D1Database,
  fieldId: string,
  retired: boolean,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const at = now.toISOString();
  await getRow(db, fieldId);
  await run(db, [
    db
      .update(fieldDefinitions)
      .set({ retiredAt: retired ? at : null, updatedAt: at })
      .where(eq(fieldDefinitions.id, fieldId)),
    audit(db, 'field', actor, retired ? 'field.retire' : 'field.restore', fieldId, {}, at),
    ...reindexFieldOps(db, fieldId),
  ]);
}

/** Only a field that holds no values can be deleted; others are retired (D-78). */
export async function deleteField(
  d1: D1Database,
  fieldId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const at = now.toISOString();
  await getRow(db, fieldId);
  const [used] = await db
    .select({ n: sql<number>`count(*)` })
    .from(itemFieldValues)
    .where(eq(itemFieldValues.fieldId, fieldId));
  if ((used?.n ?? 0) > 0) throw new DomainError('conflict', { reasons: ['has_values'] });
  await run(db, [
    db.delete(fieldDefinitions).where(eq(fieldDefinitions.id, fieldId)),
    audit(db, 'field', actor, 'field.delete', fieldId, {}, at),
  ]);
}

/**
 * The fields a category picks, in order (replaces its live picks). Picks of
 * retired fields stay as they are, so bringing a field back restores them.
 */
export async function setCategoryFields(
  d1: D1Database,
  categoryId: string,
  fieldIds: string[],
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const ids = z
    .array(z.string().min(1).max(32))
    .max(MAX_FIELDS_PER_CATEGORY)
    .refine((l) => new Set(l).size === l.length, 'A field can be picked once.')
    .parse(fieldIds);
  const db = drizzle(d1);
  const at = now.toISOString();
  const [cat] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.id, categoryId))
    .limit(1);
  if (!cat) throw new DomainError('not_found');
  const fields = await db.select().from(fieldDefinitions);
  const byId = new Map(fields.map((f) => [f.id, f]));
  if (ids.some((i) => byId.get(i)?.retiredAt !== null)) {
    throw new DomainError('invalid', { reason: 'unknown_or_retired_field' });
  }
  const liveIds = fields.filter((f) => f.retiredAt === null).map((f) => f.id);
  await run(db, [
    ...slices(liveIds).map((part) =>
      db
        .delete(categoryFields)
        .where(
          and(eq(categoryFields.categoryId, categoryId), inArray(categoryFields.fieldId, part)),
        ),
    ),
    ...ids.map((fieldId, position) =>
      db.insert(categoryFields).values({ categoryId, fieldId, position }),
    ),
    audit(db, 'category', actor, 'category.fields', categoryId, { fieldIds: ids }, at),
    // Every item filed under this category may gain or lose fields.
    ...reindexCategoryOps(db, categoryId),
  ]);
}

// ------------------------------------------------------------------ item values

export const ItemFieldsInput = z.record(
  z.string().min(1).max(32),
  z.union([z.string(), z.array(z.string()).max(FIELD_MAX_VALUES)]),
);
export type ItemFieldsInputType = z.input<typeof ItemFieldsInput>;

/**
 * Set an item's values for the given fields (others are left alone). Each
 * field must apply to the item; an empty value removes it. Written with a
 * revision and an audit entry in one transaction (D-78).
 */
export async function setItemFieldValues(
  d1: D1Database,
  itemId: string,
  input: ItemFieldsInputType,
  actor: string,
  now: Date = new Date(),
): Promise<FieldValues> {
  const data = ItemFieldsInput.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  const change = await itemFieldsChange(db, itemId, at);
  const applicable = new Map((await applicableFields(d1, itemId)).map((f) => [f.id, f]));

  // The path is the field's id (the name of its box in the item editor, so
  // the admin shows the issue under it); the label names it in words.
  const issues: Array<{ path: string; message: string; label?: string }> = [];
  const next = new Map(Object.entries(change.values));
  for (const [fieldId, raw] of Object.entries(data)) {
    const field = applicable.get(fieldId);
    if (!field) {
      issues.push({ path: fieldId, message: "doesn't apply to this item's categories" });
      continue;
    }
    const list = (Array.isArray(raw) ? raw : [raw]).map((s) => s.trim()).filter(Boolean);
    if (!field.multiple && list.length > 1) {
      issues.push({ path: fieldId, label: field.label, message: 'takes one value' });
      continue;
    }
    const parsed: string[] = [];
    for (const v of list) {
      const p = parseFieldValue(field, v);
      if (p.ok) parsed.push(p.value);
      else {
        issues.push({
          path: fieldId,
          label: field.label,
          message: `"${v.slice(0, 40)}" ${p.message}`,
        });
      }
    }
    if (parsed.length > 0) next.set(fieldId, parsed);
    else next.delete(fieldId);
  }
  if (issues.length > 0) throw new DomainError('invalid', { issues });

  const changed = Object.keys(data).filter(
    (k) => JSON.stringify(change.values[k] ?? []) !== JSON.stringify(next.get(k) ?? []),
  );
  if (changed.length === 0) return Object.fromEntries(next);
  // Snapshot in field order, as readRelations returns it.
  const ordered: FieldValues = Object.fromEntries(
    [...next.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  await run(db, [
    ...changed.map((fieldId) =>
      db
        .delete(itemFieldValues)
        .where(and(eq(itemFieldValues.itemId, itemId), eq(itemFieldValues.fieldId, fieldId))),
    ),
    ...changed.flatMap((fieldId) =>
      (next.get(fieldId) ?? []).map((value, position) =>
        db.insert(itemFieldValues).values({ itemId, fieldId, position, value }),
      ),
    ),
    ...change.ops(ordered),
    audit(db, 'item', actor, 'item.fields', itemId, { changed }, at),
    ...reindexItemOps(db, itemId),
  ]);
  return ordered;
}

/** An item's stored values by field id, in position order. */
export async function readItemFieldValues(d1: D1Database, itemId: string): Promise<FieldValues> {
  const db = drizzle(d1);
  const rows = await db
    .select()
    .from(itemFieldValues)
    .where(eq(itemFieldValues.itemId, itemId))
    .orderBy(asc(itemFieldValues.fieldId), asc(itemFieldValues.position));
  const out: FieldValues = {};
  for (const r of rows) (out[r.fieldId] ??= []).push(r.value);
  return out;
}

/** The live fields that apply to an item in these categories (CNT-04). */
export async function applicableFieldIdsFor(
  d1: D1Database,
  categoryIds: readonly string[],
): Promise<Set<string>> {
  const db = drizzle(d1);
  const out = new Set<string>();
  for (const part of slices(categoryIds)) {
    const rows = await db.all<{ fieldId: string }>(sql`
      SELECT DISTINCT cf.field_id AS fieldId
      FROM category_closure cc
      JOIN category_fields cf ON cf.category_id = cc.ancestor_id
      JOIN field_definitions f ON f.id = cf.field_id AND f.retired_at IS NULL
      WHERE cc.descendant_id IN (${sql.join(
        part.map((c) => sql`${c}`),
        sql`, `,
      )})`);
    for (const r of rows) out.add(r.fieldId);
  }
  return out;
}
