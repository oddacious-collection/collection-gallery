/**
 * `npm run move:production` (M7 step 6, D-69, D-113 (13), D-120, D-129):
 * moves the collection's content from staging into production's empty
 * database. Core rules: packages/core/src/backup/move.ts. Runbook:
 * docs/runbooks/move-to-production.md.
 *
 *   (no --write)          plan only: read staging, build the moved database in
 *                         a scratch folder, check it, check production is
 *                         empty. Nothing outside the scratch folder changes.
 *   --drop <sheet.csv>    the "What will move" spreadsheet marked keep/drop.
 *   --no-drops            move everything the report lists (no sheet).
 *   --write               then load it into production: a Time Travel
 *                         bookmark first (the undo point), then one import,
 *                         then the same checks on production.
 *   --keys-out <file>     with --write or --verify: the private files
 *                         production points to, one key per line, for
 *                         `npm run restore:media -- --only <file>`.
 *   --verify              read-only checks of production after the move:
 *                         no test markers, links intact, and every private
 *                         and public file it points to is in its bucket.
 *   --from <file.json.gz> an export (e.g. a Backblaze daily) instead of
 *                         staging's live database.
 *   --source-local <dir>, --target-local <dir>   local databases instead of
 *                         staging and production (tests and rehearsals).
 *   --keep-scratch        keep the scratch folder (it holds private data).
 *
 * Staging is only ever read (single SELECT statements). Tables that don't
 * move are never read. Prints table names and counts, never values.
 * Uses `wrangler login` (D1 and R2 as you); no new credential.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  FOREIGN_KEYS_SQL,
  PRIMARY_KEYS_SQL,
  REBUILD_SEARCH_INDEX,
  exportedMigrations,
  gunzip,
  loadOrder,
  parseExport,
  restoreStatements,
  tableKeys,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  type DbExport,
  type TableKeys,
} from '../packages/core/src/backup/index.ts';
import {
  MOVING_TABLES,
  PRIVATE_KEY_QUERIES,
  PUBLIC_KEY_QUERY,
  SENTINEL_ID_TABLES,
  dropStatements,
  markerCountSql,
  moveLedger,
  parseDropSheet,
  sentinelDeleteStatements,
  settingsLeftBehindStatement,
  suspiciousMarkerSql,
  type Drop,
  type DropSheet,
} from '../packages/core/src/backup/move.ts';
import { MOVE_TABLES } from '../packages/core/src/admin/move-report.ts';
import { d1File, d1Migrate, d1Query, wrangler, type D1Target } from './lib/d1.ts';

const PRODUCTION_DB = 'cg-production';
const PRODUCTION_PRIVATE_BUCKET = 'cg-media-private-production';
const PRODUCTION_PUBLIC_BUCKET = 'cg-media-public-production';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  if (!v || v.startsWith('--')) usage(`${name} needs a value`);
  return v;
}
const flag = (name: string) => process.argv.includes(name);
function usage(message: string): never {
  console.error(`move-to-production: ${message}`);
  process.exit(2);
}
/** Stops the move (the scratch folder is still cleaned up). */
class Stop extends Error {}
function stop(message: string): never {
  throw new Stop(message);
}
const log = (s: string) => console.log(s);

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Only single SELECT statements reach the source (staging is read, never written). */
function readOnly(t: D1Target, sql: string): Record<string, unknown>[] {
  const s = sql.trim();
  if (!/^SELECT\s/i.test(s) || s.includes(';'))
    throw new Error('only single SELECTs on the source');
  return d1Query(t, s);
}

function tableNames(t: D1Target): string[] {
  const all = readOnly(
    t,
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name",
  ) as Array<{
    name: string;
    sql: string | null;
  }>;
  const virtual = all
    .filter((r) => (r.sql ?? '').toUpperCase().startsWith('CREATE VIRTUAL TABLE'))
    .map((r) => r.name);
  return all
    .map((r) => r.name)
    .filter(
      (n) =>
        !n.startsWith('sqlite_') &&
        !n.startsWith('_cf_') &&
        !virtual.includes(n) &&
        !virtual.some((v) => n.startsWith(`${v}_`)),
    );
}

function columns(t: D1Target, table: string): Array<{ name: string; type: string }> {
  return readOnly(
    t,
    `SELECT name, type FROM pragma_table_info('${table.replace(/'/g, "''")}')`,
  ) as Array<{
    name: string;
    type: string;
  }>;
}

