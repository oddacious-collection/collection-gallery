/**
 * The M6 exit criterion as a check (D-98, D-106 (7)): no raw IP address
 * anywhere in storage outside the security log. Scans every table of the
 * database, every text value, for anything shaped like an IPv4 or IPv6
 * address, except `security_events` (the one place IPs are kept, D-98).
 *
 *   node scripts/check-no-ip.ts            the local database (after e2e and
 *                                          leak:local, which send likes, views,
 *                                          searches and contact messages)
 *   node scripts/check-no-ip.ts --staging  a fresh export of staging's database
 *                                          (needs wrangler signed in); the
 *                                          export is deleted afterwards
 *
 * Prints only table and column names and how many values matched, never the
 * values themselves (they would be addresses, or owner data).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.join(import.meta.dirname, '..');
const ALLOWED_TABLES = new Set(['security_events', 'sqlite_sequence', 'd1_migrations', '_cf_KV']);

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4 = new RegExp(`(?<![\\d.])(?:${OCTET}\\.){3}${OCTET}(?![\\d.])`);
// Four or more colon groups (times like 10:00:00 have two), or a "::" form.
const IPV6 =
  /(?<![0-9a-f:])(?:(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}|[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?|::1)(?![0-9a-f:])/i;

export function looksLikeIp(text: string): boolean {
  return IPV4.test(text) || IPV6.test(text);
}

const hits = new Map<string, number>();
function note(table: string, column: string): void {
  const key = `${table}.${column}`;
  hits.set(key, (hits.get(key) ?? 0) + 1);
}

function scanLocal(): number {
  const dir = path.join(ROOT, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  const files = readdirSync(dir).filter((f) => f.endsWith('.sqlite'));
  let tables = 0;
  for (const f of files) {
    const db = new DatabaseSync(path.join(dir, f), { readOnly: true });
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
      name: string;
    }>;
    for (const { name } of names) {
      if (ALLOWED_TABLES.has(name)) continue;
      tables++;
      const rows = db.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}"`).all() as Array<
        Record<string, unknown>
      >;
      for (const row of rows) {
        for (const [col, v] of Object.entries(row)) {
          if (typeof v === 'string' && looksLikeIp(v)) note(name, col);
        }
      }
    }
    db.close();
  }
  return tables;
}

function scanStaging(): number {
  const dir = mkdtempSync(path.join(tmpdir(), 'cg-no-ip-'));
  const out = path.join(dir, 'staging.sql');
  try {
    const r = spawnSync(
      'npx',
      [
        'wrangler',
        'd1',
        'export',
        'DB',
        '--env',
        'staging',
        '--remote',
        '--no-schema',
        '--output',
        out,
      ],
      { cwd: path.join(ROOT, 'apps/admin'), shell: process.platform === 'win32', stdio: 'ignore' },
    );
    if (r.status !== 0) throw new Error('wrangler d1 export failed');
    const seen = new Set<string>();
    for (const line of readFileSync(out, 'utf8').split('\n')) {
      const m = /^INSERT INTO "?([A-Za-z0-9_]+)"?/.exec(line);
      if (!m?.[1]) continue;
      const table = m[1];
      if (ALLOWED_TABLES.has(table)) continue;
      seen.add(table);
      if (looksLikeIp(line)) note(table, '(row)');
    }
    return seen.size;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Self-check: the patterns catch addresses and leave timestamps alone.
for (const ip of [
  '192.0.2.1',
  'x 203.0.113.77 y',
  '2001:db8::1',
  '::1',
  '2001:0db8:85a3:0:0:8a2e:370:7334',
]) {
  if (!looksLikeIp(ip)) throw new Error(`self-check: missed ${ip}`);
}
for (const not of [
  '10:00:00',
  '2026-12-03T04:05:06.000Z',
  '1.2.3',
  'v4.1.2',
  '01SENTJ0000000000000000001',
]) {
  if (looksLikeIp(not)) throw new Error(`self-check: flagged ${not}`);
}

const staging = process.argv.includes('--staging');
const tables = staging ? scanStaging() : scanLocal();
if (hits.size > 0) {
  console.error(
    `IP-shaped values found outside the security log (${staging ? 'staging' : 'local'}):`,
  );
  for (const [where, n] of hits) console.error(`  ${where}: ${n}`);
  process.exit(1);
}
console.log(
  `No IP addresses outside the security log (${staging ? 'staging' : 'local'}, ${tables} tables scanned).`,
);
