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

/** Writes rows in one batch: each user agent and network once, then the row. */
export async function writeRows(db: D1Database, rows: RequestRow[]): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  for (const r of rows) {
    if (r.userAgent) {
      statements.push(
        db
          .prepare('INSERT INTO log_user_agents (text) VALUES (?) ON CONFLICT (text) DO NOTHING')
          .bind(r.userAgent),
      );
    }
    if (r.asn !== null) {
      statements.push(
        db
          .prepare('INSERT INTO log_networks (asn, org) VALUES (?, ?) ON CONFLICT (asn) DO NOTHING')
          .bind(r.asn, r.asOrg),
      );
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO log_requests
             (at, worker, ip, visitor, country, asn, method, host, path, status, rule,
              ua_id, referrer_host, identity, ray_id, bot, count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
              (SELECT id FROM log_user_agents WHERE text = ?), ?, ?, ?, ?, ?)`,
        )
        .bind(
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
        ),
    );
  }
  if (statements.length > 0) await db.batch(statements);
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
  await writeRows(bindings.db, [{ ...row, rule, count: n }]);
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
 * or not found, it only counts toward a `probe_summary` row. A visitor's
 * not-found answers past the first few a minute count toward a
 * `not_found_summary` row. Everything else: within the visitor's allowance,
 * its own row; past it, counted in memory, and at most one summary row a
 * minute. If the allowance can't be checked, the request is logged (failing
 * open costs at most a row). Never throws: a logging failure must not affect
 * the answer.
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
      await writeRows(bindings.db, [row]);
      return;
    }
    if (row.rule === PROBE_RULE) {
      await summarise(bindings, `probe:${key}`, row, PROBE_SUMMARY_RULE);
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
      await writeRows(bindings.db, [row]);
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
