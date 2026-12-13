/**
 * The security log's every-request tier (D-98, D-106 (2), M7 step 2): who
 * asked for what, when, from where, and what they got. Written by the public
 * and admin pipelines after each answer is ready (`waitUntil`, so a page never
 * waits for it), into its own database (binding SECLOG, `cg-seclog-<env>`),
 * read only by the admin. Holds IP addresses: admin-only, never shown
 * publicly, never backed up or exported, deleted after 90 days.
 *
 * It mustn't become a lever (one visitor's flood turning into a flood of
 * database writes): each visitor gets a logging allowance a minute (a
 * rate-limit binding, nothing stored). Past it, requests are only counted in
 * this Worker's memory, and at most one summary row a minute per visitor
 * says how many more there were (at least: counts in a Worker instance that
 * Cloudflare recycles are lost, which only ever undercounts).
 *
 * Junk on the public site is summarised the same way (D-135): requests for
 * attack paths that the site refuses or doesn't have (`probe`), and a
 * visitor's not-found answers past the first few a minute. An attack path
 * the site *answers* (`probe_answered`) always gets its own row: that's a
 * real misconfiguration, never folded into a summary.
 *
 * Train 8 (load resilience): on the public Worker, rows are buffered in this
 * instance's memory and written as one D1 batch every second or two, not one
 * request each. And the requests a page makes by the dozen (photos, feed
 * pages, like checks, beacons) no longer get a row each: they become one
 * `minute_summary` row per visitor per minute with how many there were, of
 * which kinds, how many different photo files, and the worst answer. Page
 * loads, refusals, errors (500 and over), attack paths and everything on the
 * admin keep their own rows. An instance that Cloudflare recycles before its
 * batch is written loses a second or two of rows (and its open summaries),
 * which only ever undercounts.
 *
 * Shared by the public and admin Workers: imports nothing admin-only.
 */
import { visitorOf } from './contact-backoff.ts';
import { logEvent } from './errors.ts';

/** Requests are kept 90 days (D-98). */
export const REQUEST_LOG_DAYS = 90;
/** Findings are security events in D-98's sense: 12 months. */
export const FINDINGS_DAYS = 365;

/**
 * An internal response header an app sets to say which rule refused a
 * request (a limit, the hotlink rule). The pipeline reads it into the log and
 * removes it, so it never reaches a visitor.
 */
export const RULE_HEADER = 'x-cg-rule';

/** Summary rows carry this rule; their `count` is how many requests they stand for. */
export const OVERFLOW_RULE = 'log_overflow';

/**
 * Rules this module sets itself on public requests (D-135). `probe`: an
 * attack path refused or not found (never written one by one, only counted
 * into a `probe_summary` row). `probe_answered`: an attack path answered 2xx
 * or 304, always written. `not_found_summary`: a visitor's not-found answers
 * past the first {@link NOT_FOUND_ROWS_PER_MINUTE} in a minute.
 */
export const PROBE_RULE = 'probe';
export const PROBE_ANSWERED_RULE = 'probe_answered';
export const PROBE_SUMMARY_RULE = 'probe_summary';
export const NOT_FOUND_SUMMARY_RULE = 'not_found_summary';

/**
 * A visitor's photos, feed pages, like checks and beacons over about a minute,
 * in one row (Train 8): `count` requests, `files` different photo files,
 * `detail` how many of each kind, `status` the worst answer.
 */
export const MINUTE_SUMMARY_RULE = 'minute_summary';

/** Ordinary not-found answers written one by one per visitor per minute. */
export const NOT_FOUND_ROWS_PER_MINUTE = 10;

/**
 * Paths no visitor of this site has a reason to ask for: other software's
 * admin pages and files that leak secrets. Matched case-insensitively as a
 * prefix of the path, except the entries starting with `%`, which match
 * anywhere in it (the site serves no PHP or ASP pages at all, and its own
 * addresses have no dots except in media files' extensions). A test checks
 * that none of the public site's real routes matches.
 */
