/**
 * The security log as a CSV download (owner decision 2026-12-09: "It's a
 * *security log*"; amends D-98's and D-118 (1)'s "never exported").
 *
 * - **What:** the every-request tier (`log_requests`) or the findings
 *   (`log_findings`) for a range of whole UTC days, optionally one visitor's
 *   only, **with IP addresses**. The file is then personal data on the
 *   owner's computer, outside the automatic deletion: the first line says so.
 * - **Admin-only:** this module is only imported by the admin Worker, behind
 *   Access. The route also refuses anything but a same-origin request (a link
 *   on another site, even the public one, can't start a download).
 * - **Recorded:** each download is a finding (`log_exported`) before the
 *   first byte is sent; if it can't be recorded, no file is made. It goes out
 *   in the daily digest like other findings.
 * - **Streamed:** rows are read in pages by (time, id) and written as they
 *   come, so memory stays flat; a maximum range and a row ceiling keep one
 *   download inside a Worker's limits. A last line says how it ended
 *   (complete, stopped at the ceiling, or stopped by an error), so a cut-off
 *   file never looks complete.
 * - **Safe to open:** RFC 4180 quoting and formula protection (`writeCsv`:
 *   a cell starting with = + - @, a tab or a carriage return, or their
 *   full-width forms, gets a leading `'`). Paths and browsers are typed by
 *   visitors.
 */
import { visitorOf } from '../contact-backoff.ts';
import { logEvent } from '../errors.ts';
import { ulid } from '../ids.ts';
import { writeCsv } from '../import/csv.ts';
import { FINDING_WORDS, addFinding, requestRuleWords, type FindingKind } from './request-log.ts';

