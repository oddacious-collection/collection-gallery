/**
 * Moving the collection from staging to production (M7 step 6, D-69,
 * D-113 (13), D-120, D-129). Used only by `scripts/move-to-production.ts`;
 * never imported by a Worker (not exported from the backup index).
 *
 * The move loads staging's content into a scratch local database with the
 * restore code (restore.ts), then takes out what must not move, checks the
 * result, and only then writes it to production. This module holds the parts
 * that decide what is taken out:
 *
 * - **Test rows (D-56).** The privacy suite's planted rows carry fixed
 *   markers (IDs `01SENT…`, private keys `0sentkey…`, text `SENTINEL-SQL…`,
 *   a hashtag rule and a setting of their own). Every row of a moving table
 *   with a marker in any text column is deleted, children before parents.
 *   Afterwards a scan of every table must find no marker at all.
 * - **Settings that belong to staging:** the "seen through" date of staging's
 *   test messages (they stay behind) and staging's rebuild marker.
 * - **The owner's drops:** rows marked "drop" in the "What will move"
 *   spreadsheet (Tools → What will move), deleted with their children
 *   (ON DELETE CASCADE) and their audit entries.
 *
 * Tables that don't move (D-113 (13): messages, analytics, security events,
 * like data, unfinished uploads) are never read from staging at all.
 */
import { MOVE_CSV_COLUMNS, MOVE_TABLES } from '../admin/move-report.ts';
import { readCsv } from '../import/csv.ts';

/** The content tables that move, in name order. */
export const MOVING_TABLES: readonly string[] = Object.entries(MOVE_TABLES)
  .filter(([, t]) => t.rule === 'moves')
  .map(([name]) => name)
  .sort();

/**
 * Text that only the privacy suite's planted rows contain (tests/leak/sentinels.sql).
 * Matched case-sensitively, anywhere in any text column.
 */
export const SENTINEL_MARKERS: readonly string[] = [
  '01SENT',
  '0sentkey',
  'SENTINEL-SQL',
  'sentinel-sql',
  'sentinelsql',
  'sentinel_admin_setting',
];

/**
 * Settings rows that stay on staging: when staging's (test) messages were
 * last read (those messages stay behind), staging's "rebuild every public
 * file" progress marker, and the privacy suite's own setting.
 */
export const SETTINGS_LEFT_BEHIND: readonly string[] = [
  'messages_seen_through',
  'rebuild_public_files',
  'sentinel_admin_setting',
];

/**
 * Tables whose planted rows always have an `id` starting `01SENT`. A row in
 * one of them that carries a marker but has a real ID means real content
 * mentions a test marker: the move stops for a person to look, rather than
 * delete it.
 */
export const SENTINEL_ID_TABLES: readonly string[] = [
  'items',
  'media',
  'categories',
  'tags',
  'field_definitions',
  'valuations',
  'provenance_events',
  'documents',
  'permission_grants',
  'inbox_photos',
  'item_revisions',
];

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** One row's text columns joined, for the marker test. */
function rowText(textColumns: readonly string[]): string {
  return textColumns.map((c) => `ifnull(${ident(c)}, '')`).join(' || char(31) || ');
}

/** SQL condition: some text column of the row holds a marker. */
export function markerCondition(textColumns: readonly string[]): string {
  if (textColumns.length === 0) return '0';
  const text = rowText(textColumns);
  return `(${SENTINEL_MARKERS.map((m) => `instr(${text}, '${m}') > 0`).join(' OR ')})`;
}

/** Counts a table's rows carrying a marker. */
export function markerCountSql(table: string, textColumns: readonly string[]): string {
  return `SELECT count(*) AS n FROM ${ident(table)} WHERE ${markerCondition(textColumns)}`;
}

/** Rows with a marker but a real ID, in a table where planted rows always start `01SENT`. */
export function suspiciousMarkerSql(table: string, textColumns: readonly string[]): string {
  return `SELECT count(*) AS n FROM ${ident(table)} WHERE ${markerCondition(textColumns)} AND substr(id, 1, 6) <> '01SENT'`;
}

/**
 * Deletes every planted row. `order` is the restore's load order (parents
 * first); deleting in reverse removes children before their parents, so no
 * `ON DELETE RESTRICT` link stops it.
 */
export function sentinelDeleteStatements(
  order: readonly string[],
  textColumns: Readonly<Record<string, readonly string[]>>,
): string[] {
  return [...order]
    .reverse()
    .filter((t) => (textColumns[t] ?? []).length > 0)
    .map((t) => `DELETE FROM ${ident(t)} WHERE ${markerCondition(textColumns[t] ?? [])};`);
}

export function settingsLeftBehindStatement(): string {
  return `DELETE FROM settings WHERE key IN (${SETTINGS_LEFT_BEHIND.map((k) => `'${k}'`).join(', ')});`;
}

/** What each kind in the spreadsheet's "What" column is, as a table. */
export const KIND_TABLE: Readonly<Record<string, string>> = {
  valuation: 'valuations',
  provenance: 'provenance_events',
  document: 'documents',
  grant: 'permission_grants',
  item: 'items',
  photo: 'media',
  video: 'media',
  tag: 'tags',
  category: 'categories',
  'inbox photo': 'inbox_photos',
};