export const PROBE_PATTERNS = [
  '/wp-',
  '/wordpress',
  '/xmlrpc',
  '/.env',
  '/.git',
  '/.svn',
  '/.aws',
  '/.ssh',
  '/.ds_store',
  '/.vscode',
  '/phpmyadmin',
  '/pma',
  '/cgi-bin',
  '/vendor/',
  '/server-status',
  '/actuator',
  '/admin',
  '/login',
  '/user/login',
  '/boaform',
  '/hnap1',
  '/owa/',
  '/autodiscover',
  '/config.',
  '/backup',
  '%.php',
  '%.asp',
  '%.jsp',
  '%.cgi',
  '%.sql',
  '%.bak',
] as const;

/** Whether a path is one only attack tools ask for (see {@link PROBE_PATTERNS}). */
export function isProbePath(path: string): boolean {
  const p = path.toLowerCase();
  return PROBE_PATTERNS.some((pattern) =>
    pattern.startsWith('%') ? p.includes(pattern.slice(1)) : p.startsWith(pattern),
  );
}

/** An answer that means the site has something there (not refused, not missing). */
function answered(status: number): boolean {
  return (status >= 200 && status < 300) || status === 304;
}

interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface RequestLogBindings {
  db: D1Database;
  /** The per-visitor logging allowance (e.g. 120 a minute). */
  allowance: RateLimiter;
  /** One summary row a minute per visitor past the allowance (limit 1 a minute). */
  summary: RateLimiter;
}

export interface RequestFacts {
  worker: 'public' | 'admin';
  status: number;
  /** Which rule refused it, if any. */
  rule?: string;
  /** The verified Access identity (admin only). */
  identity?: string;
}

/** One request's row, as written. Exported for tests. */
export interface RequestRow {
  at: string;
  worker: 'public' | 'admin';
  ip: string;
  visitor: string;
  country: string;
  asn: number | null;
  asOrg: string;
  method: string;
  host: string;
  path: string;
  status: number;
  rule: string;
  userAgent: string;
  referrerHost: string;
  identity: string;
  rayId: string;
  bot: string;
  count: number;
  /** Minute summaries only: different photo files fetched. */
  files?: number;
  /** Minute summaries only: how many of each kind, in plain words (no visitor text). */
  detail?: string;
}

// Control characters (C0, DEL, C1) never go into the log: it is read on the
// admin's pages and in alert emails.
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;
const clean = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(CONTROLS, ' ').slice(0, max) : '';

/** The referring site's host only (never the full address), or ''. */
export function referrerHost(header: string | null): string {
  if (!header) return '';
  try {
    return clean(new URL(header).hostname.toLowerCase(), 120);
  } catch {
    return '';
  }
}

/** What the log keeps about one request (no query string, no body, no cookies). */
export function requestRow(request: Request, facts: RequestFacts, now: Date): RequestRow {
  const cf = (request as { cf?: Record<string, unknown> }).cf ?? {};
  const url = new URL(request.url);
  const ip = clean(request.headers.get('cf-connecting-ip'), 64) || 'unknown';
  return {
    at: now.toISOString(),
    worker: facts.worker,
    ip,
    visitor: visitorOf(ip),
    country: clean(cf['country'], 8),
    asn: typeof cf['asn'] === 'number' ? cf['asn'] : null,
    asOrg: clean(cf['asOrganization'], 120),
    method: clean(request.method, 10),
    host: clean(url.hostname, 120),
    path: clean(url.pathname, 300),
    status: facts.status,
    rule: clean(facts.rule ?? '', 60),
    userAgent: clean(request.headers.get('user-agent'), 400),
    referrerHost: referrerHost(request.headers.get('referer')),
    identity: clean(facts.identity ?? '', 254),
    rayId: clean(request.headers.get('cf-ray'), 64),
    bot: clean(cf['verifiedBotCategory'], 60),
    count: 1,
  };
}