/** The moving tables (and the schema version) of a database, as an export. */
function readTables(t: D1Target, tables: readonly string[]): DbExport {
  const data: DbExport = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    tables: {},
  };
  for (const name of tables) {
    const cols = columns(t, name).map((c) => c.name);
    const rows: unknown[][] = [];
    for (let offset = 0; ; offset += 1000) {
      const page = readOnly(
        t,
        `SELECT * FROM ${q(name)} ORDER BY rowid LIMIT 1000 OFFSET ${offset}`,
      );
      for (const r of page) rows.push(cols.map((c) => r[c] ?? null));
      if (page.length < 1000) break;
    }
    data.tables[name] = { columns: cols, rows };
  }
  return data;
}

function counts(t: D1Target, tables: readonly string[]): Record<string, number> {
  const row =
    readOnly(
      t,
      `SELECT ${tables.map((n) => `(SELECT count(*) FROM ${q(n)}) AS ${q(n)}`).join(', ')}`,
    )[0] ?? {};
  return Object.fromEntries(tables.map((n) => [n, Number(row[n] ?? -1)]));
}

function keysOf(t: D1Target): TableKeys {
  return tableKeys(
    d1Query<{ tbl: string; col: string; ref: string; nn: number }>(t, FOREIGN_KEYS_SQL),
    d1Query<{ tbl: string; col: string }>(t, PRIMARY_KEYS_SQL),
  );
}

function runSql(t: D1Target, dir: string, name: string, statements: readonly string[]): void {
  if (statements.length === 0) return;
  const file = path.join(dir, `${name}.sql`);
  writeFileSync(file, `${statements.join('\n')}\n`);
  d1File(t, file);
}

function textColumnsOf(t: D1Target, tables: readonly string[]): Record<string, string[]> {
  return Object.fromEntries(
    tables.map((n) => [
      n,
      columns(t, n)
        .filter((c) => /TEXT|^$/i.test(c.type))
        .map((c) => c.name),
    ]),
  );
}

/** Rows carrying a test marker, table by table (only tables with any). */
function markerRows(t: D1Target, text: Record<string, string[]>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [table, cols] of Object.entries(text)) {
    if (cols.length === 0) continue;
    const n = Number(readOnly(t, markerCountSql(table, cols))[0]?.['n'] ?? -1);
    if (n !== 0) out[table] = n;
  }
  return out;
}

function brokenLinks(t: D1Target): number {
  return d1Query(t, 'PRAGMA foreign_key_check').length;
}

function migrations(t: D1Target): string[] {
  return (readOnly(t, 'SELECT name FROM d1_migrations ORDER BY name') as Array<{ name: string }>)
    .map((r) => r.name)
    .sort();
}

function privateKeys(t: D1Target): string[] {
  const keys = new Set<string>();
  for (const sql of PRIVATE_KEY_QUERIES)
    for (const r of readOnly(t, sql)) if (typeof r['k'] === 'string') keys.add(r['k']);
  return [...keys].sort();
}

function writeKeys(file: string, keys: string[]): void {
  writeFileSync(file, `${keys.join('\n')}\n`);
  log(`wrote ${keys.length} private file keys to the --keys-out file (for restore:media --only)`);
}

function printLedger(rows: ReturnType<typeof moveLedger>, arrived?: Record<string, number>): void {
  const head = [
    'table',
    'staging',
    'test rows',
    'left behind',
    'dropped',
    'moving',
    ...(arrived ? ['arrived'] : []),
  ];
  const lines = rows.map((r) => [
    r.table,
    String(r.staging),
    String(r.testRows),
    String(r.leftBehind),
    String(r.dropped),
    String(r.moving),
    ...(arrived ? [String(arrived[r.table] ?? '?')] : []),
  ]);
  const total = (k: 'staging' | 'testRows' | 'leftBehind' | 'dropped' | 'moving') =>
    String(rows.reduce((s, r) => s + r[k], 0));
  lines.push([
    'TOTAL',
    total('staging'),
    total('testRows'),
    total('leftBehind'),
    total('dropped'),
    total('moving'),
    ...(arrived ? [String(rows.reduce((s, r) => s + (arrived[r.table] ?? 0), 0))] : []),
  ]);
  const width = head.map((h, i) => Math.max(h.length, ...lines.map((l) => (l[i] ?? '').length)));
  const fmt = (cells: string[]) =>
    cells.map((c, i) => (i === 0 ? c.padEnd(width[i] ?? 0) : c.padStart(width[i] ?? 0))).join('  ');
  log(fmt(head));
  for (const l of lines) log(fmt(l));
}

// ------------------------------------------------------------------ main

