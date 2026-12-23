/**
 * The "what will move" report (M7 step 6, pre-move review; D-113 (13)).
 *
 * Production starts clean: only content moves, from the Backblaze backup.
 * But test data added to real content while testing would move unnoticed,
 * so before the move this report lists, with dates, what the owner should
 * look at and mark keep or drop:
 *
 * - collector records on real items (valuations, provenance, documents);
 * - permission grants;
 * - items not from the Instagram import (no `import_key`: made by hand);
 * - tags and categories used by no item, or only by hand-made items;
 * - photos waiting in the inbox (their public sizes aren't rebuilt there);
 * - items and photos in the trash (they move with their 30 days left).
 *
 * It also says, table by table, what moves and what stays behind. It only
 * reads; nothing is changed or deleted. The privacy suite's planted rows
 * (IDs starting `01SENT`, D-56) are never listed and never move.
 *
 * Only the admin Worker may import this module (admin data throughout).
 */
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';

/** What happens to each table of the content database at the move (D-113 (13)). */
export type MoveRule = 'moves' | 'stays' | 'rebuilt';

export const MOVE_TABLES: Record<string, { rule: MoveRule; why: string }> = {
  items: { rule: 'moves', why: 'items (drafts and private included)' },
  slug_redirects: { rule: 'moves', why: "items' old addresses" },
  media: { rule: 'moves', why: 'photos and videos (masters restored from the backup)' },
  media_variants: {
    rule: 'moves',
    why: 'public file records; the files themselves are made again (Tools → Watermark)',
  },
  inbox_photos: { rule: 'moves', why: 'the photo inbox' },
  categories: { rule: 'moves', why: 'categories' },
  category_closure: { rule: 'moves', why: 'the category tree' },
  item_categories: { rule: 'moves', why: "items' categories" },
  tags: { rule: 'moves', why: 'tags' },
  tag_redirects: { rule: 'moves', why: "tags' old addresses" },
  item_tags: { rule: 'moves', why: "items' tags" },
  hashtag_rules: { rule: 'moves', why: 'hashtag rules' },
  field_definitions: { rule: 'moves', why: 'fields' },
  category_fields: { rule: 'moves', why: 'fields per category' },
  category_tag_suggestions: { rule: 'moves', why: 'tag suggestions per category' },
  item_fix_marks: { rule: 'moves', why: '"Needs fixing" marks (added after the move)' },
  post_queue: { rule: 'moves', why: 'the posting queue (added after the move)' },
  post_queue_posts: { rule: 'moves', why: 'what the posting queue has posted' },
  post_queue_state: { rule: 'moves', why: "the posting queue's schedule" },
  tag_guide: { rule: 'moves', why: 'the tag guide (Suggest tags)' },
  item_field_values: { rule: 'moves', why: "items' field values" },
  valuations: { rule: 'moves', why: 'collector records' },
  provenance_events: { rule: 'moves', why: 'collector records' },
  documents: { rule: 'moves', why: 'collector records (files restored from the backup)' },
  permission_grants: { rule: 'moves', why: 'grants' },
  permission_grant_media: { rule: 'moves', why: 'the photos each grant covers' },
  item_revisions: { rule: 'moves', why: 'edit history (ADM-05)' },
  audit_log: { rule: 'moves', why: 'the record of changes' },
  site_pages: { rule: 'moves', why: 'pages' },
  settings: { rule: 'moves', why: 'settings' },
  permission_requests: { rule: 'stays', why: 'contact messages (test messages)' },
  permission_request_media: { rule: 'stays', why: 'photos named in contact messages' },
  message_replies: { rule: 'stays', why: 'replies to contact messages' },
  analytics_daily: { rule: 'stays', why: 'analytics and likes from testing' },
  search_misses: { rule: 'stays', why: 'searches that found nothing' },
  security_events: { rule: 'stays', why: 'security events' },
  like_secrets: { rule: 'stays', why: 'like data' },
  like_dedupe: { rule: 'stays', why: 'like data' },
  media_uploads: { rule: 'stays', why: 'unfinished uploads (deleted after a day anyway)' },
  media_upload_chunks: { rule: 'stays', why: 'unfinished uploads' },
  ai_usage: { rule: 'stays', why: 'Suggest tags’ daily count' },
  search_index: { rule: 'rebuilt', why: 'the search index, rebuilt after loading' },
  public_pages: { rule: 'rebuilt', why: 'when each public page last changed (search engines)' },
  search_engine_state: { rule: 'rebuilt', why: 'when search engines were last told of changes' },
  d1_migrations: { rule: 'rebuilt', why: 'the schema version, made by the migrations' },
  public_version: {
    rule: 'rebuilt',
    why: 'the public change counter, made by the migrations and moved on by every load',
  },
};