/** Writes rows in one batch: each user agent and network once, then the rows. */
export async function writeRows(db: D1Database, rows: RequestRow[]): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  const agents = new Set<string>();
  const networks = new Set<number>();
  for (const r of rows) {
    if (r.userAgent && !agents.has(r.userAgent)) {
      agents.add(r.userAgent);
      statements.push(
        db
          .prepare('INSERT INTO log_user_agents (text) VALUES (?) ON CONFLICT (text) DO NOTHING')
          .bind(r.userAgent),
      );
    }
    if (r.asn !== null && !networks.has(r.asn)) {
      networks.add(r.asn);
      statements.push(
        db
          .prepare('INSERT INTO log_networks (asn, org) VALUES (?, ?) ON CONFLICT (asn) DO NOTHING')
          .bind(r.asn, r.asOrg),
      );
    }
  }
  for (const r of rows) {
    const values = [
      r.at,
      r.worker,
      r.ip,
      r.visitor,
      r.country,
      r.asn,
      r.method,
      r.host,
      r.path,
      r.status,
      r.rule,
      r.userAgent,
      r.referrerHost,
      r.identity,
      r.rayId,
      r.bot,
      r.count,
    ];
    // Only summaries name the two columns migration 0002 added, so ordinary
    // rows are written the same way before and after it.
    const summary = r.files !== undefined || r.detail !== undefined;
    statements.push(
      db
        .prepare(
          `INSERT INTO log_requests
             (at, worker, ip, visitor, country, asn, method, host, path, status, rule,
              ua_id, referrer_host, identity, ray_id, bot, count${summary ? ', files, detail' : ''})
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
              (SELECT id FROM log_user_agents WHERE text = ?), ?, ?, ?, ?, ?${summary ? ', ?, ?' : ''})`,
        )
        .bind(...values, ...(summary ? [r.files ?? 0, clean(r.detail ?? '', 200)] : [])),
    );
  }
  if (statements.length > 0) await db.batch(statements);
}

// ------------------------------------------------------- batching (Train 8)

/** How the public Worker's batch is timed. Production values; tests shorten them. */
export const LOG_TIMING = {
  /** A row waits at most this long for others before the batch is written. */
  batchMs: 1_500,
  /** A minute summary is written once its visitor has been quiet this long... */
  idleMs: 20_000,
  /** ...or this long after its first request, whichever comes first. */
  windowMs: 60_000,
} as const;

/**
 * At most this many rows go in one D1 batch (about three statements each at
 * worst, well under the 1,000 queries one request may make); more wait for
 * the next. Past MAX_BUFFERED_ROWS waiting (the log's database unreachable
 * for a while), new rows are dropped: an undercount, never a memory leak.
 */
const ROWS_PER_BATCH = 200;
const MAX_BUFFERED_ROWS = 5_000;
/** Open minute summaries per instance; past it, all are closed (written) early. */
const MINUTE_MAX_VISITORS = 2_000;
/** Different photo files remembered per summary; past it, each file counts as new. */
const MINUTE_MAX_FILES = 200;

let timing: { batchMs: number; idleMs: number; windowMs: number } = { ...LOG_TIMING };

/** Tests: shorter waits (0 writes each row at once). */
export function setRequestLogTimingForTests(t: Partial<typeof timing>): void {
  timing = { ...LOG_TIMING, ...t };
}

/** The requests summarised per minute (photos, feed pages, like checks, beacons). */
export type MinuteKind = 'photo' | 'feed' | 'like_check' | 'beacon';

const MINUTE_WORDS: ReadonlyArray<[MinuteKind, string, string]> = [
  ['photo', 'photo', 'photos'],
  ['feed', 'feed page', 'feed pages'],
  ['like_check', 'like check', 'like checks'],
  ['beacon', 'beacon', 'beacons'],
];

/**
 * Which minute-summary kind a public request is, or null for one that keeps
 * its own row: anything a browser navigated to (a page load, even of a photo
 * opened in its own tab), anything refused or failed (500 and over), and
 * everything else the site serves.
 */