const write = flag('--write');
const verifyOnly = flag('--verify');
const dropFile = arg('--drop');
const fromFile = arg('--from');
const keysOut = arg('--keys-out');
const sourceLocal = arg('--source-local');
const targetLocal = arg('--target-local');

const source: D1Target = sourceLocal
  ? { kind: 'local', persistTo: path.resolve(sourceLocal) }
  : { kind: 'remote', env: 'staging' };
const target: D1Target = targetLocal
  ? { kind: 'local', persistTo: path.resolve(targetLocal) }
  : { kind: 'remote', env: 'production' };
const targetName = targetLocal ? 'the local target' : 'production';

process.on('uncaughtException', (e) => {
  console.error(
    e instanceof Stop ? `STOP: ${e.message}` : `FAILED: ${e.message.split('\n')[0] ?? ''}`,
  );
  process.exit(1);
});
if (verifyOnly) {
  await verify();
  process.exit(0);
}
if (!dropFile && !flag('--no-drops'))
  usage('give --drop <marked sheet.csv>, or --no-drops to move everything');
if (dropFile && flag('--no-drops')) usage('--drop and --no-drops together');
if (write && !keysOut) usage('--write needs --keys-out <file> (the files to restore next)');

const sheet: DropSheet = dropFile
  ? parseDropSheet(readFileSync(dropFile, 'utf8'))
  : { drops: [], keeps: [], blank: [] };
log(
  `Sheet: ${sheet.drops.length} to drop, ${sheet.keeps.length} marked keep, ${sheet.blank.length} left blank (kept).`,
);

// 1. Read the source: only the tables that move, and the schema version.
let data: DbExport;
if (fromFile) {
  const whole = parseExport(await gunzip(new Uint8Array(readFileSync(fromFile))));
  const unknown = Object.keys(whole.tables).filter((n) => !MOVE_TABLES[n]);
  if (unknown.length > 0)
    stop(`the export has tables nobody has decided about: ${unknown.join(', ')}`);
  data = {
    ...whole,
    tables: Object.fromEntries(
      Object.entries(whole.tables).filter(
        ([n]) => MOVING_TABLES.includes(n) || n === 'd1_migrations',
      ),
    ),
  };
  log(`Source: export file from ${data.exportedAt}.`);
} else {
  const names = tableNames(source);
  const unknown = names.filter((n) => !MOVE_TABLES[n]);
  if (unknown.length > 0)
    stop(
      `staging has tables nobody has decided about: ${unknown.join(', ')} (classify them in move-report.ts)`,
    );
  data = readTables(source, [...MOVING_TABLES.filter((n) => names.includes(n)), 'd1_migrations']);
  log(
    `Source: ${sourceLocal ? 'a local database' : "staging's live database"}, read ${data.exportedAt}.`,
  );
}
const missing = MOVING_TABLES.filter((n) => !data.tables[n]);
if (missing.length > 0) stop(`the source lacks tables: ${missing.join(', ')}`);