/** What can be downloaded. */
export const EXPORT_KINDS = ['requests', 'findings'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

/**
 * The longest range one download may cover, in days. Requests: a month (at
 * the NFR-04 ceiling about 2.5 M rows, so the row ceiling may still stop it;
 * the last line then says so). Findings are few and kept 12 months.
 */
export const EXPORT_MAX_DAYS: Record<ExportKind, number> = { requests: 31, findings: 366 };

/** Rows read per database query. */
export const EXPORT_PAGE_ROWS = 5000;

/**
 * At most this many rows in one file: 100 queries of D1's 1,000 a request,
 * and a few seconds of CPU. Past it the file ends with a line saying where
 * it stopped, so the owner can download the rest with a later start.
 */
export const EXPORT_MAX_ROWS = 500_000;

/** The kind's name in the file name, the first line and the finding. */
const KIND_WORDS: Record<ExportKind, string> = { requests: 'Requests', findings: 'Findings' };

export interface ExportRequest {
  kind: ExportKind;
  /** First day, YYYY-MM-DD (UTC), inclusive. */
  from: string;
  /** Last day, YYYY-MM-DD (UTC), inclusive. */
  to: string;
  /** One visitor's rows only (IPv4 address, or IPv6 /64), or all. */
  visitor: string | undefined;
}

/** Which form field a problem belongs to, and what to tell the owner. */
export interface ExportProblem {
  field: 'kind' | 'from' | 'to' | 'visitor';
  message: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** A YYYY-MM-DD that is a real calendar day, as ms since the epoch (UTC midnight). */
function dayMs(value: string): number | null {
  if (!DAY.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) return null;
  return ms;
}

/**
 * Reads and checks the download's query (`kind`, `from`, `to`, `visitor`).
 * Every problem is returned, each tied to its field, so the page can say
 * exactly why next to the box (the "say why" rule).
 */
export function parseExportQuery(
  params: URLSearchParams,
  now: Date = new Date(),
): { ok: true; value: ExportRequest } | { ok: false; problems: ExportProblem[] } {
  const problems: ExportProblem[] = [];
  const kindRaw = params.get('kind') ?? '';
  const kind = (EXPORT_KINDS as readonly string[]).includes(kindRaw)
    ? (kindRaw as ExportKind)
    : null;
  if (!kind) problems.push({ field: 'kind', message: 'Choose requests or findings.' });

  const from = (params.get('from') ?? '').trim();
  const to = (params.get('to') ?? '').trim();
  const fromMs = dayMs(from);
  const toMs = dayMs(to);
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
  if (from === '') problems.push({ field: 'from', message: 'Choose the first day.' });
  else if (fromMs === null) {
    problems.push({ field: 'from', message: 'Not a date: use the date picker (YYYY-MM-DD).' });
  }
  if (to === '') problems.push({ field: 'to', message: 'Choose the last day.' });
  else if (toMs === null) {
    problems.push({ field: 'to', message: 'Not a date: use the date picker (YYYY-MM-DD).' });
  } else if (toMs > today) {
    problems.push({ field: 'to', message: 'The last day can’t be after today (UTC).' });
  }
  if (fromMs !== null && toMs !== null && toMs <= today) {
    if (fromMs > toMs) {
      problems.push({ field: 'from', message: 'The first day must be on or before the last day.' });
    } else if (kind) {
      const days = (toMs - fromMs) / DAY_MS + 1;
      const max = EXPORT_MAX_DAYS[kind];
      if (days > max) {
        problems.push({
          field: 'from',
          message: `That’s ${days} days; one download of ${kind} covers at most ${max}. Choose a later first day, or download it in parts.`,
        });
      }
    }
  }

  const visitorRaw = (params.get('visitor') ?? '').trim();
  if (visitorRaw.length > 80) {
    problems.push({ field: 'visitor', message: 'That visitor address is too long.' });
  }

  if (problems.length > 0 || !kind) return { ok: false, problems };
  return {
    ok: true,
    value: { kind, from, to, visitor: visitorRaw ? visitorOf(visitorRaw) : undefined },
  };
}

/** The range as ISO times: [since, until). */
function rangeOf(req: ExportRequest): { since: string; until: string } {
  const since = `${req.from}T00:00:00.000Z`;
  const until = new Date(Date.parse(`${req.to}T00:00:00.000Z`) + DAY_MS).toISOString();
  return { since, until };
}

/**
 * The download's file name: what, the range, one visitor or not, and that it
 * holds IP addresses (never the address itself: file names end up in
 * download lists and synced folders' histories).
 */
export function exportFileName(req: ExportRequest): string {
  const who = req.visitor ? '-one-visitor' : '';
  return `security-log-${req.kind}-${req.from}-to-${req.to}${who}-contains-IP-addresses.csv`;
}

/** The file's first line: what, the range, and the warning. */
export function exportTitle(req: ExportRequest, now: Date): string {
  const who = req.visitor ? `, visitor ${req.visitor} only` : '';
  return (
    `Security log: ${KIND_WORDS[req.kind].toLowerCase()} from ${req.from} to ${req.to} (UTC, whole days)${who}. ` +
    `Made ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC. ` +
    'CONTAINS IP ADDRESSES (personal data): keep it out of synced and shared folders, and delete it when the investigation is done.'
  );
}

export const REQUEST_COLUMNS = [
  'time_utc',
  'worker',
  'ip',
  'visitor',
  'country',
  'asn',
  'network',
  'method',
  'host',
  'path',
  'status',
  'rule',
  'rule_meaning',
  'count',
  'browser',
  'verified_bot',
  'referrer_host',
  'admin_identity',
  'ray_id',
] as const;

export const FINDING_COLUMNS = [
  'found_utc',
  'kind',
  'kind_meaning',
  'window_start_utc',
  'window_end_utc',
  'visitor',
  'ip',
  'country',
  'asn',
  'count',
  'detail',
  'emailed_utc',
] as const;

interface RequestCsvRow {
  id: number;
  at: string;
  worker: string;
  ip: string;
  visitor: string;
  country: string;
  asn: number | null;
  network: string;
  method: string;
  host: string;
  path: string;
  status: number;
  rule: string;
  count: number;
  browser: string;
  bot: string;
  referrerHost: string;
  identity: string;
  rayId: string;
  /** Minute summaries only (seclog.ts). */
  files: number;
  detail: string;
}

interface FindingCsvRow {
  id: string;
  at: string;
  kind: string;
  since: string;
  until: string;
  visitor: string;
  ip: string;
  country: string;
  asn: number | null;
  count: number;
  detail: string;
  notifiedAt: string | null;
}

/** "1 row", "2,345 rows". */
const rowsWord = (n: number): string => `${n.toLocaleString('en')} row${n === 1 ? '' : 's'}`;

const str = (v: string | number | null | undefined): string =>
  v === null || v === undefined ? '' : String(v);

function requestCells(r: RequestCsvRow): string[] {
  return [
    r.at,
    r.worker,
    r.ip,
    r.visitor,
    r.country,
    str(r.asn),
    r.network,
    r.method,
    r.host,
    r.path,
    str(r.status),
    r.rule,
    requestRuleWords(r.rule, r.count, r),
    str(r.count),
    r.browser,
    r.bot,
    r.referrerHost,
    r.identity,
    r.rayId,
  ];
}

function findingCells(f: FindingCsvRow): string[] {
  return [
    f.at,
    f.kind,
    FINDING_WORDS[f.kind as FindingKind] ?? f.kind,
    f.since,
    f.until,
    f.visitor,
    f.ip,
    f.country,
    str(f.asn),
    str(f.count),
    f.detail,
    str(f.notifiedAt),
  ];
}

/** Rows as CSV lines (CRLF), quoted and formula-protected, without the byte-order mark. */
export function csvLines(rows: string[][]): string {
  return rows.length === 0 ? '' : writeCsv(rows).slice(1);
}

/** Where the last page ended: the next page starts after it. */
interface Cursor {
  at: string;
  id: string | number;
}

/** One page of rows after `cursor`, oldest first. */
async function readPage(
  db: D1Database,
  req: ExportRequest,
  range: { since: string; until: string },
  cursor: Cursor | null,
  limit: number,
): Promise<string[][] & { last?: Cursor }> {
  const binds: unknown[] = [];
  const where: string[] = [];
  const table = req.kind === 'requests' ? 'r' : 'f';
  if (req.visitor) {
    where.push(`${table}.visitor = ?`);
    binds.push(req.visitor);
  }
  where.push(`${table}.at >= ?`, `${table}.at < ?`);
  binds.push(range.since, range.until);
  if (cursor) {
    where.push(`(${table}.at > ? OR (${table}.at = ? AND ${table}.id > ?))`);
    binds.push(cursor.at, cursor.at, cursor.id);
  }
  binds.push(limit);
  if (req.kind === 'requests') {
    const { results } = await db
      .prepare(
        `SELECT r.id, r.at, r.worker, r.ip, r.visitor, r.country, r.asn,
           coalesce(n.org, '') AS network, r.method, r.host, r.path, r.status, r.rule,
           r.count, coalesce(u.text, '') AS browser, r.bot, r.referrer_host AS referrerHost,
           r.identity, r.ray_id AS rayId, r.files, r.detail
         FROM log_requests r
         LEFT JOIN log_user_agents u ON u.id = r.ua_id
         LEFT JOIN log_networks n ON n.asn = r.asn
         WHERE ${where.join(' AND ')}
         ORDER BY r.at, r.id LIMIT ?`,
      )
      .bind(...binds)
      .all<RequestCsvRow>();
    const rows: string[][] & { last?: Cursor } = results.map(requestCells);
    const tail = results.at(-1);
    if (tail) rows.last = { at: tail.at, id: tail.id };
    return rows;
  }
  const { results } = await db
    .prepare(
      `SELECT f.id, f.at, f.kind, f.since, f.until, f.visitor, f.ip, f.country, f.asn, f.count,
         f.detail, f.notified_at AS notifiedAt
       FROM log_findings f
       WHERE ${where.join(' AND ')}
       ORDER BY f.at, f.id LIMIT ?`,
    )
    .bind(...binds)
    .all<FindingCsvRow>();
  const rows: string[][] & { last?: Cursor } = results.map(findingCells);
  const tail = results.at(-1);
  if (tail) rows.last = { at: tail.at, id: tail.id };
  return rows;
}

/** A plain-text answer that says why (for a request that never reached the form's checks). */
function refuse(status: number, lines: string[]): Response {
  return new Response(`${lines.join('\n')}\n`, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export interface ExportOptions {
  now?: Date;
  pageRows?: number;
  maxRows?: number;
}

/**
 * GET /api/security/export: the whole route. Checks the request, records
 * the download as a finding, then streams the CSV.
 */
export async function securityLogExport(
  seclog: D1Database,
  request: Request,
  opts: ExportOptions = {},
): Promise<Response> {
  const now = opts.now ?? new Date();
  const pageRows = opts.pageRows ?? EXPORT_PAGE_ROWS;
  const maxRows = opts.maxRows ?? EXPORT_MAX_ROWS;

  // Only from the admin's own Security page: a link or form on any other
  // site (the public one included) can't start a download. Browsers send
  // this header on every request; without it, refuse (fail closed).
  if (request.headers.get('sec-fetch-site') !== 'same-origin') {
    return refuse(403, [
      'The security log can only be downloaded from the admin’s Security page.',
      'Open Security in the admin and use Download CSV there.',
    ]);
  }

  const parsed = parseExportQuery(new URL(request.url).searchParams, now);
  if (!parsed.ok) {
    return refuse(400, [
      'No file was made:',
      ...parsed.problems.map((p) => `- ${p.field}: ${p.message}`),
      'Go back to the Security page and change the range.',
    ]);
  }
  const req = parsed.value;
  const range = rangeOf(req);

  // Record it first: no record, no file.
  const ip = request.headers.get('cf-connecting-ip') ?? '';
  const cf = (request as { cf?: Record<string, unknown> }).cf ?? {};
  const dedupeKey = ulid(now.getTime());
  const detail =
    `${KIND_WORDS[req.kind]} from ${req.from} to ${req.to} (UTC)` +
    (req.visitor ? ', one visitor only' : '') +
    ' downloaded as CSV, with IP addresses';
  try {
    await addFinding(
      seclog,
      {
        kind: 'log_exported',
        dedupeKey,
        visitor: ip ? visitorOf(ip) : '',
        ip,
        country: typeof cf['country'] === 'string' ? cf['country'].slice(0, 8) : '',
        asn: typeof cf['asn'] === 'number' ? cf['asn'] : null,
        since: range.since,
        until: range.until,
        count: 0,
        detail,
      },
      now,
    );
  } catch (err) {
    logEvent('error', 'security_export_not_recorded', {
      error: err instanceof Error ? err.name : 'error',
    });
    return refuse(503, [
      'The download couldn’t be recorded in the security log, so no file was made.',
      'Try again in a few minutes.',
    ]);
  }

  const encoder = new TextEncoder();
  const header = req.kind === 'requests' ? [...REQUEST_COLUMNS] : [...FINDING_COLUMNS];
  let cursor: Cursor | null = null;
  let sent = 0;
  let started = false;
  let done = false;

  /** Writes the row count into the finding; best effort. */
  const recordCount = async (ending: string): Promise<void> => {
    try {
      await seclog
        .prepare(
          `UPDATE log_findings SET count = ?, detail = detail || ?
           WHERE kind = 'log_exported' AND dedupe_key = ?`,
        )
        .bind(sent, ` (${ending})`, dedupeKey)
        .run();
    } catch {
      // The download itself is already recorded; the count is a nicety.
    }
  };

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (done) return;
      if (!started) {
        started = true;
        controller.enqueue(encoder.encode(`\uFEFF${csvLines([[exportTitle(req, now)], header])}`));
        return;
      }
      try {
        const room = maxRows - sent;
        // Near the ceiling, one row more than fits: it tells "exactly at the
        // ceiling, complete" from "more left" (and is never written).
        const want = Math.min(pageRows, room + 1);
        const page = await readPage(seclog, req, range, cursor, want);
        const more = page.length > room;
        const rows = more ? page.slice(0, room) : page;
        if (rows.length > 0) {
          sent += rows.length;
          // `slice` drops `last`: the cursor only matters while more pages follow.
          cursor = more ? cursor : (page.last ?? cursor);
          controller.enqueue(encoder.encode(csvLines(rows)));
        }
        let ending: string | null = null;
        if (more) {
          const lastAt = rows.at(-1)?.[0] ?? '';
          ending =
            `Stopped at the limit of ${maxRows.toLocaleString('en')} rows per download; ` +
            `the last row is from ${lastAt}. Download again starting that day for the rest.`;
        } else if (page.length < want) {
          ending = `End of file: ${rowsWord(sent)}, complete.`;
        }
        if (ending) {
          controller.enqueue(encoder.encode(csvLines([[ending]])));
          done = true;
          await recordCount(`${rowsWord(sent)}${more ? ', stopped at the limit' : ''}`);
          controller.close();
        }
      } catch (err) {
        logEvent('error', 'security_export_failed', {
          error: err instanceof Error ? err.name : 'error',
        });
        controller.enqueue(
          encoder.encode(
            csvLines([
              [
                `INCOMPLETE: the database stopped answering after ${sent.toLocaleString('en')} rows. Download again.`,
              ],
            ]),
          ),
        );
        done = true;
        await recordCount(`${rowsWord(sent)}, stopped by an error`);
        controller.close();
      }
    },
  });

  return new Response(body, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="${exportFileName(req)}"`,
    },
  });
}
