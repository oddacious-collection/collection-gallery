/**
 * The security log's every-request tier, admin side (D-98, D-106 (2), M7
 * step 2): the first detections, the owner's alerts, the 90-day purge and
 * what the Security page reads. Detections only alert; nothing is blocked
 * automatically.
 *
 *   (a) the admin used from a country or network not seen in the last 90
 *       days, or any admin request reaching the Worker without a valid
 *       Access token (should be impossible: a misconfiguration). Emailed at
 *       once.
 *   (b) attack path answered: a path only attack tools ask for (/.env,
 *       /.git, /wp-admin, ...) got a real answer (2xx or 304), which means
 *       something is reachable that shouldn't be. Rows are marked when
 *       written (seclog.ts); emailed within the hour.
 *   (c) (none since D-135: "scanning" and "trying hidden or missing items"
 *       were dropped as noise; findings already stored still display.)
 *   (d) bulk downloading: one visitor fetching many different media files
 *       in an hour; very heavy use: past the logging allowance at all, or
 *       thousands of requests in an hour.
 *       Since Train 8 photos arrive as minute summaries (seclog.ts), whose
 *       `files` (different photo files that minute) are added up: a file
 *       fetched again in a later minute counts again, which only errs
 *       towards a finding (browsers keep photos for a day).
 *   (e) limits: a visitor reaching any escalating limit's third tier; the
 *       contact form nearing its daily ceiling.
 *   (f) traffic spike (Train 8, rec. 7; D-207): in the hour before the run,
 *       the public site answered with an error (500 and over, the "busy"
 *       page included) at least SPIKE threshold times. Emailed at once.
 *   (g) page-limit refusals (D-207): in the hour before the run, at least
 *       REFUSED_VISITORS different visitors were refused at the per-visitor
 *       page limit (`limit:render`), or a verified search engine crawler
 *       was. One visitor refused is the limit stopping a bot, not a
 *       problem; many, or a search engine, may mean real visitors or
 *       search ranking are paying for it. Emailed at once.
 *
 * (b)–(g) run hourly, (b)–(e) over the last few complete hours (a finding is
 * made once: rerunning a window adds nothing), and go out in one daily
 * digest, except (b), (f) and (g), emailed at once. The digest also counts
 * (f)'s errors and (g)'s refusals over 24 hours, and goes out for that count
 * alone when it isn't zero. A verified crawler (Cloudflare's verified-bot
 * category) makes no (b)–(d) finding except (b).
 *
 * Holds IP addresses: only the admin Worker imports this module.
 */
import { visitorOf } from '../contact-backoff.ts';
import { logEvent } from '../errors.ts';
import { ulid } from '../ids.ts';
import { DAILY_STORE, defang } from '../public/contact.ts';
import {
  FINDINGS_DAYS,
  MINUTE_SUMMARY_RULE,
  NOT_FOUND_SUMMARY_RULE,
  OVERFLOW_RULE,
  PROBE_ANSWERED_RULE,
  PROBE_SUMMARY_RULE,
  REQUEST_LOG_DAYS,
  type RequestRow,
} from '../seclog.ts';

export { FINDINGS_DAYS, REQUEST_LOG_DAYS };

// ------------------------------------------------------------------ thresholds

/**
 * Per visitor, per clock hour. First guesses for a site with little traffic;
 * to be tuned with real traffic after launch (owner).
 */
export const DETECTION_LIMITS = {
  /** (d) Different media files fetched in an hour. */
  mediaFiles: 500,
  /**
   * (d) Requests in an hour (about 50 a minute, all hour): someone staying
   * just under the logging allowance for a long time, which would otherwise
   * only cost database writes quietly.
   */
  requests: 3000,
  /** (e) Contact messages stored today, as a share of the daily ceiling. */
  contactShare: 0.8,
  /**
   * (f) Public answers in an hour that were errors (500 and over, the busy
   * page included). A quiet day has none; 50 is about one a minute, too many
   * to be a one-off. Page-limit refusals don't count (D-207): see (g).
   */
  spike: 50,
  /**
   * (g) Different visitors refused at the per-visitor page limit in an hour
   * (D-207). One or two are a scanner or scraper being stopped (the two
   * spike emails before D-207 were one secret-file scanner); five or more
   * may be real people on a busy day, or a shared network.
   */
  refusedVisitors: 5,
} as const;

/** The rule the public pipeline sets on a visitor turned away by the per-visitor page limit (Train 8, rec. 5). */
export const RENDER_LIMIT_RULE = 'limit:render';

/** Cloudflare's verified-bot category for search engines (Googlebot, Bingbot, ...). */
export const SEARCH_CRAWLER_BOT = 'Search Engine Crawler';

/** Each kind of finding, in plain words for the owner. */
export const FINDING_WORDS = {
  admin_new_place: 'Admin used from somewhere new',
  admin_no_access: 'Admin reached without a valid sign-in',
  probe_answered: 'Attack path answered',
  // No longer made (D-135); kept so findings already stored still display
  // until they age out (12 months).
  scanning: 'Scanning',
  enumeration: 'Trying hidden or missing items',
  bulk_media: 'Bulk downloading',
  flood: 'Very heavy use',
  limit_tier3: 'Blocked for a day',
  contact_ceiling: 'Contact form near its daily ceiling',
  traffic_spike: 'Site struggling (errors or busy pages)',
  render_refusals: 'Many visitors refused at the page limit',
  // Not a detection: each CSV download of the log, recorded before the file
  // is made (owner, 2026-12-09; security-export.ts).
  log_exported: 'Security log downloaded',
} as const;
export type FindingKind = keyof typeof FINDING_WORDS;

