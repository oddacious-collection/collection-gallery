/**
 * Production's own private facts, for the sentinel-free production leak crawl
 * (D-116). Production never holds sentinel rows (D-56), so instead of
 * planting markers this reads, read-only, the values that must never reach a
 * public surface:
 *
 * - storage keys of private files (originals, captions, hidden items' photos,
 *   inbox photos, documents): forbidden as text and must 404 as /media/ URLs;
 * - opaque admin values (import keys, source hashes, reply token hashes,
 *   like secrets) and internal IDs;
 * - non-public items' titles, slugs, old slugs and descriptions, and hidden
 *   categories and tags: their pages must be the identical 404 and their text
 *   must appear nowhere;
 * - admin-only text: notes, Instagram captions, collector records, document
 *   names, grants, messages, admin-only field values and labels, the admin's
 *   address, and contact senders' names, addresses and IP addresses.
 *
 * Pure: no I/O. `readProductionFacts` takes a function that runs one SELECT,
 * so the same code runs against remote D1 through Wrangler (the CI step) and
 * against a test database in workerd (packages/core/test/leak-production-facts.test.ts).
 *
 * Text is checked as **segments**: each value is cut at line breaks, runs of
 * spaces and the characters HTML or Markdown may rewrite (`& < > " '` and
 * Markdown marks), so a value is found whether it is shown escaped, rendered
 * or cut short (only the first 48 characters of a segment are kept: a
 * shortened description still starts with them). Segments too short to be
 * telling are skipped (titles, names and labels under 6 characters, other
 * text under 12), and so is anything that also appears in the public
 * content itself (a hidden item named like a public one, a note quoting a
 * public description): that text is public already, so finding it proves
 * nothing. Numbers and dates are not checked here: short numbers appear by
 * chance; the sentinel suite proves those code paths (D-56).
 *
 * Reports name facts by label only ("hidden item title #3"), never by value.
 */
import type { Forbidden } from './crawl.ts';
import type { Must404 } from './sample.ts';

/** Runs one read-only SELECT and returns its rows. */
export type SelectRows = (sql: string) => Promise<Array<Record<string, unknown>>>;

/** How a kind of fact is checked. */
type Check =
  /** A private storage key: forbidden text, and /media/<key> must 404. */
  | 'key'
  /** An opaque value (random or a hash): forbidden text. */
  | 'opaque'
  /** An internal ID (upper-case ULID): forbidden text, matched case-sensitively. */
  | 'id'
  /** A title, name, address or label: segments of 6+ characters. */
  | 'short'
  /** Free text: segments of 12+ characters. */
  | 'long'
  /** A hidden item's current slug: its pages must 404, its links appear nowhere. */
  | 'item slug'
  /** An old slug of a hidden item: must 404 (not redirect), and appear nowhere. */
  | 'old slug'
  /** A category with no public item: its pages must 404. */
  | 'category slug';

/** The single definition of "publicly visible" (public/items.ts `publiclyVisible`). */
const PUBLIC_ITEM = "(i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)";
const HIDDEN_ITEM = `NOT ${PUBLIC_ITEM}`;
/**
 * Why an item is hidden, as a sample group (D-192): status and kind, and
 * whether it is in the trash. Fixed words (enums), never private text.
 */
const WHY_HIDDEN =
  "i.status || '/' || i.kind || CASE WHEN i.deleted_at IS NULL THEN '' ELSE '/trashed' END";
/** Public/index.ts PUBLIC_SETTING_KEYS (the unit test keeps the two in step). */
export const PUBLIC_SETTING_KEYS_SQL = [
  'site_name',
  'owner_name',
  'default_license',
  'slideshow_seconds',
  'contact_enabled',
  'like_count_public',
];
/** A category is public when its subtree holds a public item (listPublicCategories). */
const CATEGORY_HAS_PUBLIC = `EXISTS (SELECT 1 FROM category_closure cc
  JOIN item_categories ic ON ic.category_id = cc.descendant_id
  JOIN items i ON i.id = ic.item_id
  WHERE cc.ancestor_id = c.id AND ${PUBLIC_ITEM})`;