// 2. Load it into a scratch database with the restore code.
const scratchDir = mkdtempSync(path.join(tmpdir(), 'cg-move-'));
const scratch: D1Target = { kind: 'local', persistTo: path.join(scratchDir, 'db') };
const sqlDir = path.join(scratchDir, 'sql');
writeFileSync(
  path.join(scratchDir, 'README.txt'),
  'Private data from the collection move. Delete this folder.\n',
);
let exitCode = 0;
try {
  mkdirSync(sqlDir, { recursive: true });
  d1Migrate(scratch);
  if (JSON.stringify(migrations(scratch)) !== JSON.stringify(exportedMigrations(data)))
    stop('the source has a different schema version than this code; use the matching commit');
  const keys = keysOf(scratch);
  runSql(scratch, sqlDir, 'load', restoreStatements(data, keys));
  if (brokenLinks(scratch) > 0)
    stop('the source has broken links (was it edited during the read?)');
  const loaded = counts(scratch, MOVING_TABLES);
  const off = MOVING_TABLES.filter((n) => loaded[n] !== data.tables[n]?.rows.length);
  if (off.length > 0) stop(`scratch load differs from the source in: ${off.join(', ')}`);
  log(
    `ok   scratch database loaded: ${MOVING_TABLES.length} tables, ${Object.values(loaded).reduce((a, b) => a + b, 0)} rows, links intact`,
  );

  // 3. Take out the test rows (D-56).
  const text = textColumnsOf(scratch, MOVING_TABLES);
  for (const t of SENTINEL_ID_TABLES) {
    const n = Number(readOnly(scratch, suspiciousMarkerSql(t, text[t] ?? []))[0]?.['n'] ?? 0);
    if (n > 0)
      stop(`${n} real row(s) in ${t} contain a test marker; look at them by hand before moving`);
  }
  const before = markerRows(scratch, text);
  const order = loadOrder(MOVING_TABLES.slice(), keys.foreignKeys);
  runSql(scratch, sqlDir, 'test-rows', sentinelDeleteStatements(order, text));
  const afterTestRows = counts(scratch, MOVING_TABLES);
  log(
    `ok   test rows taken out of ${Object.keys(before).length} tables (${Object.values(before).reduce((a, b) => a + b, 0)} marked rows, plus their children)`,
  );

  // 4. Settings that belong to staging.
  runSql(scratch, sqlDir, 'settings', [settingsLeftBehindStatement()]);
  const afterSettings = counts(scratch, MOVING_TABLES);

  // 5. The owner's drops.
  const present = (d: Drop) =>
    readOnly(scratch, `SELECT count(*) AS n FROM ${q(d.table)} WHERE id = '${d.id}'`)[0]?.['n'] ===
    1;
  const notFound = sheet.drops.filter((d) => !present(d));
  if (notFound.length > 0)
    log(
      `note ${notFound.length} row(s) marked drop are not in the source any more (removed on staging since?)`,
    );
  const depth = new Map<string, number>();
  const cats = sheet.drops.filter((d) => d.table === 'categories').map((d) => `'${d.id}'`);
  if (cats.length > 0)
    for (const r of readOnly(
      scratch,
      `SELECT descendant_id AS id, max(depth) AS d FROM category_closure WHERE descendant_id IN (${cats.join(', ')}) GROUP BY descendant_id`,
    ))
      depth.set(String(r['id']), Number(r['d']));
  try {
    runSql(scratch, sqlDir, 'drops', dropStatements(sheet.drops, depth));
  } catch {
    stop(
      'a drop was refused (most likely a category still used by a kept item, or a parent category kept while its child is dropped); fix the sheet',
    );
  }
  const afterDrops = counts(scratch, MOVING_TABLES);
  runSql(scratch, sqlDir, 'search', [REBUILD_SEARCH_INDEX]);

  // 6. Check the result.
  if (brokenLinks(scratch) > 0) stop('links broken after taking rows out');
  const allText = textColumnsOf(scratch, tableNames(scratch));
  const left = markerRows(scratch, allText);
  if (Object.keys(left).length > 0) stop(`test markers left in: ${Object.keys(left).join(', ')}`);
  const stays = Object.entries(MOVE_TABLES)
    .filter(([, t]) => t.rule === 'stays')
    .map(([n]) => n);
  const staysRows = counts(scratch, stays);
  if (Object.values(staysRows).some((n) => n !== 0))
    stop('a table that stays behind has rows in the scratch database');
  const stillThere = sheet.drops.filter(present);
  if (stillThere.length > 0) stop(`${stillThere.length} dropped row(s) still present`);
  const keptGone = [...sheet.keeps, ...sheet.blank].filter((d) => !present(d));
  log('ok   no test marker anywhere, links intact, stays-behind tables empty, every drop gone');
  if (keptGone.length > 0)
    log(
      `note ${keptGone.length} kept row(s) not moving (gone from staging since the sheet, or a child of a dropped row)`,
    );
  const ledger = moveLedger({ loaded, afterTestRows, afterSettings, afterDrops });
  const keysToRestore = privateKeys(scratch);
  log(`     private files the moved database points to: ${keysToRestore.length}`);

  // 7. The target must be empty, with the same schema.
  if (JSON.stringify(migrations(target)) !== JSON.stringify(exportedMigrations(data)))
    stop(`${targetName}'s schema version differs from the source's`);
  const targetBefore = counts(target, MOVING_TABLES);
  const busy = Object.entries(targetBefore).filter(([, n]) => n !== 0);
  if (busy.length > 0)
    stop(
      `${targetName} already holds content (${busy.map(([t, n]) => `${t} ${n}`).join(', ')}); the move only fills an empty database`,
    );
  log(
    `ok   ${targetName} is empty and on the same schema version (${exportedMigrations(data).length} migrations)`,
  );

  if (!write) {
    printLedger(ledger);
    log(`\nPlan only: nothing was written to ${targetName}. Add --write to load it.`);
  } else {
    // 8. The undo point, then one import.
    if (!targetLocal) {
      let bookmark: unknown;
      try {
        const out = wrangler(['d1', 'time-travel', 'info', PRODUCTION_DB, '--json']);
        bookmark = (JSON.parse(out.slice(out.indexOf('{'))) as { bookmark?: unknown }).bookmark;
      } catch {
        bookmark = undefined;
      }
      if (typeof bookmark !== 'string' || bookmark.length === 0)
        stop('could not take a Time Travel bookmark; nothing written');
      log(`ok   restore point before writing: bookmark ${bookmark}`);
      log(
        `     to undo: npx wrangler d1 time-travel restore ${PRODUCTION_DB} --bookmark=${bookmark}`,
      );
    }
    const moved = readTables(scratch, MOVING_TABLES);
    try {
      runSql(target, sqlDir, 'production', restoreStatements(moved, keysOf(target)));
    } catch {
      stop(
        `the import into ${targetName} failed part-way or entirely; undo with the bookmark above, then look at the error (run again with the same files)`,
      );
    }
    // 9. The same checks on the target.
    const arrived = counts(target, MOVING_TABLES);
    printLedger(ledger, arrived);
    const differ = MOVING_TABLES.filter((n) => arrived[n] !== afterDrops[n]);
    if (differ.length > 0) stop(`${targetName} differs from the plan in: ${differ.join(', ')}`);
    if (brokenLinks(target) > 0) stop(`links broken in ${targetName}`);
    // The content tables only: request logs such as not_found_paths record
    // whatever visitors typed, the leak crawl's own probe addresses included.
    const leftThere = markerRows(target, textColumnsOf(target, MOVING_TABLES));
    if (Object.keys(leftThere).length > 0)
      stop(`test markers found in ${targetName}: ${Object.keys(leftThere).join(', ')}`);
    log(`ok   ${targetName}: every table matches the plan, links intact, no test marker`);
    writeKeys(path.resolve(keysOut ?? ''), privateKeys(target));
    log(
      '\nNext: restore:media --only <keys file>, then Tools → Watermark → Rebuild every public file, then --verify.',
    );
  }
} catch (e) {
  exitCode = 1;
  if (e instanceof Stop) console.error(`STOP: ${e.message}`);
  else console.error(`FAILED: ${e instanceof Error ? (e.message.split('\n')[0] ?? '') : 'error'}`);
} finally {
  if (flag('--keep-scratch')) log(`kept the scratch folder (private data): ${scratchDir}`);
  else rmSync(scratchDir, { recursive: true, force: true });
}
process.exit(exitCode);

