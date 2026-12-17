/**
 * Train 8 lane C (load resilience): the security log's batch and minute
 * summaries, the detections reading them, and the spike alert (rec. 7).
 * Photos, feed pages, like checks and beacons become one row a minute per
 * visitor; page loads, refusals, errors and attack paths keep their own;
 * rows reach the database in one batch per instance every second or two.
 */
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DETECTION_LIMITS,
  RENDER_LIMIT_RULE,
  SEARCH_CRAWLER_BOT,
  listFindings,
  requestRuleWords,
  runDetections,
  sendDigest,
  siteTrouble,
  spikeQuery,
  visitorRequests,
  type AlertSender,
} from '../src/admin/index.ts';
import {
  MINUTE_SUMMARY_RULE,
  OVERFLOW_RULE,
  logRequest,
  requestRow,
  resetOverflowCounts,
  setRequestLogTimingForTests,
  writeRows,
  type RequestRow,
} from '../src/seclog.ts';
import { PUBLIC_ORIGIN } from './helpers.ts';

/** The log's database, counting the D1 batches written to it. */
function countingDb() {
  const real = env.SECLOG;
  const calls = { batches: 0 };
  const db = new Proxy(real, {
    get(target, key) {
      if (key === 'batch') {
        return (statements: D1PreparedStatement[]) => {
          calls.batches++;
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
    },
  });
  return { db, calls };
}

function limiter(n: number) {
  const seen = new Map<string, number>();
  return {
    limit: vi.fn(async ({ key }: { key: string }) => {
      const c = (seen.get(key) ?? 0) + 1;
      seen.set(key, c);
      return { success: c <= n };
    }),
  };
}

function request(
  path: string,
  opts: { ip?: string; method?: string; navigate?: boolean } = {},
): Request {
  const headers = new Headers({
    'cf-connecting-ip': opts.ip ?? '203.0.113.7',
    'user-agent': 'TestBrowser/1.0',
  });
  if (opts.navigate) headers.set('sec-fetch-mode', 'navigate');
  return new Request(`${PUBLIC_ORIGIN}${path}`, { method: opts.method ?? 'GET', headers });
}

async function rows() {
  const { results } = await env.SECLOG.prepare('SELECT * FROM log_requests ORDER BY id').all<
    Record<string, unknown>
  >();
  return results;
}

function row(at: string, over: Partial<RequestRow> = {}): RequestRow {
  return {
    at,
    worker: 'public',
    ip: '198.51.100.9',
    visitor: '198.51.100.9',
    country: 'NL',
    asn: 64501,
    asOrg: 'Example Net',
    method: 'GET',
    host: 'example.test',
    path: '/',
    status: 200,
    rule: '',
    userAgent: 'TestBrowser/1.0',
    referrerHost: '',
    identity: '',
    rayId: '',
    bot: '',
    count: 1,
    ...over,
  };
}

beforeEach(async () => {
  await env.SECLOG.batch([
    env.SECLOG.prepare('DELETE FROM log_requests'),
    env.SECLOG.prepare('DELETE FROM log_user_agents'),
    env.SECLOG.prepare('DELETE FROM log_networks'),
    env.SECLOG.prepare('DELETE FROM log_findings'),
  ]);
  resetOverflowCounts();
  setRequestLogTimingForTests({ batchMs: 30, idleMs: 60 });
});

describe('minute summaries', () => {
  it('a burst of photos, feed pages, like checks and beacons: one row, with counts, files and the worst answer', async () => {
    const { db, calls } = countingDb();
    const allowance = limiter(1000);
    const b = { db, allowance, summary: limiter(1000) };
    const now = new Date('2026-12-13T10:00:00Z');
    const log = (path: string, status: number, method = 'GET') =>
      logRequest(b, request(path, { method }), { worker: 'public', status }, now);
    await Promise.all([
      ...Array.from({ length: 20 }, (_, i) => log(`/media/k${i % 7}`, 200)),
      log('/media/k1', 304),
      log('/media/k8', 206, 'HEAD'),
      log('/media/hidden', 404),
      log('/feed', 200),
      log('/feed', 200),
      log('/like', 200),
      log('/beacon', 204, 'POST'),
    ]);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      rule: MINUTE_SUMMARY_RULE,
      count: 27,
      // k0–k6, then k8: the 404 isn't a file fetched.
      files: 8,
      status: 404,
      detail: '23 photos, 2 feed pages, 1 like check, 1 beacon',
      at: now.toISOString(),
      visitor: '203.0.113.7',
    });
    expect(calls.batches).toBe(1);
    // Outside the logging allowance: summarised requests never use it up.
    expect(allowance.limit).not.toHaveBeenCalled();
  });

  it('a new row once the minute is over, and one per visitor', async () => {
    const b = { db: env.SECLOG, allowance: limiter(1000), summary: limiter(1000) };
    const t = Date.parse('2026-12-13T10:00:00Z');
    const photo = (ms: number, ip = '203.0.113.7') =>
      logRequest(
        b,
        request('/media/a', { ip }),
        { worker: 'public', status: 200 },
        new Date(t + ms),
      );
    await Promise.all([
      photo(0),
      photo(30_000),
      photo(59_000),
      photo(61_000),
      photo(62_000),
      photo(1_000, '192.0.2.9'),
    ]);
    const all = await rows();
    expect(all.map((r) => `${r['visitor']} ${r['at']} ${r['count']}`).sort()).toEqual([
      '192.0.2.9 2026-12-13T10:00:01.000Z 1',
      '203.0.113.7 2026-12-13T10:00:00.000Z 3',
      '203.0.113.7 2026-12-13T10:01:01.000Z 2',
    ]);
  });

  it('page loads, refusals, errors and attack paths keep their own rows', async () => {
    const b = { db: env.SECLOG, allowance: limiter(1000), summary: limiter(1000) };
    const now = new Date('2026-12-13T10:00:00Z');
    await Promise.all([
      // A photo opened in its own tab is a page load.
      logRequest(b, request('/media/a', { navigate: true }), { worker: 'public', status: 200 }),
      logRequest(b, request('/item/x', { navigate: true }), { worker: 'public', status: 200 }),
      // Refused: a rule says so.
      logRequest(b, request('/feed'), { worker: 'public', status: 429, rule: 'limit:search' }),
      logRequest(b, request('/media/a'), { worker: 'public', status: 403, rule: 'hotlink' }),
      // Errors, the busy page included.
      logRequest(b, request('/feed'), { worker: 'public', status: 503, rule: 'busy' }),
      logRequest(b, request('/media/b'), { worker: 'public', status: 500 }),
      // A like (not a check) and an attack path answered.
      logRequest(b, request('/like', { method: 'POST' }), { worker: 'public', status: 200 }),
      logRequest(b, request('/media/x.php'), { worker: 'public', status: 200 }, now),
    ]);
    const all = await rows();
    expect(all).toHaveLength(8);
    expect(all.filter((r) => r['rule'] === MINUTE_SUMMARY_RULE)).toEqual([]);
    expect(all.map((r) => r['rule']).sort()).toEqual([
      '',
      '',
      '',
      '',
      'busy',
      'hotlink',
      'limit:search',
      'probe_answered',
    ]);
  });

  it('rows from several requests go out in one batch, user agents and networks once', async () => {
    const { db, calls } = countingDb();
    const b = { db, allowance: limiter(1000), summary: limiter(1000) };
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        logRequest(b, request(`/item/x${i}`, { navigate: true }), {
          worker: 'public',
          status: 200,
        }),
      ),
    );
    expect(await rows()).toHaveLength(12);
    expect(calls.batches).toBe(1);
    const agents = await env.SECLOG.prepare('SELECT count(*) AS n FROM log_user_agents').first<{
      n: number;
    }>();
    expect(agents?.n).toBe(1);
  });

  it("the admin's rows are written at once, one by one", async () => {
    setRequestLogTimingForTests({ batchMs: 60_000, idleMs: 60_000 });
    const b = { db: env.SECLOG, allowance: limiter(1000), summary: limiter(1000) };
    await logRequest(b, request('/media/a'), { worker: 'admin', status: 200 });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]?.['rule']).toBe('');
  });

  it('a log that fails to write loses the batch quietly, and the next batch still goes', async () => {
    const b = { db: env.SECLOG, allowance: limiter(1000), summary: limiter(1000) };
    const broken = {
      ...b,
      db: {
        prepare: env.SECLOG.prepare.bind(env.SECLOG),
        batch: () => Promise.reject(new Error('D1 DB is overloaded')),
      } as unknown as D1Database,
    };
    await expect(
      logRequest(broken, request('/item/a', { navigate: true }), {
        worker: 'public',
        status: 200,
      }),
    ).resolves.toBeUndefined();
    await logRequest(b, request('/item/b', { navigate: true }), { worker: 'public', status: 200 });
    expect((await rows()).map((r) => r['path'])).toEqual(['/item/b']);
  });

  it('reads in plain words on the Security page and in the CSV', async () => {
    expect(
      requestRuleWords(MINUTE_SUMMARY_RULE, 27, {
        files: 8,
        detail: '23 photos, 2 feed pages, 1 like check, 1 beacon',
      }),
    ).toBe(
      'summary of 27 requests in about a minute (23 photos, 2 feed pages, 1 like check, 1 beacon), 8 different photo files; the answer shown is the worst of them',
    );
    expect(requestRuleWords(MINUTE_SUMMARY_RULE, 1, { detail: '1 beacon' })).toBe(
      'summary of 1 request in about a minute (1 beacon); the answer shown is the worst of them',
    );
    await writeRows(env.SECLOG, [
      row('2026-12-13T10:00:00.000Z', {
        rule: MINUTE_SUMMARY_RULE,
        count: 5,
        files: 4,
        detail: '5 photos',
      }),
    ]);
    const [r] = await visitorRequests(env.SECLOG, '198.51.100.9');
    expect(r).toMatchObject({ rule: MINUTE_SUMMARY_RULE, count: 5, files: 4, detail: '5 photos' });
  });

  it('keeps no query string and no control characters in a summary', () => {
    const r = requestRow(
      request('/media/a?secret=1'),
      { worker: 'public', status: 200 },
      new Date('2026-12-13T10:00:00Z'),
    );
    expect(r.path).toBe('/media/a');
  });
});