/** A tag is shown when it is live and on a public item. */
const TAG_SHOWN = `(t.deleted_at IS NULL AND EXISTS (SELECT 1 FROM item_tags it
  JOIN items i ON i.id = it.item_id WHERE it.tag_id = t.id AND ${PUBLIC_ITEM}))`;
/** Unpivots columns into rows without a compound SELECT (D1 limits those). */
const cols = (...names: string[]) => `json_each(json_array(${names.join(', ')})) j`;

/**
 * One query per kind, each `SELECT … AS v`. Remote runs go one statement per
 * Wrangler call (`--file` returns no rows remotely), so each is a single
 * SELECT without a semicolon.
 */
export const FACT_QUERIES: ReadonlyArray<{
  kind: string;
  check: Check;
  sql: string;
  /**
   * Run only once this column exists (a migration that may not have reached
   * the database yet). Without the column there is nothing to leak.
   */
  needsColumn?: { table: string; column: string };
}> = [
  // Private storage keys (as the staging and local suites read them).
  { kind: 'master', check: 'key', sql: 'SELECT original_key AS v FROM media' },
  {
    kind: 'captions',
    check: 'key',
    sql: 'SELECT captions_key AS v FROM media WHERE captions_key IS NOT NULL',
  },
  {
    // Train 5 lane I (#113, migration 0025): the captions file a video had
    // before its last edit, kept private for recovery.
    kind: 'previous captions',
    check: 'key',
    sql: 'SELECT previous_captions_key AS v FROM media WHERE previous_captions_key IS NOT NULL',
    needsColumn: { table: 'media', column: 'previous_captions_key' },
  },
  {
    kind: 'hidden photo',
    check: 'key',
    sql: `SELECT v.key AS v,
      CASE WHEN m.deleted_at IS NOT NULL THEN 'removed photo, ' ELSE '' END || ${WHY_HIDDEN} AS g
      FROM media_variants v JOIN media m ON m.id = v.media_id
      JOIN items i ON i.id = m.item_id WHERE m.deleted_at IS NOT NULL OR ${HIDDEN_ITEM}`,
  },
  {
    kind: 'inbox photo',
    check: 'key',
    sql: "SELECT json_extract(p.value, '$.key') AS v FROM inbox_photos, json_each(inbox_photos.parts) AS p",
  },
  { kind: 'document', check: 'key', sql: 'SELECT key AS v FROM documents' },
  // Opaque admin values.
  {
    kind: 'import key',
    check: 'opaque',
    sql: 'SELECT import_key AS v FROM items WHERE import_key IS NOT NULL',
  },
  {
    kind: 'source hash',
    check: 'opaque',
    sql: 'SELECT source_hash AS v FROM media WHERE source_hash IS NOT NULL',
  },
  {
    kind: 'reply token hash',
    check: 'opaque',
    sql: 'SELECT token_hash AS v FROM message_replies WHERE token_hash IS NOT NULL',
  },
  { kind: 'like secret', check: 'opaque', sql: 'SELECT secret AS v FROM like_secrets' },
  // Internal IDs.
  ...[
    'items',
    'media',
    'categories',
    'tags',
    'inbox_photos',
    'permission_requests',
    'permission_grants',
  ].map((table) => ({
    kind: 'internal ID',
    check: 'id' as const,
    sql: `SELECT id AS v FROM ${table}`,
  })),
  // Non-public items, categories and tags.
  {
    kind: 'hidden item',
    check: 'item slug',
    sql: `SELECT slug AS v, ${WHY_HIDDEN} AS g FROM items i WHERE ${HIDDEN_ITEM}`,
  },
  {
    kind: 'old slug of a hidden item',
    check: 'old slug',
    sql: `SELECT r.old_slug AS v, ${WHY_HIDDEN} AS g FROM slug_redirects r JOIN items i ON i.id = r.item_id WHERE ${HIDDEN_ITEM}`,
  },
  {
    kind: 'hidden item title',
    check: 'short',
    sql: `SELECT title AS v FROM items i WHERE ${HIDDEN_ITEM}`,
  },
  {
    kind: 'hidden item description',
    check: 'long',
    sql: `SELECT description AS v FROM items i WHERE ${HIDDEN_ITEM} AND description <> ''`,
  },
  {
    kind: 'hidden item field value',
    check: 'short',
    sql: `SELECT v.value AS v FROM item_field_values v JOIN items i ON i.id = v.item_id WHERE ${HIDDEN_ITEM}`,
  },
  {
    kind: 'hidden category',
    check: 'category slug',
    sql: `SELECT c.slug AS v FROM categories c WHERE NOT ${CATEGORY_HAS_PUBLIC}`,
  },
  {
    kind: 'hidden category name',
    check: 'short',
    sql: `SELECT c.name AS v FROM categories c WHERE NOT ${CATEGORY_HAS_PUBLIC}`,
  },
  {
    kind: 'hidden category description',
    check: 'long',
    sql: `SELECT c.description AS v FROM categories c WHERE NOT ${CATEGORY_HAS_PUBLIC} AND c.description <> ''`,
  },
  {
    kind: 'hidden tag',
    check: 'short',
    sql: `SELECT t.name AS v FROM tags t WHERE NOT ${TAG_SHOWN}`,
  },
  // Admin-only text, on every item.
  { kind: 'item note', check: 'long', sql: "SELECT notes AS v FROM items WHERE notes <> ''" },
  // "Needs fixing" notes (Train 1, admin browsing). Free text like item notes:
  // pieces of 12+ characters, so a short everyday phrase doesn't stop a deploy.
  { kind: 'fix note', check: 'long', sql: "SELECT note AS v FROM item_fix_marks WHERE note <> ''" },
  {
    kind: 'source caption',
    check: 'long',
    sql: 'SELECT source_caption AS v FROM items WHERE source_caption IS NOT NULL',
  },
  {
    kind: 'admin-only field value',
    check: 'short',
    sql: `SELECT v.value AS v FROM item_field_values v JOIN field_definitions f ON f.id = v.field_id
      WHERE f.visibility <> 'public' OR f.retired_at IS NOT NULL`,
  },
  {
    kind: 'admin-only field label',
    check: 'short',
    sql: "SELECT label AS v FROM field_definitions WHERE visibility <> 'public' OR retired_at IS NOT NULL",
  },
  { kind: 'valuation source', check: 'short', sql: 'SELECT source AS v FROM valuations' },
  { kind: 'valuation note', check: 'long', sql: 'SELECT note AS v FROM valuations' },
  {
    kind: 'provenance counterparty',
    check: 'short',
    sql: 'SELECT counterparty AS v FROM provenance_events',
  },
  {
    kind: 'provenance description',
    check: 'long',
    sql: 'SELECT description AS v FROM provenance_events',
  },
  { kind: 'document name', check: 'short', sql: 'SELECT filename AS v FROM documents' },
  // Grants, messages and the people in them.
  {
    kind: 'grantee',
    check: 'short',
    sql: `SELECT j.value AS v FROM permission_grants g, ${cols('g.requester_name', 'g.requester_email')}`,
  },
  {
    kind: 'grant text',
    check: 'long',
    sql: `SELECT j.value AS v FROM permission_grants g, ${cols(
      'g.intended_use',
      'g.credit_line',
      'g.terms',
      'g.notes',
      'g.where_used',
      'g.withdrawn_note',
    )}`,
  },
  {
    kind: 'message sender',
    check: 'short',
    sql: `SELECT j.value AS v FROM permission_requests r, ${cols('r.name', 'r.email')}`,
  },
  {
    kind: 'message text',
    check: 'long',
    sql: `SELECT j.value AS v FROM permission_requests r, ${cols(
      'r.intended_use',
      'r.where_used',
      'r.credit_line',
      'r.message',
    )}`,
  },
  { kind: 'reply', check: 'long', sql: 'SELECT body AS v FROM message_replies' },
  // INV-3: the admin's address and visitors' addresses stay private.
  { kind: 'admin address', check: 'short', sql: 'SELECT DISTINCT actor_email AS v FROM audit_log' },
  {
    kind: 'security event sender',
    check: 'short',
    sql: `SELECT DISTINCT j.value AS v FROM security_events s, ${cols('s.name', 's.email', 's.ip')}`,
  },
];