export function minuteKind(row: RequestRow, request: Request): MinuteKind | null {
  if (row.worker !== 'public' || row.rule || row.status >= 500) return null;
  if (request.headers.get('sec-fetch-mode') === 'navigate') return null;
  const read = row.method === 'GET' || row.method === 'HEAD';
  if (read && row.path.startsWith('/media/')) return 'photo';
  if (read && row.path === '/feed') return 'feed';
  if (read && row.path === '/like') return 'like_check';
  if (row.method === 'POST' && row.path === '/beacon') return 'beacon';
  return null;
}

interface MinuteSummary {
  /** The first request's row: where from, which browser, one example path. */
  row: RequestRow;
  /** The first request's time as logged (its `at`). */
  startAt: number;
  /** Wall-clock times of the first and latest request, for when to write it. */
  startReal: number;
  lastReal: number;
  count: number;
  kinds: Partial<Record<MinuteKind, number>>;
  /** Photo files answered (200, 206, 304), by a hash of the path. */
  files: Set<number>;
  moreFiles: number;
  worst: number;
}

let rowsWaiting: RequestRow[] = [];
/** When the first of the rows waiting arrived (wall clock). */
let rowsSince = 0;
const minutes = new Map<string, MinuteSummary>();
let closedMinutes: MinuteSummary[] = [];
let batchDb: D1Database | null = null;