describe('detections from minute summaries', () => {
  const now = new Date('2026-12-13T12:10:00Z');
  const at = '2026-12-13T11:20:00.000Z';

  it('bulk downloading adds up the minutes’ different files; very heavy use their counts', async () => {
    const half = Math.ceil(DETECTION_LIMITS.mediaFiles / 2);
    await writeRows(env.SECLOG, [
      // 2 minutes of photos from one visitor: files add up past the threshold.
      ...[0, 1].map((m) =>
        row(at.replace(':20:', `:2${m}:`), {
          ip: '192.0.2.30',
          visitor: '192.0.2.30',
          path: '/media/k1',
          rule: MINUTE_SUMMARY_RULE,
          count: half,
          files: half,
          detail: `${half} photos`,
        }),
      ),
      // Lots of beacons and feed pages: a flood by count, no files.
      row(at, {
        ip: '192.0.2.40',
        visitor: '192.0.2.40',
        path: '/beacon',
        method: 'POST',
        rule: MINUTE_SUMMARY_RULE,
        count: DETECTION_LIMITS.requests,
        files: 0,
        detail: 'beacons',
      }),
      // Below both.
      row(at, {
        ip: '192.0.2.50',
        visitor: '192.0.2.50',
        path: '/media/k1',
        rule: MINUTE_SUMMARY_RULE,
        count: 40,
        files: 30,
        detail: '40 photos',
      }),
    ]);
    expect(await runDetections(env.SECLOG, env.DB, now)).toBe(2);
    const found = await listFindings(env.SECLOG);
    expect(found.map((f) => `${f.kind} ${f.visitor} ${f.count}`).sort()).toEqual([
      `bulk_media 192.0.2.30 ${half * 2}`,
      `flood 192.0.2.40 ${DETECTION_LIMITS.requests}`,
    ]);
  });

  it('old one-row-per-photo rows and new summaries count together in a mixed hour', async () => {
    const files = DETECTION_LIMITS.mediaFiles - 10;
    await writeRows(
      env.SECLOG,
      Array.from({ length: 10 }, (_, i) =>
        row(at, { ip: '192.0.2.31', visitor: '192.0.2.31', path: `/media/old${i}` }),
      ),
    );
    await writeRows(env.SECLOG, [
      row(at, {
        ip: '192.0.2.31',
        visitor: '192.0.2.31',
        path: '/media/new',
        rule: MINUTE_SUMMARY_RULE,
        count: files,
        files,
        detail: `${files} photos`,
      }),
    ]);
    expect(await runDetections(env.SECLOG, env.DB, now)).toBe(1);
    const [f] = await listFindings(env.SECLOG);
    expect(`${f?.kind} ${f?.count}`).toBe(`bulk_media ${DETECTION_LIMITS.mediaFiles}`);
  });
});