/** Deletion order: records first, then media, items, and the things items point to. */
const DROP_ORDER = [
  'valuations',
  'provenance_events',
  'documents',
  'permission_grants',
  'inbox_photos',
  'media',
  'items',
  'tags',
  'categories',
];

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export interface Drop {
  table: string;
  id: string;
  kind: string;
}

export interface DropSheet {
  drops: Drop[];
  /** Rows marked "keep". */
  keeps: Drop[];
  /** Rows left blank (kept). */
  blank: Drop[];
}

/**
 * Reads the owner's marked "What will move" spreadsheet. The first column is
 * "keep", "drop" or blank (= keep); anything else stops the move, so a typo
 * never drops or keeps the wrong thing silently.
 */
export function parseDropSheet(csv: string): DropSheet {
  const rows = readCsv(csv);
  const header = rows[0] ?? [];
  if (MOVE_CSV_COLUMNS.some((c, i) => (header[i] ?? '').trim() !== c)) {
    throw new Error('not a "What will move" spreadsheet (its columns differ)');
  }
  const sheet: DropSheet = { drops: [], keeps: [], blank: [] };
  const seen = new Set<string>();
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const decision = (r[0] ?? '').trim().toLowerCase();
    const kind = (r[2] ?? '').trim();
    const id = (r[3] ?? '').trim();
    const table = KIND_TABLE[kind];
    if (!table) throw new Error(`line ${line}: unknown kind "${kind}"`);
    if (!ULID.test(id)) throw new Error(`line ${line}: not an ID`);
    const entry = { table, id, kind };
    if (decision === 'drop') {
      if (!seen.has(`${table}:${id}`)) sheet.drops.push(entry);
      seen.add(`${table}:${id}`);
    } else if (decision === 'keep') sheet.keeps.push(entry);
    else if (decision === '') sheet.blank.push(entry);
    else throw new Error(`line ${line}: write "keep", "drop" or leave it empty`);
  });
  for (const d of sheet.drops) {
    if ([...sheet.keeps, ...sheet.blank].some((k) => k.table === d.table && k.id === d.id))
      throw new Error(`${d.kind} ${d.id} is marked both drop and keep`);
  }
  return sheet;
}

/**
 * Deletes the dropped rows (children go by ON DELETE CASCADE) and the audit
 * entries about them. Categories are deleted deepest first, so a dropped
 * subcategory goes before its dropped parent; `categoryDepth` gives each
 * dropped category's depth in the tree.
 */
export function dropStatements(
  drops: readonly Drop[],
  categoryDepth: ReadonlyMap<string, number> = new Map(),
): string[] {
  const out: string[] = [];
  for (const d of drops) {
    if (!ULID.test(d.id) || !DROP_ORDER.includes(d.table)) throw new Error('bad drop');
  }
  const ids = drops.map((d) => `'${d.id}'`);
  if (ids.length > 0) out.push(`DELETE FROM audit_log WHERE target_id IN (${ids.join(', ')});`);
  for (const table of DROP_ORDER) {
    const these = drops.filter((d) => d.table === table);
    if (table === 'categories')
      these.sort((a, b) => (categoryDepth.get(b.id) ?? 0) - (categoryDepth.get(a.id) ?? 0));
    for (const d of these) out.push(`DELETE FROM ${ident(table)} WHERE id = '${d.id}';`);
  }
  return out;
}

/**
 * The private files a database points to (photo and video masters, private
 * captions, documents, inbox originals): the files the media restore copies
 * into production's private bucket.
 */
export const PRIVATE_KEY_QUERIES: readonly string[] = [
  'SELECT original_key AS k FROM media',
  'SELECT captions_key AS k FROM media WHERE captions_key IS NOT NULL',
  'SELECT previous_captions_key AS k FROM media WHERE previous_captions_key IS NOT NULL',
  'SELECT key AS k FROM documents',
  `SELECT json_extract(p.value, '$.key') AS k FROM inbox_photos, json_each(inbox_photos.parts) AS p WHERE json_extract(p.value, '$.role') = 'original'`,
];

/** The public files a database points to (made again by "Rebuild every public file"). */
export const PUBLIC_KEY_QUERY = 'SELECT key AS k FROM media_variants';

/** A table-by-table account of the move, from the counts after each stage. */
export interface MoveLedgerRow {
  table: string;
  staging: number;
  testRows: number;
  leftBehind: number;
  dropped: number;
  moving: number;
}

export function moveLedger(
  stages: {
    loaded: Readonly<Record<string, number>>;
    afterTestRows: Readonly<Record<string, number>>;
    afterSettings: Readonly<Record<string, number>>;
    afterDrops: Readonly<Record<string, number>>;
  },
  tables: readonly string[] = MOVING_TABLES,
): MoveLedgerRow[] {
  const n = (r: Readonly<Record<string, number>>, t: string) => r[t] ?? 0;
  return tables.map((table) => ({
    table,
    staging: n(stages.loaded, table),
    testRows: n(stages.loaded, table) - n(stages.afterTestRows, table),
    leftBehind: n(stages.afterTestRows, table) - n(stages.afterSettings, table),
    dropped: n(stages.afterSettings, table) - n(stages.afterDrops, table),
    moving: n(stages.afterDrops, table),
  }));
}