/** The kinds emailed at once; the rest wait for the daily digest. */
export const IMMEDIATE_KINDS: readonly FindingKind[] = [
  'admin_new_place',
  'admin_no_access',
  'probe_answered',
  'traffic_spike',
  'render_refusals',
];

/**
 * A request row's rule in plain words for the Security page ('' for none).
 * `summary` is a minute summary's `files` and `detail` (seclog.ts).
 */
export function requestRuleWords(
  rule: string,
  count: number,
  summary: { files?: number; detail?: string } = {},
): string {
  switch (rule) {
    case '':
      return '';
    case MINUTE_SUMMARY_RULE: {
      const files = summary.files ?? 0;
      return (
        `summary of ${count} request${count === 1 ? '' : 's'} in about a minute` +
        (summary.detail ? ` (${summary.detail})` : '') +
        (files > 0 ? `, ${files} different photo file${files === 1 ? '' : 's'}` : '') +
        '; the answer shown is the worst of them'
      );
    }
    case OVERFLOW_RULE:
      return `summary of ${count} past the logging allowance`;
    case PROBE_SUMMARY_RULE:
      return `summary of ${count} attack-path request${count === 1 ? '' : 's'}, e.g. this one`;
    case NOT_FOUND_SUMMARY_RULE:
      return `summary of ${count} more not-found, e.g. this one`;
    case PROBE_ANSWERED_RULE:
      return 'attack path answered';
    default:
      return rule;
  }
}

// ---------------------------------------------------------------------- alerts

/** Sends the owner one plain-text email; true if it went. */
export type AlertSender = (subject: string, text: string) => Promise<boolean>;

/**
 * The alert path (as the backup Worker's, BAK-06): from the site's own
 * address to the owner's mailbox (`ALERT_TO`, a secret, or else the admin
 * sign-in address). Without a sender address or the send binding there is
 * no alert, only a log line.
 */
export function alertSender(
  email: { send(message: unknown): Promise<unknown> } | undefined,
  config: {
    ENVIRONMENT: string;
    ALERT_FROM?: string | undefined;
    ALERT_TO?: string | undefined;
    ADMIN_EMAIL: string;
  },
): AlertSender {
  return async (subject, text) => {
    const to = config.ALERT_TO ?? config.ADMIN_EMAIL;
    if (!email || !config.ALERT_FROM || config.ENVIRONMENT === 'local') {
      logEvent('warn', 'security_alert_skipped', { reason: 'not_configured' });
      return false;
    }
    try {
      await email.send({
        from: { email: config.ALERT_FROM, name: 'Security log' },
        to,
        subject: oneLine(`[${config.ENVIRONMENT}] ${subject}`, 200),
        text,
      });
      return true;
    } catch (err) {
      logEvent('error', 'security_alert_failed', {
        reason: err instanceof Error ? err.name : 'unknown',
      });
      return false;
    }
  };
}

// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;
function oneLine(text: string, max: number): string {
  return text.replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Text a visitor chose (a path), safe for an email: one line, links defanged. */
function quoted(text: string, max = 120): string {
  return defang(oneLine(text, max));
}

// -------------------------------------------------------------------- findings

export interface Finding {
  id: string;
  at: string;
  kind: string;
  dedupeKey: string;
  visitor: string;
  ip: string;
  country: string;
  asn: number | null;
  since: string;
  until: string;
  count: number;
  detail: string;
  notifiedAt: string | null;
}

export type NewFinding = Omit<Finding, 'id' | 'at' | 'notifiedAt'>;

/** Records a finding once (its kind and key); true if it is new. */
export async function addFinding(db: D1Database, f: NewFinding, now: Date): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO log_findings
         (id, at, kind, dedupe_key, visitor, ip, country, asn, since, until, count, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (kind, dedupe_key) DO NOTHING`,
    )
    .bind(
      ulid(now.getTime()),
      now.toISOString(),
      f.kind,
      f.dedupeKey,
      f.visitor,
      f.ip,
      f.country,
      f.asn,
      f.since,
      f.until,
      f.count,
      f.detail.slice(0, 1000),
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

async function markNotified(db: D1Database, kind: string, key: string, now: Date): Promise<void> {
  await db
    .prepare('UPDATE log_findings SET notified_at = ? WHERE kind = ? AND dedupe_key = ?')
    .bind(now.toISOString(), kind, key)
    .run();
}

function placeWords(country: string, asn: number | null, org: string): string {
  const net = asn === null ? 'an unknown network' : `network AS${asn}${org ? ` (${org})` : ''}`;
  return `${country || 'an unknown country'}, ${net}`;
}

// --------------------------------------------------- (a) the admin, at once

/**
 * Places (country and network) the admin has been used from, as known to
 * this Worker instance: once seen, not looked up again until it restarts.
 */
const seenPlaces = new Set<string>();

/** For tests. */
export function forgetSeenPlaces(): void {
  seenPlaces.clear();
}

/**
 * Detection (a), on each signed-in admin request, before the request itself
 * is logged: has the admin been used from this country and this network in
 * the last 90 days (the log keeps no more)? If either is new, a finding and
 * an immediate email. The first admin use on a fresh log alerts too, which
 * is what a new place looks like.
 */
export async function checkAdminPlace(
  db: D1Database,
  row: Pick<RequestRow, 'at' | 'ip' | 'visitor' | 'country' | 'asn' | 'asOrg' | 'identity'>,
  alert: AlertSender,
  now: Date = new Date(),
): Promise<boolean> {
  const place = `${row.country}|${row.asn ?? ''}`;
  if (seenPlaces.has(place)) return false;
  const since = new Date(now.getTime() - REQUEST_LOG_DAYS * 86_400_000).toISOString();
  const known = await db
    .prepare(
      `SELECT
         EXISTS (SELECT 1 FROM log_requests WHERE worker = 'admin' AND identity != ''
                 AND country = ? AND at >= ?) AS country_seen,
         EXISTS (SELECT 1 FROM log_requests WHERE worker = 'admin' AND identity != ''
                 AND asn IS ? AND at >= ?) AS asn_seen`,
    )
    .bind(row.country, since, row.asn, since)
    .first<{ country_seen: number; asn_seen: number }>();
  const countryNew = !known?.country_seen;
  const asnNew = !known?.asn_seen;
  if (!countryNew && !asnNew) {
    seenPlaces.add(place);
    return false;
  }
  const what = [countryNew ? 'country' : '', asnNew ? 'network' : ''].filter(Boolean).join(' and ');
  const where = placeWords(row.country, row.asn, row.asOrg);
  const day = now.toISOString().slice(0, 10);
  const key = `${place}|${day}`;
  // The email must not depend on the log accepting the finding: a log that
  // can't be written (full, or failing) would otherwise silence this alert
  // (M7 review). This instance then remembers the place instead.
  let recorded = true;
  const isNew = await addFinding(
    db,
    {
      kind: 'admin_new_place',
      dedupeKey: key,
      visitor: row.visitor,
      ip: row.ip,
      country: row.country,
      asn: row.asn,
      since: row.at,
      until: row.at,
      count: 1,
      detail: `New ${what} for the admin: ${where}. Signed in as ${row.identity}.`,
    },
    now,
  ).catch((err: unknown) => {
    logEvent('error', 'finding_not_recorded', {
      kind: 'admin_new_place',
      err: err instanceof Error ? err.name : 'error',
    });
    recorded = false;
    seenPlaces.add(place);
    return true;
  });
  if (!isNew) return true;
  const sent = await alert(
    `Admin used from a new ${what}`,
    [
      `The admin was used from a ${what} not seen in the last ${REQUEST_LOG_DAYS} days.`,
      '',
      `Where: ${quoted(where)}`,
      `Signed in as: ${row.identity}`,
      `When: ${row.at}`,
      ...(recorded
        ? []
        : ['', 'This finding could not be saved in the security log (is it full?).']),
      '',
      'If this was you (travelling, a new network, your phone), there is nothing to do.',
      'If not: sign out of Cloudflare Access everywhere, check your sign-in accounts,',
      // No IP address in emails: raw IPs stay in the security log (INV-3).
      "and look at that time's requests (with the address) on the admin's Security page.",
    ].join('\n'),
  );
  if (sent && recorded) await markNotified(db, 'admin_new_place', key, now);
  return true;
}

/** When this Worker instance last recorded an admin request without a valid sign-in. */
let lastNoAccessAt = 0;
/** The hour this instance emailed about one without being able to record it. */
let unrecordedNoAccessHour = '';

/** For tests. */
export function forgetNoAccess(): void {
  lastNoAccessAt = 0;
  unrecordedNoAccessHour = '';
}

/**
 * Detection (a), second half: an admin request reached the Worker without a
 * valid Access token. Cloudflare Access sits in front of the admin, so this
 * should never happen; if it does, something is misconfigured (a hostname
 * without its Access application, D-22) or someone found a way around it.
 * One finding and one email an hour at most; noted at most once a minute
 * per Worker instance, so a flood can't turn into a flood of writes.
 */
export async function noteAdminWithoutAccess(
  db: D1Database,
  row: Pick<RequestRow, 'at' | 'ip' | 'visitor' | 'country' | 'asn' | 'host' | 'path' | 'rule'>,
  alert: AlertSender,
  now: Date = new Date(),
): Promise<boolean> {
  if (now.getTime() - lastNoAccessAt < 60_000) return false;
  lastNoAccessAt = now.getTime();
  const hour = now.toISOString().slice(0, 13);
  const key = hour;
  const isNew = await addFinding(
    db,
    {
      kind: 'admin_no_access',
      dedupeKey: key,
      visitor: row.visitor,
      ip: row.ip,
      country: row.country,
      asn: row.asn,
      since: `${hour}:00:00.000Z`,
      until: `${hour}:59:59.999Z`,
      count: 1,
      detail: `${row.rule || 'access'}: ${oneLine(row.host, 120)}${oneLine(row.path, 200)}`,
    },
    now,
  ).catch((err: unknown) => {
    // As for a new place: the email doesn't wait on the log (M7 review);
    // without the log's record, at most one email an hour per instance.
    logEvent('error', 'finding_not_recorded', {
      kind: 'admin_no_access',
      err: err instanceof Error ? err.name : 'error',
    });
    const first = unrecordedNoAccessHour !== hour;
    unrecordedNoAccessHour = hour;
    return first ? ('unrecorded' as const) : ('skip' as const);
  });
  if (isNew === 'skip') return false;
  const recorded = isNew !== 'unrecorded';
  if (!isNew) {
    await db
      .prepare(
        "UPDATE log_findings SET count = count + 1 WHERE kind = 'admin_no_access' AND dedupe_key = ?",
      )
      .bind(key)
      .run();
    return false;
  }
  const sent = await alert(
    'Admin reached without a valid sign-in',
    [
      'A request reached the admin Worker without a valid Cloudflare Access sign-in.',
      'It was refused, but Access should have stopped it before the Worker saw it:',
      'check that every admin hostname has its Access application (D-22).',
      '',
      `Reason: ${quoted(row.rule || 'access')}`,
      `Host and path: ${quoted(row.host + row.path, 300)}`,
      // No IP address in emails: raw IPs stay in the security log (INV-3).
      `From: ${row.country || '??'}, AS${row.asn ?? '?'} (the address is on the Security page)`,
      `When: ${row.at}`,
      '',
      'Further ones this hour are counted on the Security page, not emailed.',
    ].join('\n'),
  );
  if (sent && recorded) await markNotified(db, 'admin_no_access', key, now);
  return true;
}

// ------------------------------------------------------ (b)–(e), every hour

const HOUR = 3_600_000;

/** The complete clock hours to look at: the last `hours` before `now`. */
export function recentHours(now: Date, hours = 3): Array<{ since: string; until: string }> {
  const top = Math.floor(now.getTime() / HOUR) * HOUR;
  const out: Array<{ since: string; until: string }> = [];
  for (let h = hours; h >= 1; h--) {
    out.push({
      since: new Date(top - h * HOUR).toISOString(),
      until: new Date(top - (h - 1) * HOUR).toISOString(),
    });
  }
  return out;
}

interface VisitorCounts {
  visitor: string;
  ip: string;
  country: string;
  asn: number | null;
  answered: number;
  answered_paths: number;
  sample_answered: string | null;
  media_files: number;
  requests: number;
  overflow: number;
}

/**
 * The hourly query: per public visitor, only those worth a look. Attack
 * paths were marked when written, so it binds no patterns (R-11: it used to
 * bind 69 of D1's 100 parameters). Rows from a verified crawler count toward
 * an answered attack path only. Exported for the parameter-count test.
 */
export function hourCountsQuery(since: string, until: string): { sql: string; binds: unknown[] } {
  const human = "bot = ''";
  const media = `status IN (200, 206, 304) AND path LIKE '/media/%' AND rule != '${MINUTE_SUMMARY_RULE}'`;
  const isAnswered = `rule = '${PROBE_ANSWERED_RULE}'`;
  return {
    sql: `SELECT visitor, max(ip) AS ip, max(country) AS country, max(asn) AS asn,
         sum(CASE WHEN ${isAnswered} THEN count ELSE 0 END) AS answered,
         count(DISTINCT CASE WHEN ${isAnswered} THEN path END) AS answered_paths,
         max(CASE WHEN ${isAnswered} THEN status || ' ' || path END) AS sample_answered,
         count(DISTINCT CASE WHEN ${human} AND ${media} THEN path END)
           + sum(CASE WHEN ${human} AND rule = '${MINUTE_SUMMARY_RULE}' THEN files ELSE 0 END)
           AS media_files,
         sum(CASE WHEN ${human} THEN count ELSE 0 END) AS requests,
         sum(CASE WHEN ${human} AND rule = '${OVERFLOW_RULE}' THEN count ELSE 0 END) AS overflow
       FROM log_requests
       WHERE at >= ? AND at < ? AND worker = 'public'
       GROUP BY visitor
       HAVING answered > 0 OR media_files >= ? OR requests >= ? OR overflow > 0`,
    binds: [since, until, DETECTION_LIMITS.mediaFiles, DETECTION_LIMITS.requests],
  };
}

async function hourCounts(db: D1Database, since: string, until: string): Promise<VisitorCounts[]> {
  const q = hourCountsQuery(since, until);
  const { results } = await db
    .prepare(q.sql)
    .bind(...q.binds)
    .all<VisitorCounts>();
  return results;
}

/**
 * Emails the owner at once about attack paths answered and not yet emailed
 * (one email a run, whatever the number); marks them emailed only if it
 * went, so a failed email is tried again the next hour (and the daily digest
 * carries it too).
 */
async function alertAnswered(db: D1Database, alert: AlertSender, now: Date): Promise<void> {
  const { results: found } = await db
    .prepare(
      `SELECT kind, dedupe_key AS dedupeKey, country, asn, since, detail
       FROM log_findings WHERE kind = 'probe_answered' AND notified_at IS NULL
       ORDER BY at LIMIT 100`,
    )
    .all<Pick<Finding, 'kind' | 'dedupeKey' | 'country' | 'asn' | 'since' | 'detail'>>();
  if (found.length === 0) return;
  const lines = [
    found.length === 1
      ? 'An address only attack tools ask for got a real answer from the site:'
      : `${found.length} addresses only attack tools ask for got a real answer from the site:`,
    '',
  ];
  for (const f of found.slice(0, 10)) {
    // No IP address in emails (INV-3): country and network only.
    lines.push(
      `  - ${f.since.slice(0, 16).replace('T', ' ')} UTC, a visitor in ${f.country || '??'}, AS${f.asn ?? '?'}: ${quoted(f.detail, 300)}`,
    );
  }
  if (found.length > 10) lines.push(`  ... and ${found.length - 10} more`);
  lines.push(
    '',
    'Paths like /.env or /.git should never exist on this site; an answer other than',
    '"not found" usually means a file or page is reachable that should not be.',
    'Open the path in a private browser window: if it shows anything, tell Claude.',
    "Each visitor's requests are on the admin's Security page.",
  );
  const sent = await alert(
    found.length === 1 ? 'Attack path answered' : `Attack paths answered (${found.length})`,
    lines.join('\n'),
  );
  if (!sent) return;
  for (const f of found) await markNotified(db, f.kind, f.dedupeKey, now);
}

/**
 * The query behind (f) and (g): the public site's errors and per-visitor
 * page-limit refusals between `since` and `until`, how many different
 * visitors were refused, and whether a verified search engine crawler was.
 * Its WHERE clause repeats the partial index's (seclog migration 0002) so
 * only those rows are read. Each row counts once (a summary row past the
 * logging allowance stands for requests of every kind, so its count would
 * mislead). Exported for tests.
 */
export function spikeQuery(since: string, until: string): { sql: string; binds: unknown[] } {
  return {
    sql: `SELECT coalesce(sum(CASE WHEN status >= 500 THEN 1 ELSE 0 END), 0) AS errors,
         coalesce(sum(CASE WHEN rule = '${RENDER_LIMIT_RULE}' THEN 1 ELSE 0 END), 0) AS refused,
         count(DISTINCT CASE WHEN rule = '${RENDER_LIMIT_RULE}' THEN visitor END) AS refusedVisitors,
         coalesce(max(CASE WHEN rule = '${RENDER_LIMIT_RULE}' AND bot = '${SEARCH_CRAWLER_BOT}'
           THEN 1 ELSE 0 END), 0) AS searchCrawlerRefused
       FROM log_requests
       WHERE worker = 'public' AND (status >= 500 OR rule = '${RENDER_LIMIT_RULE}')
         AND at >= ? AND at < ?`,
    binds: [since, until],
  };
}

/** What {@link siteTrouble} counts. */
export interface SiteTrouble {
  /** Answers 500 and over, the busy page included. */
  errors: number;
  /** Pages refused at the per-visitor page limit. */
  refused: number;
  /** How many different visitors those refusals went to. */
  refusedVisitors: number;
  /** Whether a verified search engine crawler was among them. */
  searchCrawlerRefused: boolean;
}

/**
 * The public site's errors and per-visitor page-limit refusals between
 * `since` and `until`, by {@link spikeQuery}: for the hourly alerts and the
 * daily email's count.
 */
export async function siteTrouble(
  db: D1Database,
  since: string,
  until: string,
): Promise<SiteTrouble> {
  const q = spikeQuery(since, until);
  const row = await db
    .prepare(q.sql)
    .bind(...q.binds)
    .first<{
      errors: number;
      refused: number;
      refusedVisitors: number;
      searchCrawlerRefused: number;
    }>();
  return {
    errors: row?.errors ?? 0,
    refused: row?.refused ?? 0,
    refusedVisitors: row?.refusedVisitors ?? 0,
    searchCrawlerRefused: (row?.searchCrawlerRefused ?? 0) > 0,
  };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "R pages refused for V visitors" in plain words. */
function refusedWords(refused: number, visitors: number): string {
  return `${plural(refused, 'page')} refused for ${plural(visitors, 'visitor')}`;
}

/**
 * Detections (f) and (g) for the last hour: a finding per run each (keyed
 * by the hour the run is in), so trouble that goes on makes one finding,
 * and one email, an hour. (f) counts errors only (D-207); (g) counts
 * different visitors refused, not refusals, so one scanner or scraper
 * stopped by the limit makes nothing.
 */
async function checkSpike(db: D1Database, now: Date): Promise<NewFinding[]> {
  const since = new Date(now.getTime() - HOUR).toISOString();
  const until = now.toISOString();
  const t = await siteTrouble(db, since, until);
  const site = { visitor: '', ip: '', country: '', asn: null, since, until };
  const hour = `In the hour to ${until.slice(11, 16)} UTC`;
  const out: NewFinding[] = [];
  if (t.errors >= DETECTION_LIMITS.spike) {
    out.push({
      ...site,
      kind: 'traffic_spike',
      dedupeKey: until.slice(0, 13),
      count: t.errors,
      detail:
        `${hour} the public site answered ${plural(t.errors, 'request')} with a server error or its "busy" page` +
        (t.refused > 0
          ? `; separately, ${refusedWords(t.refused, t.refusedVisitors)} at the per-visitor page limit`
          : ''),
    });
  }
  if (t.refusedVisitors >= DETECTION_LIMITS.refusedVisitors || t.searchCrawlerRefused) {
    out.push({
      ...site,
      kind: 'render_refusals',
      dedupeKey: until.slice(0, 13),
      count: t.refusedVisitors,
      detail:
        `${hour} ${plural(t.refusedVisitors, 'different visitor')} ${t.refusedVisitors === 1 ? 'was' : 'were'} ` +
        `refused at the per-visitor page limit (${plural(t.refused, 'page')} in all)` +
        (t.searchCrawlerRefused ? ', a verified search engine crawler among them' : ''),
    });
  }
  return out;
}

/** Findings of `kind` not yet emailed, oldest first (at most a day's). */
async function unnotified(
  db: D1Database,
  kind: FindingKind,
): Promise<Pick<Finding, 'kind' | 'dedupeKey' | 'count' | 'detail'>[]> {
  const { results } = await db
    .prepare(
      `SELECT kind, dedupe_key AS dedupeKey, count, detail
       FROM log_findings WHERE kind = ? AND notified_at IS NULL
       ORDER BY at LIMIT 24`,
    )
    .bind(kind)
    .all<Pick<Finding, 'kind' | 'dedupeKey' | 'count' | 'detail'>>();
  return results;
}

/**
 * Emails the owner at once about traffic spikes (f) not yet emailed (one
 * email a run); marked emailed only if it went, so a failed email is tried
 * again the next hour (and the daily digest carries it meanwhile).
 */
async function alertSpike(db: D1Database, alert: AlertSender, now: Date): Promise<void> {
  const found = await unnotified(db, 'traffic_spike');
  const latest = found.at(-1);
  if (!latest) return;
  const lines = [
    'The public site looks overwhelmed: it answered many requests with a server error',
    'or the "busy, please try again later" page.',
    '',
    `${oneLine(latest.detail, 300)}.`,
  ];
  if (found.length > 1) lines.push(`(Also ${found.length - 1} earlier hour(s) not yet emailed.)`);
  lines.push(
    '',
    'Usually this is a burst of visitors (a popular post somewhere) and passes by itself;',
    'cached pages and photos keep being served. What to look at and what you can switch,',
    'step by step: docs/runbooks/traffic-spike.md in the project (Workers and D1 metrics in',
    'the Cloudflare dashboard, the rate-limiting rule, and the emergency switches).',
    "Who is asking is on the admin's Security page. Another email follows each hour this goes on.",
  );
  const sent = await alert(
    `Site struggling: ${plural(latest.count, 'error or busy page', 'errors or busy pages')} in an hour`,
    lines.join('\n'),
  );
  if (!sent) return;
  for (const f of found) await markNotified(db, f.kind, f.dedupeKey, now);
}

/**
 * Emails the owner at once about page-limit refusals (g) not yet emailed,
 * as {@link alertSpike} does. Nothing a refused visitor sees changes: they
 * get only the generic busy page (D-103).
 */
async function alertRefusals(db: D1Database, alert: AlertSender, now: Date): Promise<void> {
  const found = await unnotified(db, 'render_refusals');
  const latest = found.at(-1);
  if (!latest) return;
  const crawler = latest.detail.includes('search engine crawler');
  const lines = [
    'Many different visitors were refused at the per-visitor page limit, which stops one',
    'visitor asking for very many uncached pages fast. The site itself is not struggling.',
    '',
    `${oneLine(latest.detail, 300)}.`,
  ];
  if (found.length > 1) lines.push(`(Also ${found.length - 1} earlier hour(s) not yet emailed.)`);
  lines.push(
    '',
    "Look at who they are on the admin's Security page (rule: page limit):",
    '  - many addresses of one network with the same browser: one bot spread out; nothing to do.',
    '  - many unrelated addresses during a busy spell: real visitors may be getting the busy',
    '    page; tell Claude, the limit may need raising (docs/runbooks/traffic-spike.md, step 3).',
  );
  if (crawler) {
    lines.push(
      '  - a verified search engine crawler was refused: that can hurt search ranking; tell',
      '    Claude (a Cloudflare rule or the site can let verified search engines through).',
    );
  }
  const sent = await alert(
    `Page limit refused ${plural(latest.count, 'visitor')} in an hour`,
    lines.join('\n'),
  );
  if (!sent) return;
  for (const f of found) await markNotified(db, f.kind, f.dedupeKey, now);
}

/**
 * Detections (b)–(e) for the last few complete hours, and (f) and (g) for the last hour. Returns how many new
 * findings were made. `content` is the content database (security events and
 * contact messages, for (e)). With `alert`, an attack path answered and a
 * traffic spike and many page-limit refusals are emailed at once (or
 * retried, if an earlier email failed); without, they wait for the digest.
 */
export async function runDetections(
  seclog: D1Database,
  content: D1Database,
  now: Date = new Date(),
  alert?: AlertSender,
): Promise<number> {
  let made = 0;
  const add = async (f: NewFinding): Promise<void> => {
    if (await addFinding(seclog, f, now)) made++;
  };
  for (const { since, until } of recentHours(now)) {
    for (const v of await hourCounts(seclog, since, until)) {
      const who = {
        visitor: v.visitor,
        ip: v.ip,
        country: v.country,
        asn: v.asn,
        since,
        until,
      };
      const key = `${v.visitor}|${since}`;
      if (v.answered > 0) {
        const others = v.answered_paths - 1;
        await add({
          ...who,
          kind: 'probe_answered',
          dedupeKey: key,
          count: v.answered,
          detail:
            `${oneLine(v.sample_answered ?? '', 160)}` +
            (others > 0 ? ` and ${others} other attack path${others === 1 ? '' : 's'}` : '') +
            ` answered (${v.answered} request${v.answered === 1 ? '' : 's'} in an hour)`,
        });
      }
      if (v.media_files >= DETECTION_LIMITS.mediaFiles) {
        await add({
          ...who,
          kind: 'bulk_media',
          dedupeKey: key,
          count: v.media_files,
          detail: `${v.media_files} different media files in an hour`,
        });
      }
      if (v.overflow > 0 || v.requests >= DETECTION_LIMITS.requests) {
        await add({
          ...who,
          kind: 'flood',
          dedupeKey: key,
          count: v.requests,
          detail:
            `At least ${v.requests} requests in an hour` +
            (v.overflow > 0
              ? `, ${v.overflow} of them beyond the logging allowance (summarised, not logged one by one)`
              : ''),
        });
      }
    }
    // (e) Blocks at an escalating limit's third tier (D-105), from the content database.
    const { results: blocks } = await content
      .prepare(
        `SELECT visitor, max(ip) AS ip, max(country) AS country, max(asn) AS asn,
           group_concat(DISTINCT kind) AS kinds, count(*) AS n
         FROM security_events
         WHERE at >= ? AND at < ? AND result = 'refused' AND reason = 'tier3'
         GROUP BY visitor`,
      )
      .bind(since, until)
      .all<{
        visitor: string;
        ip: string;
        country: string;
        asn: number | null;
        kinds: string;
        n: number;
      }>();
    for (const b of blocks) {
      await add({
        visitor: b.visitor,
        ip: b.ip,
        country: b.country,
        asn: b.asn,
        since,
        until,
        kind: 'limit_tier3',
        dedupeKey: `${b.visitor}|${since}`,
        count: b.n,
        detail: `Blocked for a day (heavy use for an hour) on: ${b.kinds.split(',').join(', ')}`,
      });
    }
  }

  // (e) The contact form near its daily ceiling (D-103: 1,000 stored a day).
  const day = now.toISOString().slice(0, 10);
  const row = await content
    .prepare('SELECT count(*) AS n FROM permission_requests WHERE received_at >= ?')
    .bind(`${day}T00:00:00.000Z`)
    .first<{ n: number }>();
  const stored = row?.n ?? 0;
  if (stored >= Math.ceil(DAILY_STORE * DETECTION_LIMITS.contactShare)) {
    await add({
      visitor: '',
      ip: '',
      country: '',
      asn: null,
      since: `${day}T00:00:00.000Z`,
      until: now.toISOString(),
      kind: 'contact_ceiling',
      dedupeKey: day,
      count: stored,
      detail: `${stored} contact messages stored today; at ${DAILY_STORE} the form takes no more until tomorrow`,
    });
  }
  // (f) and (g): errors, and page-limit refusals, in the hour before this run.
  for (const f of await checkSpike(seclog, now)) await add(f);
  if (alert) {
    await alertAnswered(seclog, alert, now);
    await alertSpike(seclog, alert, now);
    await alertRefusals(seclog, alert, now);
  }
  return made;
}

// ------------------------------------------------------------------ the digest

/**
 * The daily email's lines about the public site's last 24 hours (owner,
 * 2026-12-13; D-207): server errors and busy pages, then, apart, pages
 * refused at the per-visitor limit and how many visitors they went to; "0"
 * on a good day, so the owner sees it's working. Counts only, never an
 * address. Exported for tests.
 */
export function siteTroubleLines(t: SiteTrouble): string[] {
  const lines = [
    `Public site, last 24 hours: ${plural(t.errors, 'server error or busy page', 'server errors or busy pages')}.`,
    `Per-visitor page limit, last 24 hours: ${refusedWords(t.refused, t.refusedVisitors)}` +
      (t.refused > 0 ? ' (the limit stopping bots; not errors).' : '.'),
  ];
  if (t.errors > 0) {
    lines.push(
      'A few errors now and then are normal. If there are many, what to look at is in',
      'docs/runbooks/traffic-spike.md in the project.',
    );
  }
  return lines;
}

/**
 * The daily digest: every finding not yet emailed, grouped by kind, in one
 * email, with lines counting the public site's errors and, apart, its
 * page-limit refusals in the last 24 hours. Sent when there are new findings or that
 * count isn't zero; nothing on a fully quiet day. Findings are marked as
 * emailed only if the email went, so a failed send is retried the next day.
 * Returns how many findings were emailed.
 */
export async function sendDigest(
  db: D1Database,
  alert: AlertSender,
  now: Date = new Date(),
): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT id, kind, visitor, ip, country, asn, since, count, detail
       FROM log_findings WHERE notified_at IS NULL ORDER BY at LIMIT 1000`,
    )
    .all<{
      id: string;
      kind: string;
      visitor: string;
      ip: string;
      country: string;
      asn: number | null;
      since: string;
      count: number;
      detail: string;
    }>();
  const trouble = await siteTrouble(
    db,
    new Date(now.getTime() - 24 * HOUR).toISOString(),
    now.toISOString(),
  );
  const troubleLines = siteTroubleLines(trouble);
  if (results.length === 0) {
    if (trouble.errors + trouble.refused === 0) return 0;
    await alert(
      trouble.errors > 0
        ? 'Security log: no new findings, some public site errors'
        : 'Security log: no new findings, some pages refused at the page limit',
      [
        'No new findings in the security log.',
        '',
        ...troubleLines,
        '',
        "Who was asking is on the admin's Security page.",
      ].join('\n'),
    );
    return 0;
  }
  const byKind = new Map<string, typeof results>();
  for (const f of results) {
    const list = byKind.get(f.kind);
    if (list) list.push(f);
    else byKind.set(f.kind, [f]);
  }
  const lines = [
    `${results.length} new finding${results.length === 1 ? '' : 's'} in the security log.`,
    'Nothing was blocked because of these; they are for you to look at.',
    '',
  ];
  for (const [kind, list] of byKind) {
    const words = FINDING_WORDS[kind as FindingKind] ?? kind;
    lines.push(`${words}: ${list.length}`);
    for (const f of list.slice(0, 10)) {
      // No IP address in emails (INV-3): country and network only.
      const place = `${f.country || '??'}, AS${f.asn ?? '?'}`;
      const who =
        f.kind === 'log_exported'
          ? `the admin, from ${place}`
          : f.visitor
            ? `a visitor in ${place}`
            : 'the site';
      lines.push(
        `  - ${f.since.slice(0, 16).replace('T', ' ')} UTC, ${who}: ${quoted(f.detail, 300)}`,
      );
    }
    if (list.length > 10) lines.push(`  ... and ${list.length - 10} more`);
    lines.push('');
  }
  lines.push(...troubleLines, '');
  lines.push("Details, and each address's requests, are on the admin's Security page.");
  const sent = await alert(
    `Security log: ${results.length} new finding${results.length === 1 ? '' : 's'}`,
    lines.join('\n'),
  );
  if (!sent) return 0;
  const at = now.toISOString();
  const ids = results.map((f) => f.id);
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    await db
      .prepare(
        `UPDATE log_findings SET notified_at = ? WHERE id IN (${chunk.map(() => '?').join(',')})`,
      )
      .bind(at, ...chunk)
      .run();
  }
  return results.length;
}