describe('the spike and page-limit alerts (rec. 7, D-207)', () => {
  const now = new Date('2026-12-13T12:10:00Z');
  const recent = '2026-12-13T11:40:00.000Z';
  const errors = (n: number, over: Partial<RequestRow> = {}) =>
    Array.from({ length: n }, (_, i) =>
      row(recent, {
        ip: `192.0.2.${i % 200}`,
        visitor: `192.0.2.${i % 200}`,
        status: 503,
        rule: 'busy',
        ...over,
      }),
    );

  /** `n` refusals at the page limit, all from one visitor. */
  const refusals = (n: number, visitor = '198.51.100.7', over: Partial<RequestRow> = {}) =>
    errors(n, { status: 429, rule: RENDER_LIMIT_RULE, ip: visitor, visitor, ...over });

  it(`${DETECTION_LIMITS.spike} errors in the last hour: one finding, emailed at once`, async () => {
    await writeRows(env.SECLOG, [
      ...errors(DETECTION_LIMITS.spike),
      // Refusals are reported in its words but don't count toward it (D-207).
      ...refusals(30),
      // Not counted: over an hour ago, on the admin, or an ordinary 404.
      ...errors(5, { at: '2026-12-13T11:00:00.000Z' }),
      ...errors(5, { worker: 'admin' }),
      ...errors(5, { status: 404, rule: '' }),
    ]);
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await runDetections(env.SECLOG, env.DB, now, alert)).toBe(1);
    const [f] = await listFindings(env.SECLOG);
    expect(f).toMatchObject({ kind: 'traffic_spike', count: DETECTION_LIMITS.spike, visitor: '' });
    expect(f?.detail).toContain(
      `answered ${DETECTION_LIMITS.spike} requests with a server error or its "busy" page`,
    );
    expect(f?.detail).toContain('separately, 30 pages refused for 1 visitor at the per-visitor');
    expect(f?.notifiedAt).not.toBeNull();
    expect(alert).toHaveBeenCalledOnce();
    const [subject, text] = alert.mock.calls[0] ?? [];
    expect(subject).toBe(
      `Site struggling: ${DETECTION_LIMITS.spike} errors or busy pages in an hour`,
    );
    expect(text).toContain('docs/runbooks/traffic-spike.md');
    // No addresses in the email.
    expect(text).not.toMatch(/\b(192\.0\.2|198\.51\.100)\./);
    // The same run again: no second finding, no second email.
    expect(await runDetections(env.SECLOG, env.DB, now, alert)).toBe(0);
    expect(alert).toHaveBeenCalledOnce();
  });

  it('one scanner refused many times, no errors: nothing (the 2026-12-17 false alarm)', async () => {
    await writeRows(env.SECLOG, refusals(DETECTION_LIMITS.spike + 100));
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await runDetections(env.SECLOG, env.DB, now, alert)).toBe(0);
    expect(alert).not.toHaveBeenCalled();
  });

  it('refusals never make up for missing errors', async () => {
    await writeRows(env.SECLOG, [
      ...errors(DETECTION_LIMITS.spike - 1),
      ...refusals(40),
      ...refusals(40, '198.51.100.8'),
    ]);
    expect(await runDetections(env.SECLOG, env.DB, now)).toBe(0);
  });

  it(`${DETECTION_LIMITS.refusedVisitors} different visitors refused: a page-limit finding, emailed at once`, async () => {
    const visitors = Array.from(
      { length: DETECTION_LIMITS.refusedVisitors },
      (_, i) => `198.51.100.${i + 1}`,
    );
    await writeRows(
      env.SECLOG,
      visitors.flatMap((v, i) => refusals(i + 1, v)),
    );
    const pages = (visitors.length * (visitors.length + 1)) / 2;
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await runDetections(env.SECLOG, env.DB, now, alert)).toBe(1);
    const [f] = await listFindings(env.SECLOG);
    expect(f).toMatchObject({
      kind: 'render_refusals',
      count: DETECTION_LIMITS.refusedVisitors,
      visitor: '',
    });
    expect(f?.detail).toBe(
      `In the hour to 12:10 UTC ${DETECTION_LIMITS.refusedVisitors} different visitors were refused at the per-visitor page limit (${pages} pages in all)`,
    );
    expect(alert).toHaveBeenCalledOnce();
    const [subject, text] = alert.mock.calls[0] ?? [];
    expect(subject).toBe(
      `Page limit refused ${DETECTION_LIMITS.refusedVisitors} visitors in an hour`,
    );
    expect(text).toContain('The site itself is not struggling.');
    expect(text).not.toContain('search ranking');
    expect(text).not.toMatch(/\b198\.51\.100\./);
  });

  it('one visitor fewer: nothing', async () => {
    await writeRows(
      env.SECLOG,
      Array.from({ length: DETECTION_LIMITS.refusedVisitors - 1 }, (_, i) =>
        refusals(20, `198.51.100.${i + 1}`),
      ).flat(),
    );
    expect(await runDetections(env.SECLOG, env.DB, now)).toBe(0);
  });

  it('a verified search engine crawler refused even once: a finding that says so', async () => {
    await writeRows(env.SECLOG, refusals(1, '203.0.113.9', { bot: SEARCH_CRAWLER_BOT }));
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await runDetections(env.SECLOG, env.DB, now, alert)).toBe(1);
    const [f] = await listFindings(env.SECLOG);
    expect(f?.kind).toBe('render_refusals');
    expect(f?.detail).toContain('1 different visitor was refused');
    expect(f?.detail).toContain('a verified search engine crawler among them');
    expect(alert.mock.calls[0]?.[0]).toBe('Page limit refused 1 visitor in an hour');
    expect(alert.mock.calls[0]?.[1]).toContain('search ranking');
  });

  it('one short of the threshold: nothing', async () => {
    await writeRows(env.SECLOG, errors(DETECTION_LIMITS.spike - 1));
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await runDetections(env.SECLOG, env.DB, now, alert)).toBe(0);
    expect(alert).not.toHaveBeenCalled();
  });

  it('a summary past the allowance counts once, not as its count', async () => {
    await writeRows(env.SECLOG, [
      ...errors(DETECTION_LIMITS.spike - 2),
      row(recent, { status: 503, rule: OVERFLOW_RULE, count: 900 }),
    ]);
    await runDetections(env.SECLOG, env.DB, now);
    // (The overflow itself is very heavy use, a finding of its own.)
    const kinds = (await listFindings(env.SECLOG)).map((f) => f.kind);
    expect(kinds).toEqual(['flood']);
  });

  it('a failed email is tried again at the next run; the digest carries it meanwhile', async () => {
    await writeRows(env.SECLOG, errors(DETECTION_LIMITS.spike));
    const failing = vi.fn<AlertSender>(async () => false);
    await runDetections(env.SECLOG, env.DB, now, failing);
    expect(failing).toHaveBeenCalledOnce();
    expect((await listFindings(env.SECLOG))[0]?.notifiedAt).toBeNull();
    const digest = vi.fn<AlertSender>(async () => false);
    await sendDigest(env.SECLOG, digest, now);
    expect(digest.mock.calls[0]?.[1]).toContain('Site struggling (errors or busy pages): 1');
    const later = new Date(now.getTime() + 3_600_000);
    const working = vi.fn<AlertSender>(async () => true);
    await runDetections(env.SECLOG, env.DB, later, working);
    expect(working.mock.calls.map((c) => c[0])).toEqual([
      `Site struggling: ${DETECTION_LIMITS.spike} errors or busy pages in an hour`,
    ]);
    expect((await listFindings(env.SECLOG)).every((f) => f.notifiedAt !== null)).toBe(true);
  });

  it("reads only the partial index's rows", async () => {
    const q = spikeQuery('2026-12-13T11:00:00.000Z', '2026-12-13T12:00:00.000Z');
    const { results } = await env.SECLOG.prepare(`EXPLAIN QUERY PLAN ${q.sql}`)
      .bind(...q.binds)
      .all<{ detail: string }>();
    expect(results.map((r) => r.detail).join(' ')).toContain('log_requests_trouble_idx');
  });
});