/** For tests: forget everything waiting to be written. */
export function resetRequestLogBatch(): void {
  rowsWaiting = [];
  rowsSince = 0;
  minutes.clear();
  closedMinutes = [];
  batchDb = null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** FNV-1a: a small number standing for a path, so a summary's file list stays small. */
function hashOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const summaryDue = (m: MinuteSummary) =>
  Math.min(m.startReal + timing.windowMs, m.lastReal + timing.idleMs);

function summaryRow(m: MinuteSummary): RequestRow {
  const detail = MINUTE_WORDS.filter(([k]) => m.kinds[k])
    .map(([k, one, many]) => {
      const n = m.kinds[k] ?? 0;
      return `${n} ${n === 1 ? one : many}`;
    })
    .join(', ');
  return {
    ...m.row,
    at: new Date(m.startAt).toISOString(),
    status: m.worst,
    rule: MINUTE_SUMMARY_RULE,
    count: m.count,
    files: m.files.size + m.moreFiles,
    detail,
  };
}

/**
 * Writes everything waiting (rows and closed summaries), a batch at a time.
 * Whoever calls it first after a wait does the writing; later callers find
 * nothing left. Only the waiting data is shared between requests, never a
 * promise: each request waits on its own timer and does its own I/O, which
 * is what Cloudflare's runtime expects. Never rejects.
 */
async function writeWaiting(): Promise<void> {
  const db = batchDb;
  if (!db) return;
  for (let i = 0; i <= MAX_BUFFERED_ROWS / ROWS_PER_BATCH; i++) {
    const summaries = closedMinutes.splice(0, ROWS_PER_BATCH);
    const rows = rowsWaiting.splice(0, ROWS_PER_BATCH - summaries.length);
    if (rowsWaiting.length === 0) rowsSince = 0;
    rows.push(...summaries.map(summaryRow));
    if (rows.length === 0) return;
    try {
      await writeRows(db, rows);
    } catch (err) {
      logEvent('warn', 'request_log_batch_not_written', {
        rows: rows.length,
        error: err instanceof Error ? err.name : 'error',
      });
    }
  }
}

/**
 * Adds a row to the public Worker's batch, then waits until the batch is due
 * ({@link LOG_TIMING.batchMs} after its first row, or at once when it is
 * full) and writes it unless another request already has. The promise
 * settles after that, so the caller's `waitUntil` keeps the instance alive
 * for the write.
 */
async function queueRow(db: D1Database, row: RequestRow): Promise<void> {
  if (rowsWaiting.length >= MAX_BUFFERED_ROWS) return;
  batchDb = db;
  if (rowsWaiting.length === 0) rowsSince = Date.now();
  rowsWaiting.push(row);
  const due = rowsWaiting.length >= ROWS_PER_BATCH ? 0 : rowsSince + timing.batchMs;
  await sleep(Math.max(0, due - Date.now()));
  await writeWaiting();
}

/**
 * Counts a request into its visitor's minute summary. A summary is written
 * when its visitor has been quiet for {@link LOG_TIMING.idleMs}, or a minute
 * after it began, whichever is first; a request after that starts the next
 * one. Each request waits until its summary would be due and, if no later
 * request has joined the summary meanwhile, closes and writes it (so the
 * latest request is always the one holding the instance alive, never for
 * more than the idle time: under the 30 seconds Cloudflare allows).
 */
async function countInMinute(
  db: D1Database,
  row: RequestRow,
  kind: MinuteKind,
  now: Date,
): Promise<void> {
  batchDb = db;
  const key = `${row.worker}:${row.visitor}`;
  const at = now.getTime();
  const real = Date.now();
  let m = minutes.get(key);
  if (m && at - m.startAt >= timing.windowMs) {
    minutes.delete(key);
    closedMinutes.push(m);
    m = undefined;
  }
  if (!m) {
    if (minutes.size >= MINUTE_MAX_VISITORS) {
      closedMinutes.push(...minutes.values());
      minutes.clear();
    }
    m = {
      row: { ...row },
      startAt: at,
      startReal: real,
      lastReal: real,
      count: 0,
      kinds: {},
      files: new Set(),
      moreFiles: 0,
      worst: 0,
    };
    minutes.set(key, m);
  }
  m.count++;
  m.kinds[kind] = (m.kinds[kind] ?? 0) + 1;
  m.worst = Math.max(m.worst, row.status);
  m.lastReal = real;
  if (kind === 'photo' && answered(row.status)) {
    const h = hashOf(row.path);
    if (m.files.has(h)) {
      // Seen this minute already.
    } else if (m.files.size < MINUTE_MAX_FILES) m.files.add(h);
    else m.moreFiles++;
  }
  const mine = m;
  const myCount = m.count;
  await sleep(Math.max(0, summaryDue(m) - Date.now()));
  if (minutes.get(key) === mine && mine.count === myCount) {
    minutes.delete(key);
    closedMinutes.push(mine);
  }
  await writeWaiting();
}

/**
 * Requests summarised rather than written, counted in this Worker instance's
 * memory per visitor (and per kind: past the allowance, attack paths,
 * not-found answers) until the next summary row. Bounded: a flood from very
 * many addresses can't grow it without limit (the counts are dropped, which
 * only undercounts).
 */
const pending = new Map<string, number>();
/** Each visitor's not-found answers in the current clock minute. */
const notFoundSeen = new Map<string, { minute: number; n: number }>();
const MEMORY_MAX_KEYS = 10_000;

/** For tests: forget the in-memory counts. */
export function resetOverflowCounts(): void {
  pending.clear();
  notFoundSeen.clear();
  resetRequestLogBatch();
}

/**
 * Where a row goes: the public Worker's into the batch, the admin's straight
 * into the log (a handful a minute, and detection (a) reads them back).
 */
function writeRow(bindings: RequestLogBindings, row: RequestRow): Promise<void> {
  return row.worker === 'public' ? queueRow(bindings.db, row) : writeRows(bindings.db, [row]);
}

/**
 * Counts one more request under `key` and, at most once a minute per key
 * (the summary limiter), writes one summary row standing for all counted so
 * far. The row is this request's, with the summary's rule and count, so its
 * path is one example.
 */
async function summarise(
  bindings: RequestLogBindings,
  key: string,
  row: RequestRow,
  rule: string,
): Promise<void> {
  const n = (pending.get(key) ?? 0) + 1;
  if (pending.size >= MEMORY_MAX_KEYS && !pending.has(key)) pending.clear();
  pending.set(key, n);
  let write: boolean;
  try {
    write = (await bindings.summary.limit({ key })).success;
  } catch {
    write = false;
  }
  if (!write) return;
  pending.delete(key);
  await writeRow(bindings, { ...row, rule, count: n });
}

/**
 * Whether this not-found answer is past the visitor's first few this clock
 * minute. Forgetting (a full map, a recycled instance) only means more rows,
 * which the allowance still caps.
 */
function pastNotFoundRows(key: string, now: Date): boolean {
  const minute = Math.floor(now.getTime() / 60_000);
  const seen = notFoundSeen.get(key);
  const n = seen && seen.minute === minute ? seen.n + 1 : 1;
  if (notFoundSeen.size >= MEMORY_MAX_KEYS && !notFoundSeen.has(key)) notFoundSeen.clear();
  notFoundSeen.set(key, { minute, n });
  return n > NOT_FOUND_ROWS_PER_MINUTE;
}

/**
 * Logs one request. On the public site an attack path is marked first
 * (unless a rule already refused it): answered, it is always written; refused
 * or not found, it only counts toward a `probe_summary` row. Photos, feed
 * pages, like checks and beacons count toward the visitor's minute summary
 * (see {@link minuteKind}). A visitor's
 * not-found answers past the first few a minute count toward a
 * `not_found_summary` row. Everything else: within the visitor's allowance,
 * its own row; past it, counted in memory, and at most one summary row a
 * minute. If the allowance can't be checked, the request is logged (failing
 * open costs at most a row). Never throws: a logging failure must not affect
 * the answer. On the public Worker the promise settles once the row (or
 * summary) has been written in its batch, so the caller's `waitUntil` keeps
 * the instance alive until then.
 */
export async function logRequest(
  bindings: RequestLogBindings,
  request: Request,
  facts: RequestFacts,
  now: Date = new Date(),
): Promise<void> {
  try {
    const row = requestRow(request, facts, now);
    const key = `${facts.worker}:${row.visitor}`;
    if (facts.worker === 'public' && !row.rule && isProbePath(row.path)) {
      row.rule = answered(row.status) ? PROBE_ANSWERED_RULE : PROBE_RULE;
    }
    if (row.rule === PROBE_ANSWERED_RULE) {
      // Past the allowance too: this is what the owner must hear about.
      await writeRow(bindings, row);
      return;
    }
    if (row.rule === PROBE_RULE) {
      await summarise(bindings, `probe:${key}`, row, PROBE_SUMMARY_RULE);
      return;
    }
    // Photos, feed pages, like checks, beacons: one row a minute per visitor,
    // outside the allowance (it can't become a flood of writes).
    const kind = minuteKind(row, request);
    if (kind) {
      await countInMinute(bindings.db, row, kind, now);
      return;
    }
    if (
      facts.worker === 'public' &&
      row.status === 404 &&
      !row.rule &&
      pastNotFoundRows(key, now)
    ) {
      await summarise(bindings, `404:${key}`, row, NOT_FOUND_SUMMARY_RULE);
      return;
    }
    let within = true;
    try {
      within = (await bindings.allowance.limit({ key })).success;
    } catch {
      within = true;
    }
    if (within) {
      await writeRow(bindings, row);
      return;
    }
    await summarise(bindings, key, row, OVERFLOW_RULE);
  } catch (err) {
    logEvent('warn', 'request_not_logged', {
      worker: facts.worker,
      error: err instanceof Error ? err.name : 'error',
    });
  }
}

/**
 * Reads and removes the app's rule header. Returns the rule and a response
 * without the header (the same one if it had none).
 */
export function takeRule(response: Response): { rule: string; response: Response } {
  const rule = response.headers.get(RULE_HEADER);
  if (rule === null) return { rule: '', response };
  try {
    response.headers.delete(RULE_HEADER);
    return { rule, response };
  } catch {
    // Immutable headers (a fetched response): copy it.
    const copy = new Response(response.body, response);
    copy.headers.delete(RULE_HEADER);
    return { rule, response: copy };
  }
}