export type MoveSection =
  'records' | 'grants' | 'hand-made' | 'tags' | 'categories' | 'inbox' | 'trash';

export const SECTION_TITLE: Record<MoveSection, string> = {
  records: 'Collector records on real items',
  grants: 'Permission grants',
  'hand-made': 'Items not from the Instagram import',
  tags: 'Tags used by no item, or only by hand-made items',
  categories: 'Categories used by no item, or only by hand-made items',
  inbox: 'Photos in the inbox',
  trash: 'In the trash',
};

export interface MoveRow {
  section: MoveSection;
  /** valuation, provenance, document, grant, item, tag, category, inbox photo, photo. */
  kind: string;
  id: string;
  /** The record's own date (valued on, happened on, granted on), if it has one. */
  date: string;
  /** When it was added to the site. */
  created: string;
  name: string;
  /** The item it belongs to, if any. */
  item: string;
  itemId: string;
  detail: string;
  /** Why it is listed. */
  why: string;
}

export interface MoveTableCount {
  table: string;
  rule: MoveRule | 'unknown';
  why: string;
  rows: number;
}

export interface MoveReport {
  madeAt: string;
  rows: MoveRow[];
  tables: MoveTableCount[];
}

const NOT_SENTINEL = (col: string) => sql.raw(`${col} NOT LIKE '01SENT%'`);

function money(cents: number, currency: string): string {
  return `${(cents / 100).toFixed(2)} ${currency}`;
}