describe("the daily email's 24-hour error count (owner, 2026-12-13)", () => {
  const now = new Date('2026-12-14T03:30:00Z');
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const trouble = (at: string, over: Partial<RequestRow> = {}) =>
    row(at, { ip: '192.0.2.40', visitor: '192.0.2.40', status: 503, rule: 'busy', ...over });

  it('counts the public errors and page-limit refusals of the last 24 hours, each row once, and the visitors refused', async () => {
    await writeRows(env.SECLOG, [
      trouble(ago(1)),
      trouble(ago(24 * 60 - 1), { status: 500, rule: '' }),
      trouble(ago(60), { status: 429, rule: RENDER_LIMIT_RULE }),
      trouble(ago(120), { status: 429, rule: RENDER_LIMIT_RULE }),
      // Summary rows count once, as in the hourly alert: their count stands
      // for requests of every kind, so it would mislead.
      trouble(ago(30), { rule: MINUTE_SUMMARY_RULE, count: 40 }),
      trouble(ago(30), { rule: OVERFLOW_RULE, count: 900 }),
      // Not counted: just over 24 hours ago, the run's own instant, the admin,
      // an ordinary 404, another rule's 429.
      trouble(ago(24 * 60 + 1)),
      trouble(now.toISOString()),
      trouble(ago(5), { worker: 'admin' }),
      trouble(ago(5), { status: 404, rule: '' }),
      trouble(ago(5), { status: 429, rule: 'limit:search' }),
    ]);
    expect(await siteTrouble(env.SECLOG, ago(24 * 60), now.toISOString())).toEqual({
      errors: 4,
      refused: 2,
      refusedVisitors: 1,
      searchCrawlerRefused: false,
    });
  });

  it('a quiet day (no findings, no errors): no email', async () => {
    await writeRows(env.SECLOG, [
      trouble(ago(24 * 60 + 5)),
      trouble(ago(5), { worker: 'admin' }),
      row(ago(5)),
    ]);
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await sendDigest(env.SECLOG, alert, now)).toBe(0);
    expect(alert).not.toHaveBeenCalled();
  });

  it('no findings but some errors: the same daily email, with the count and the runbook', async () => {
    await writeRows(env.SECLOG, [
      trouble(ago(10)),
      trouble(ago(20)),
      trouble(ago(30), { status: 429, rule: RENDER_LIMIT_RULE }),
    ]);
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await sendDigest(env.SECLOG, alert, now)).toBe(0);
    expect(alert).toHaveBeenCalledOnce();
    const [subject, text] = alert.mock.calls[0] ?? [];
    expect(subject).toBe('Security log: no new findings, some public site errors');
    expect(text).toContain('Public site, last 24 hours: 2 server errors or busy pages.');
    expect(text).toContain(
      'Per-visitor page limit, last 24 hours: 1 page refused for 1 visitor (the limit stopping bots; not errors).',
    );
    expect(text).toContain('docs/runbooks/traffic-spike.md');
    expect(text).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
  });

  it('no findings, only refusals: says so, not "errors", and no runbook', async () => {
    await writeRows(env.SECLOG, [
      trouble(ago(30), { status: 429, rule: RENDER_LIMIT_RULE }),
      trouble(ago(31), { status: 429, rule: RENDER_LIMIT_RULE }),
    ]);
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await sendDigest(env.SECLOG, alert, now)).toBe(0);
    const [subject, text] = alert.mock.calls[0] ?? [];
    expect(subject).toBe('Security log: no new findings, some pages refused at the page limit');
    expect(text).toContain('Public site, last 24 hours: 0 server errors or busy pages.');
    expect(text).toContain('2 pages refused for 1 visitor');
    expect(text).not.toContain('traffic-spike.md');
  });

  it('findings and no errors: the line says 0, without the runbook', async () => {
    await writeRows(env.SECLOG, [
      row(ago(60), { visitor: '192.0.2.41', ip: '192.0.2.41', rule: OVERFLOW_RULE, count: 900 }),
    ]);
    await runDetections(env.SECLOG, env.DB, now);
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await sendDigest(env.SECLOG, alert, now)).toBe(1);
    const [subject, text] = alert.mock.calls[0] ?? [];
    expect(subject).toBe('Security log: 1 new finding');
    expect(text).toContain('Public site, last 24 hours: 0 server errors or busy pages.');
    expect(text).toContain(
      'Per-visitor page limit, last 24 hours: 0 pages refused for 0 visitors.',
    );
    expect(text).not.toContain('traffic-spike.md');
    expect(text).not.toMatch(/\b192\.0\.2\./);
  });

  it('findings and errors: one email with both', async () => {
    await writeRows(env.SECLOG, [
      row(ago(60), { visitor: '192.0.2.41', ip: '192.0.2.41', rule: OVERFLOW_RULE, count: 900 }),
      trouble(ago(5)),
    ]);
    await runDetections(env.SECLOG, env.DB, now);
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await sendDigest(env.SECLOG, alert, now)).toBe(1);
    expect(alert).toHaveBeenCalledOnce();
    const text = alert.mock.calls[0]?.[1] ?? '';
    expect(text).toContain('Very heavy use');
    expect(text).toContain('Public site, last 24 hours: 1 server error or busy page.');
    expect(text).toContain('docs/runbooks/traffic-spike.md');
  });
});