/**
 * What the public may see, to tell a leak from a coincidence: a hidden item's
 * title that is also a public item's title, a note quoting a public
 * description. Everything a public page could show from the database.
 */
export const PUBLIC_TEXT_QUERIES: readonly string[] = [
  `SELECT j.value AS v FROM items i, ${cols('i.slug', 'i.title', 'i.description')} WHERE ${PUBLIC_ITEM}`,
  `SELECT m.alt_text AS v FROM media m JOIN items i ON i.id = m.item_id WHERE m.deleted_at IS NULL AND ${PUBLIC_ITEM}`,
  `SELECT v.value AS v FROM item_field_values v JOIN field_definitions f ON f.id = v.field_id
    JOIN items i ON i.id = v.item_id
    WHERE f.visibility = 'public' AND f.retired_at IS NULL AND ${PUBLIC_ITEM}`,
  "SELECT label AS v FROM field_definitions WHERE visibility = 'public' AND retired_at IS NULL",
  `SELECT j.value AS v FROM categories c, ${cols('c.slug', 'c.name', 'c.description')} WHERE ${CATEGORY_HAS_PUBLIC}`,
  `SELECT t.name AS v FROM tags t WHERE ${TAG_SHOWN}`,
  `SELECT j.value AS v FROM site_pages p, ${cols('p.title', 'p.body')}`,
  `SELECT value AS v FROM settings WHERE key IN (${PUBLIC_SETTING_KEYS_SQL.map((k) => `'${k}'`).join(', ')})`,
];