/** Read-only checks of the target after the move and the rebuild. */
async function verify(): Promise<void> {
  const c = counts(target, MOVING_TABLES);
  log(
    `${targetName}: ${c['items']} items, ${c['media']} photos and videos, ${c['categories']} categories, ${c['tags']} tags`,
  );
  let bad = 0;
  // Content tables only (request logs hold whatever visitors typed).
  const left = markerRows(target, textColumnsOf(target, MOVING_TABLES));
  if (Object.keys(left).length > 0) {
    bad++;
    log(`FAIL test markers in: ${Object.keys(left).join(', ')}`);
  } else log('ok   no test marker anywhere');
  if (brokenLinks(target) > 0) {
    bad++;
    log('FAIL broken links');
  } else log('ok   links intact');
  const priv = privateKeys(target);
  if (keysOut) writeKeys(path.resolve(keysOut), priv);
  const pub = (readOnly(target, PUBLIC_KEY_QUERY) as Array<{ k: string }>).map((r) => r.k);
  if (!targetLocal) {
    const { openBucket } = await import('./restore-media.ts');
    for (const [name, want] of [
      [PRODUCTION_PRIVATE_BUCKET, priv],
      [PRODUCTION_PUBLIC_BUCKET, pub],
    ] as const) {
      const opened = await openBucket(name, false, undefined);
      try {
        const have = new Set<string>();
        let cursor: string | undefined;
        do {
          const page = await opened.bucket.list({ limit: 1000, ...(cursor ? { cursor } : {}) });
          for (const o of page.objects) have.add(o.key);
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
        const absent = want.filter((k) => !have.has(k)).length;
        if (absent > 0) {
          bad++;
          log(`FAIL ${name}: ${absent} of ${want.length} files the database points to are missing`);
        } else
          log(
            `ok   ${name}: all ${want.length} files the database points to are there (${have.size} in the bucket)`,
          );
      } finally {
        await opened.dispose();
      }
    }
  }
  if (bad > 0) {
    console.error(`verify: ${bad} check(s) failed`);
    process.exit(1);
  }
  log('verify: all checks passed');
}