/** Builds the report. Reads only. */
export async function moveReport(d1: D1Database, now: Date = new Date()): Promise<MoveReport> {
  const db = drizzle(d1);
  const rows: MoveRow[] = [];
  const row = (r: Partial<MoveRow> & Pick<MoveRow, 'section' | 'kind' | 'id' | 'why'>) =>
    rows.push({ date: '', created: '', name: '', item: '', itemId: '', detail: '', ...r });

  for (const v of await db.all<{
    id: string;
    date: string;
    created: string;
    cents: number;
    currency: string;
    source: string;
    note: string;
    item: string;
    itemId: string;
  }>(sql`
    SELECT v.id, v.date, v.created_at AS created, v.value_cents AS cents, v.currency,
      v.source, v.note, i.title AS item, i.id AS itemId
    FROM valuations v JOIN items i ON i.id = v.item_id
    WHERE ${NOT_SENTINEL('i.id')} AND ${NOT_SENTINEL('v.id')}
    ORDER BY v.created_at, v.id`))
    row({
      section: 'records',
      kind: 'valuation',
      id: v.id,
      date: v.date,
      created: v.created,
      name: money(v.cents, v.currency),
      item: v.item,
      itemId: v.itemId,
      detail: [v.source, v.note].filter(Boolean).join(' · '),
      why: 'A valuation: check it is real, not from testing',
    });

  for (const p of await db.all<{
    id: string;
    date: string;
    created: string;
    type: string;
    counterparty: string;
    description: string;
    item: string;
    itemId: string;
  }>(sql`
    SELECT p.id, p.date, p.created_at AS created, p.type, p.counterparty, p.description,
      i.title AS item, i.id AS itemId
    FROM provenance_events p JOIN items i ON i.id = p.item_id
    WHERE ${NOT_SENTINEL('i.id')} AND ${NOT_SENTINEL('p.id')}
    ORDER BY p.created_at, p.id`))
    row({
      section: 'records',
      kind: 'provenance',
      id: p.id,
      date: p.date,
      created: p.created,
      name: [p.type, p.counterparty].filter(Boolean).join(': '),
      item: p.item,
      itemId: p.itemId,
      detail: p.description,
      why: 'A provenance entry: check it is real, not from testing',
    });

  for (const d of await db.all<{
    id: string;
    created: string;
    filename: string;
    size: number;
    deleted: string | null;
    item: string;
    itemId: string;
  }>(sql`
    SELECT d.id, d.created_at AS created, d.filename, d.size, d.deleted_at AS deleted,
      i.title AS item, i.id AS itemId
    FROM documents d JOIN items i ON i.id = d.item_id
    WHERE ${NOT_SENTINEL('i.id')} AND ${NOT_SENTINEL('d.id')}
    ORDER BY d.created_at, d.id`))
    row({
      section: 'records',
      kind: 'document',
      id: d.id,
      created: d.created,
      name: d.filename,
      item: d.item,
      itemId: d.itemId,
      detail: `${Math.max(1, Math.round(d.size / 1024))} KB${d.deleted ? ', in the trash' : ''}`,
      why: 'A document: check it is real, not from testing',
    });

  for (const g of await db.all<{
    id: string;
    grantedOn: string;
    created: string;
    requester: string;
    itemTitle: string;
    itemId: string | null;
    withdrawn: string | null;
    photos: number;
  }>(sql`
    SELECT g.id, g.granted_on AS grantedOn, g.created_at AS created,
      g.requester_name AS requester, g.item_title AS itemTitle, g.item_id AS itemId,
      g.withdrawn_on AS withdrawn,
      (SELECT count(*) FROM permission_grant_media m WHERE m.grant_id = g.id) AS photos
    FROM permission_grants g
    WHERE ${NOT_SENTINEL('g.id')}
    ORDER BY g.created_at, g.id`))
    row({
      section: 'grants',
      kind: 'grant',
      id: g.id,
      date: g.grantedOn,
      created: g.created,
      // The requester's name only: their email address isn't needed to decide.
      name: g.requester,
      item: g.itemTitle,
      itemId: g.itemId ?? '',
      detail: `${g.photos} photo${g.photos === 1 ? '' : 's'}${g.withdrawn ? `, withdrawn ${g.withdrawn}` : ''}`,
      why: 'A permission grant: keep real ones, drop test ones',
    });

  // Items: made by hand (no import key), and/or in the trash. One row each.
  for (const i of await db.all<{
    id: string;
    title: string;
    created: string;
    status: string;
    kind: string;
    importKey: string | null;
    deleted: string | null;
    media: number;
  }>(sql`
    SELECT i.id, i.title, i.created_at AS created, i.status, i.kind,
      i.import_key AS importKey, i.deleted_at AS deleted,
      (SELECT count(*) FROM media m WHERE m.item_id = i.id) AS media
    FROM items i
    WHERE ${NOT_SENTINEL('i.id')} AND (i.import_key IS NULL OR i.deleted_at IS NOT NULL)
    ORDER BY i.created_at, i.id`)) {
    const handMade = i.importKey === null;
    row({
      section: handMade ? 'hand-made' : 'trash',
      kind: 'item',
      id: i.id,
      created: i.created,
      name: i.title,
      item: i.title,
      itemId: i.id,
      detail: [
        i.kind === 'wishlist' ? 'wishlist' : i.status,
        `${i.media} photo${i.media === 1 ? '' : 's'}`,
        ...(i.deleted ? [`in the trash since ${i.deleted.slice(0, 10)}`] : []),
      ].join(', '),
      why: [
        ...(handMade ? ['Made by hand, not from the Instagram import'] : []),
        ...(i.deleted ? ['In the trash: moves with its 30 days left unless dropped'] : []),
      ].join('; '),
    });
  }

  // Photos removed from an item that itself isn't in the trash.
  for (const m of await db.all<{
    id: string;
    kind: string;
    created: string;
    deleted: string;
    item: string;
    itemId: string;
  }>(sql`
    SELECT m.id, m.kind, m.created_at AS created, m.deleted_at AS deleted,
      i.title AS item, i.id AS itemId
    FROM media m JOIN items i ON i.id = m.item_id
    WHERE m.deleted_at IS NOT NULL AND i.deleted_at IS NULL
      AND ${NOT_SENTINEL('m.id')} AND ${NOT_SENTINEL('i.id')}
    ORDER BY m.deleted_at, m.id`))
    row({
      section: 'trash',
      kind: m.kind === 'video' ? 'video' : 'photo',
      id: m.id,
      created: m.created,
      name: m.kind === 'video' ? 'A video' : 'A photo',
      item: m.item,
      itemId: m.itemId,
      detail: `removed ${m.deleted.slice(0, 10)}`,
      why: 'In the trash: moves with its 30 days left unless dropped',
    });

  // Tags and categories: used by no item, or only by hand-made items.
  for (const [section, table, link, column] of [
    ['tags', 'tags', 'item_tags', 'tag_id'],
    ['categories', 'categories', 'item_categories', 'category_id'],
  ] as const) {
    for (const t of await db.all<{
      id: string;
      name: string;
      created: string;
      deleted: string | null;
      items: number;
      imported: number;
    }>(
      sql.raw(`
      SELECT t.id, t.name, t.created_at AS created,
        ${table === 'tags' ? 't.deleted_at' : 'NULL'} AS deleted,
        count(i.id) AS items,
        count(i.import_key) AS imported
      FROM ${table} t
      LEFT JOIN ${link} l ON l.${column} = t.id
      LEFT JOIN items i ON i.id = l.item_id AND i.id NOT LIKE '01SENT%'
      WHERE t.id NOT LIKE '01SENT%'
      GROUP BY t.id
      HAVING count(i.import_key) = 0
      ORDER BY t.created_at, t.id`),
    ))
      row({
        section,
        kind: section === 'tags' ? 'tag' : 'category',
        id: t.id,
        created: t.created,
        name: t.name,
        detail: `${t.items} item${t.items === 1 ? '' : 's'}${t.deleted ? ', in the trash' : ''}`,
        why:
          t.items === 0
            ? 'Used by no item'
            : 'Used only by items made by hand (none from the Instagram import)',
      });
  }

  for (const p of await db.all<{ id: string; created: string; deleted: string | null }>(sql`
    SELECT id, created_at AS created, deleted_at AS deleted FROM inbox_photos
    WHERE ${NOT_SENTINEL('id')} ORDER BY created_at, id`))
    row({
      section: 'inbox',
      kind: 'inbox photo',
      id: p.id,
      created: p.created,
      name: 'A photo in the inbox',
      detail: p.deleted ? `removed ${p.deleted.slice(0, 10)}` : 'waiting to be assigned',
      why: "Public sizes aren't rebuilt in the inbox: assign it to an item or remove it before the move",
    });

  return { madeAt: now.toISOString(), rows, tables: await tableCounts(d1) };
}

