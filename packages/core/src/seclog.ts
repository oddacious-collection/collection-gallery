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
 * Requests past the allowance, counted in this Worker instance's memory per
 * visitor until the next summary row. Bounded: a flood from very many
 * addresses can't grow it without limit (the counts are dropped, which only
 * undercounts).
 */
const overflow = new Map<string, number>();
const OVERFLOW_MAX_KEYS = 10_000;

/** For tests: forget the in-memory counts. */
export function resetOverflowCounts(): void {
  overflow.clear();
}

/**
 * Logs one request. Within the visitor's allowance: its own row. Past it:
 * counted in memory, and at most one summary row a minute. If the allowance
 * can't be checked, the request is logged (failing open costs at most a
 * row). Never throws: a logging failure must not affect the answer.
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
    const n = (overflow.get(key) ?? 0) + 1;
    if (overflow.size >= OVERFLOW_MAX_KEYS && !overflow.has(key)) overflow.clear();
    overflow.set(key, n);
    let summarize = false;
    try {
      summarize = (await bindings.summary.limit({ key })).success;
    } catch {
      summarize = false;
    }
    if (!summarize) return;
    overflow.delete(key);
    await writeRows(bindings.db, [{ ...row, rule: OVERFLOW_RULE, count: n }]);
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