// ------------------------------------------------------------------- the purge

/** Rows deleted per statement, so one run never holds the database for long. */
const PURGE_CHUNK = 20_000;
/** At most this many chunks a run; the rest goes the next night. */
const PURGE_MAX_CHUNKS = 50;

/**
 * The daily job: requests older than 90 days, findings older than 12 months,
 * then user agents and networks no request uses any more (D-98).
 */
export async function purgeRequestLog(
  db: D1Database,
  now: Date = new Date(),
): Promise<{ requests: number; findings: number }> {
  const requestCutoff = new Date(now.getTime() - REQUEST_LOG_DAYS * 86_400_000).toISOString();
  const findingCutoff = new Date(now.getTime() - FINDINGS_DAYS * 86_400_000).toISOString();
  let requests = 0;
  for (let i = 0; i < PURGE_MAX_CHUNKS; i++) {
    const r = await db
      .prepare(
        'DELETE FROM log_requests WHERE id IN (SELECT id FROM log_requests WHERE at < ? ORDER BY at LIMIT ?)',
      )
      .bind(requestCutoff, PURGE_CHUNK)
      .run();
    const n = r.meta.changes ?? 0;
    requests += n;
    if (n < PURGE_CHUNK) break;
  }
  const f = await db.prepare('DELETE FROM log_findings WHERE at < ?').bind(findingCutoff).run();
  // Each NOT IN list is built once from one pass over the log (there is no
  // index on ua_id or asn: every index costs a write per request).
  await db.batch([
    db.prepare(
      'DELETE FROM log_user_agents WHERE id NOT IN (SELECT ua_id FROM log_requests WHERE ua_id IS NOT NULL)',
    ),
    db.prepare(
      `DELETE FROM log_networks
       WHERE asn NOT IN (SELECT asn FROM log_requests WHERE asn IS NOT NULL)
         AND asn NOT IN (SELECT asn FROM log_findings WHERE asn IS NOT NULL)`,
    ),
  ]);
  return { requests, findings: f.meta.changes ?? 0 };
}