/** Every table in the database, how many rows it has, and whether it moves. */
async function tableCounts(d1: D1Database): Promise<MoveTableCount[]> {
  const { results } = await d1
    .prepare(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table'
       AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`,
    )
    .all<{ name: string; sql: string | null }>();
  const virtual = results
    .filter((t) => (t.sql ?? '').toUpperCase().startsWith('CREATE VIRTUAL TABLE'))
    .map((t) => t.name);
  // The search index's own storage tables are part of it.
  const names = results
    .map((t) => t.name)
    .filter((n) => !virtual.some((v) => n.startsWith(`${v}_`)));
  const counts = await d1.batch<{ n: number }>(
    names.map((n) => d1.prepare(`SELECT count(*) AS n FROM "${n.replace(/"/g, '""')}"`)),
  );
  return names.map((table, i) => {
    const known = MOVE_TABLES[table];
    return {
      table,
      rule: known?.rule ?? 'unknown',
      why: known?.why ?? 'new table: decide whether it moves before the move',
      rows: counts[i]?.results[0]?.n ?? 0,
    };
  });
}

export const MOVE_CSV_COLUMNS = [
  'Keep or drop',
  'Section',
  'What',
  'ID',
  'Date',
  'Added',
  'Name',
  'Item',
  'Item ID',
  'Detail',
  'Why it is listed',
] as const;

/** The report's rows as spreadsheet rows (the first column for the owner to fill in). */
export function moveReportSheet(report: MoveReport): string[][] {
  return [
    [...MOVE_CSV_COLUMNS],
    ...report.rows.map((r) => [
      '',
      SECTION_TITLE[r.section],
      r.kind,
      r.id,
      r.date,
      r.created.slice(0, 10),
      r.name,
      r.item,
      r.itemId,
      r.detail,
      r.why,
    ]),
  ];
}