/** One row, so an empty result can only mean the query path broke. */
export const COUNT_QUERY = `SELECT
  (SELECT count(*) FROM items) AS items,
  (SELECT count(*) FROM items i WHERE ${HIDDEN_ITEM}) AS hidden,
  (SELECT count(*) FROM media) AS media,
  (SELECT count(*) FROM categories) AS categories`;

/** Every statement is a single SELECT (read-only by construction); anything else is refused. */
export function assertReadOnly(sql: string): void {
  const s = sql.trim();
  if (!/^SELECT\s/i.test(s) || s.includes(';')) {
    throw new Error('production facts: only single SELECT statements may run');
  }
}

/** Characters HTML escaping or Markdown rendering may rewrite, line breaks, and wide gaps. */
const CUT = /[\r\n\t*_`#|~<>&"'[\]()\\]|\s{2,}/;
const MAX_SEGMENT = 48;
/** At most this many segments per value: a leak shows a value whole or from its start. */
const MAX_SEGMENTS = 8;
export const MIN_SHORT = 6;
export const MIN_LONG = 12;

/** The telling pieces of a text value (see the module comment). */
export function segments(value: string, min: number): string[] {
  const out: string[] = [];
  for (const part of value.split(CUT)) {
    const s = part.trim().slice(0, MAX_SEGMENT).trim();
    if (s.length >= min && !out.includes(s)) out.push(s);
    if (out.length >= MAX_SEGMENTS) break;
  }
  return out;
}

/** Public text, lowercased, as given and with the characters `segments` cuts at removed. */
export function publicCorpus(texts: readonly string[]): string {
  const raw = texts.join('\n').toLowerCase();
  const plain = raw.split(new RegExp(CUT.source, 'g')).join(' ').replace(/\s+/g, ' ');
  return `${raw}\n${plain}`;
}

/**
 * Private files kept in the private bucket (originals, captions, documents),
 * which the public Worker has no binding to (D-192: spot checks only).
 * Hidden items' photos and inbox photos' public sizes are in the public one.
 */
const PRIVATE_BUCKET_KINDS = new Set(['master', 'captions', 'previous captions', 'document']);

/** Paths every production run checks for a hidden item (as the sentinel suite does). */
function hiddenItemPaths(slug: string): string[] {
  return [`/item/${slug}`, `/item/${slug}/photo/1`, `/item/${slug}/similar`, `/embed/item/${slug}`];
}
/** A slug as it appears in a link, a sitemap entry or JSON: never inside a longer slug. */
function slugNeedles(slug: string): string[] {
  return ['"', "'", '?', '/', '#', '<'].map((end) => `/item/${slug}${end}`);
}

export interface ProductionFacts {
  forbidden: Forbidden[];
  /** Every hidden address and private file, with their sample pools (D-192, `sample.ts`). */
  must404: Must404[];
  /** Hidden titles to search for (a random few each run); the crawler redacts them from reports. */
  searches: Array<{ label: string; q: string }>;
  /** Per kind: values read, needles checked, segments skipped because they are public text. */
  counts: Array<{ kind: string; values: number; checked: number; publicText: number }>;
  totals: { items: number; hidden: number; media: number; categories: number };
}

export interface DeriveInput {
  /** `g`: why the thing is hidden, for sampling (D-192). */
  rows: Array<{ kind: string; v: unknown; g?: unknown }>;
  publicTexts: readonly string[];
  totals: ProductionFacts['totals'];
  /** How many hidden titles to search for (default 8). */
  searchCount?: number;
  /** For tests: picks which hidden titles are searched (default random). */
  random?: () => number;
}

/** Turns rows of private values into what the crawl must check. */
export function deriveFacts(input: DeriveInput): ProductionFacts {
  const checks = new Map(FACT_QUERIES.map((q) => [q.kind, q.check]));
  const corpus = publicCorpus(input.publicTexts);
  const counters = new Map<string, { values: number; checked: number; publicText: number }>();
  const forbidden: Forbidden[] = [];
  const must404: ProductionFacts['must404'] = [];
  const seen = new Set<string>();
  const titles: Array<{ label: string; q: string }> = [];

  for (const row of input.rows) {
    if (typeof row.v !== 'string' || row.v.trim() === '') continue;
    const check = checks.get(row.kind);
    if (!check) throw new Error(`production facts: unknown kind "${row.kind}"`);
    const c = counters.get(row.kind) ?? { values: 0, checked: 0, publicText: 0 };
    counters.set(row.kind, c);
    c.values++;
    const label = `${row.kind}${check === 'key' ? ' key' : ''} #${c.values}`;
    const add = (value: string, caseSensitive = false, words = false) => {
      const key = caseSensitive ? value : value.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      forbidden.push(
        caseSensitive
          ? { label, value, caseSensitive }
          : words
            ? { label, value, words }
            : { label, value },
      );
      c.checked++;
    };
    const v = row.v;
    const group = typeof row.g === 'string' ? row.g : '';
    switch (check) {
      case 'key':
        add(v);
        must404.push({
          label,
          path: `/media/${v}`,
          pool: PRIVATE_BUCKET_KINDS.has(row.kind) ? 'private-bucket file' : 'public-bucket file',
          group: PRIVATE_BUCKET_KINDS.has(row.kind) ? row.kind : `${row.kind}: ${group}`,
        });
        break;
      case 'opaque':
        add(v);
        break;
      case 'id':
        add(v, true);
        break;
      case 'item slug':
      case 'old slug':
        // Bounded forms never match inside a longer (public) slug.
        for (const n of slugNeedles(v)) add(n);
        for (const path of check === 'item slug' ? hiddenItemPaths(v) : [`/item/${v}`]) {
          must404.push({
            label: `${label} (${path.replace(v, '…')})`,
            path,
            pool: check === 'item slug' ? 'hidden item' : 'old slug',
            unit: label,
            group,
            // An address with characters a slug normally hasn't is always checked.
            always: !/^[a-z0-9-]+$/.test(v),
          });
        }
        break;
      case 'category slug':
        for (const path of [`/category/${v}`, `/embed/category/${v}`, `/slideshow?in=${v}`]) {
          must404.push({ label: `${label} (${path.replace(v, '…')})`, path });
        }
        c.checked++;
        break;
      case 'short':
      case 'long':
        for (const s of segments(v, check === 'short' ? MIN_SHORT : MIN_LONG)) {
          if (corpus.includes(s.toLowerCase())) {
            c.publicText++;
            continue;
          }
          add(s, false, true);
          if (row.kind === 'hidden item title') {
            titles.push({ label: `search for ${label}`, q: s });
          }
        }
        break;
    }
  }

  // A few hidden titles searched each run, different ones each time.
  const random = input.random ?? Math.random;
  const pool = [...titles];
  const searches: ProductionFacts['searches'] = [];
  while (pool.length > 0 && searches.length < (input.searchCount ?? 8)) {
    const [pick] = pool.splice(Math.floor(random() * pool.length), 1);
    if (pick) searches.push(pick);
  }

  return {
    forbidden,
    must404,
    searches,
    counts: FACT_QUERIES.filter((q, i, all) => all.findIndex((o) => o.kind === q.kind) === i).map(
      (q) => ({
        kind: q.kind,
        ...(counters.get(q.kind) ?? { values: 0, checked: 0, publicText: 0 }),
      }),
    ),
    totals: input.totals,
  };
}