// ------------------------------------------------------ the Security page reads

/** Recent findings, newest first. */
export async function listFindings(
  db: D1Database,
  opts: { visitor?: string | undefined; limit?: number } = {},
): Promise<Finding[]> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const where = opts.visitor ? 'WHERE visitor = ?' : '';
  const stmt = db.prepare(
    `SELECT id, at, kind, dedupe_key AS dedupeKey, visitor, ip, country, asn, since, until,
       count, detail, notified_at AS notifiedAt
     FROM log_findings ${where} ORDER BY at DESC, id DESC LIMIT ?`,
  );
  const { results } = await (
    opts.visitor ? stmt.bind(opts.visitor, limit) : stmt.bind(limit)
  ).all<Finding>();
  return results;
}

export interface LoggedRequest {
  at: string;
  worker: string;
  ip: string;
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
  /** Minute summaries only (seclog.ts): different photo files, and how many of each kind. */
  files: number;
  detail: string;
}

/**
 * One visitor's requests, newest first (the visitor as the limits count
 * them: an IPv4 address, or an IPv6 /64). Accepts a single address too.
 */
export async function visitorRequests(
  db: D1Database,
  visitorOrIp: string,
  limit = 200,
): Promise<LoggedRequest[]> {
  const visitor = visitorOf(visitorOrIp);
  const { results } = await db
    .prepare(
      `SELECT r.at, r.worker, r.ip, r.country, r.asn, coalesce(n.org, '') AS asOrg, r.method,
         r.host, r.path, r.status, r.rule, coalesce(u.text, '') AS userAgent,
         r.referrer_host AS referrerHost, r.identity, r.ray_id AS rayId, r.bot, r.count,
         r.files, r.detail
       FROM log_requests r
       LEFT JOIN log_user_agents u ON u.id = r.ua_id
       LEFT JOIN log_networks n ON n.asn = r.asn
       WHERE r.visitor = ? ORDER BY r.at DESC, r.id DESC LIMIT ?`,
    )
    .bind(visitor, Math.min(Math.max(limit, 1), 1000))
    .all<LoggedRequest>();
  return results;
}

/**
 * About how many rows the log holds, and the oldest one's time, for the
 * Security page's summary line. From the row numbers at either end, not a
 * count, so it reads two rows rather than millions.
 */
export async function requestLogSize(
  db: D1Database,
): Promise<{ rows: number; oldest: string | null }> {
  const row = await db
    .prepare(
      `SELECT (SELECT max(id) FROM log_requests) - (SELECT min(id) FROM log_requests) + 1 AS rows,
         (SELECT at FROM log_requests ORDER BY id LIMIT 1) AS oldest`,
    )
    .first<{ rows: number | null; oldest: string | null }>();
  return { rows: row?.rows ?? 0, oldest: row?.oldest ?? null };
}

/** D1's size limit per database is 10 GB; warn well before it (M7 review). */
export const LOG_SIZE_WARN_BYTES = 6e9;

/**
 * Daily: the security log's database size. A log that fills up stops
 * recording (every write fails), so the detections go quiet; this warns the
 * owner first, by email, every day it stays over the mark. A flood from very
 * many addresses (each IPv6 /64 is its own visitor) is the realistic way to
 * get there; the owner then decides (purge early, tighten the allowance).
 */
export async function checkLogSize(
  db: D1Database,
  alert: AlertSender,
  warnAt: number = LOG_SIZE_WARN_BYTES,
): Promise<number> {
  const { meta } = await db.prepare('SELECT 1').run();
  const size = Number(meta.size_after ?? 0);
  if (size >= warnAt) {
    await alert(
      'Security log nearly full',
      [
        `The security log's database is ${(size / 1e9).toFixed(1)} GB; Cloudflare stops writes at 10 GB,`,
        'and then the log and its detections go quiet until rows age out (90 days).',
        '',
        "Look at the admin's Security page for who is filling it (many visitors at once,",
        'usually from one network), and tell Claude: the fix is to purge early or tighten',
        "the per-visitor logging allowance. Workers' and D1's usage also shows on the",
        'Cloudflare billing page.',
      ].join('\n'),
    );
  }
  return size;
}