/** Does the database have this column yet? Names are fixed in FACT_QUERIES, never input. */
async function hasColumn(
  run: SelectRows,
  { table, column }: { table: string; column: string },
): Promise<boolean> {
  if (!/^[a-z_]+$/.test(table) || !/^[a-z_]+$/.test(column)) {
    throw new Error('production facts: bad column guard');
  }
  const [row] = await run(
    `SELECT count(*) AS n FROM pragma_table_info('${table}') WHERE name = '${column}'`,
  );
  if (!row || typeof row['n'] !== 'number') {
    throw new Error('production facts: the column check returned no row; the query path is broken');
  }
  return row['n'] > 0;
}

/** Reads production's private facts (read-only) and derives the crawl's checks. */
export async function readProductionFacts(
  select: SelectRows,
  opts: Pick<DeriveInput, 'searchCount' | 'random'> & {
    /** Queries in flight at once (default 4). */
    parallel?: number;
  } = {},
): Promise<ProductionFacts> {
  const run = (sql: string) => {
    assertReadOnly(sql);
    return select(sql);
  };
  const [count] = await run(COUNT_QUERY);
  if (!count || typeof count['items'] !== 'number') {
    // An empty answer must never look like "nothing private exists".
    throw new Error('production facts: the count query returned no row; the query path is broken');
  }
  const totals = {
    items: Number(count['items']),
    hidden: Number(count['hidden']),
    media: Number(count['media']),
    categories: Number(count['categories']),
  };
  // A few queries at a time (D-192): each remote one is a Wrangler call of
  // about a second, so one after another the ~50 took about 55 s. Results
  // are put back in the queries' order, which the labels' numbers follow.
  const parallel = Math.max(1, opts.parallel ?? 4);
  const factRows = await inOrder(
    FACT_QUERIES.map((q) => async () => {
      if (q.needsColumn && !(await hasColumn(run, q.needsColumn))) return [];
      return (await run(q.sql)).map((r) => ({ kind: q.kind, v: r['v'], g: r['g'] }));
    }),
    parallel,
  );
  const textRows = await inOrder(
    PUBLIC_TEXT_QUERIES.map((sql) => () => run(sql)),
    parallel,
  );
  const publicTexts = textRows
    .flat()
    .map((r) => r['v'])
    .filter((v): v is string => typeof v === 'string');
  const { searchCount, random } = opts;
  return deriveFacts({
    rows: factRows.flat(),
    publicTexts,
    totals,
    ...(searchCount === undefined ? {} : { searchCount }),
    ...(random === undefined ? {} : { random }),
  });
}

/** Runs `jobs` at most `limit` at a time; the results in the jobs' order. */
async function inOrder<T>(jobs: ReadonlyArray<() => Promise<T>>, limit: number): Promise<T[]> {
  const out = new Array<T>(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        out[i] = await (jobs[i] as () => Promise<T>)();
      }
    }),
  );
  return out;
}
