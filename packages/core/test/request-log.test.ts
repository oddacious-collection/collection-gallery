/// <reference types="vite/client" />
/**
 * M7 step 2 (D-98, D-106 (2)): the security log's every-request tier and the
 * first detections. What is and isn't written, the per-visitor allowance, the
 * 90-day purge, never in the content database (so never in backups or the
 * archive), and each detection on made-up traffic.
 */
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DETECTION_LIMITS,
  FINDING_WORDS,
  checkAdminPlace,
  checkLogSize,
  createAdminPipeline,
  forgetNoAccess,
  forgetSeenPlaces,
  hourCountsQuery,
  listFindings,
  noteAdminWithoutAccess,
  purgeRequestLog,
  recentHours,
  requestLogSize,
  requestRuleWords,
  runDetections,
  sendDigest,
  visitorRequests,
  type AlertSender,
} from '../src/admin/index.ts';
import { createPublicPipeline } from '../src/public/index.ts';
import {
  NOT_FOUND_ROWS_PER_MINUTE,
  NOT_FOUND_SUMMARY_RULE,
  OVERFLOW_RULE,
  PROBE_ANSWERED_RULE,
  PROBE_PATTERNS,
  PROBE_SUMMARY_RULE,
  RULE_HEADER,
  isProbePath,
  logRequest,
  requestRow,
  resetOverflowCounts,
  setRequestLogTimingForTests,
  writeRows,
  type RequestRow,
} from '../src/seclog.ts';
import {
  ADMIN_ORIGIN,
  PUBLIC_ORIGIN,
  adminEnv,
  createIssuer,
  publicEnv,
  type TestIssuer,
} from './helpers.ts';

const db = () => env.SECLOG;

/** A rate limiter that allows the first `n` calls per key. */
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

function bindings(allow = 1000, summaries = 1000) {
  return { db: db(), allowance: limiter(allow), summary: limiter(summaries) };
}

function visit(
  path: string,
  opts: {
    ip?: string;
    ua?: string;
    referer?: string;
    method?: string;
    country?: string;
    asn?: number;
    bot?: string;
  } = {},
): Request {
  const headers = new Headers({
    'cf-connecting-ip': opts.ip ?? '203.0.113.7',
    'user-agent': opts.ua ?? 'TestBrowser/1.0',
    'cf-ray': '8f00000000000000-LAX',
  });
  if (opts.referer) headers.set('referer', opts.referer);
  const request = new Request(`${PUBLIC_ORIGIN}${path}`, { method: opts.method ?? 'GET', headers });
  Object.defineProperty(request, 'cf', {
    value: {
      country: opts.country ?? 'US',
      asn: opts.asn ?? 64500,
      asOrganization: 'Example Net',
      ...(opts.bot ? { verifiedBotCategory: opts.bot } : {}),
    },
  });
  return request;
}

async function rows(where = '1', ...binds: unknown[]) {
  const { results } = await db()
    .prepare(`SELECT * FROM log_requests WHERE ${where} ORDER BY id`)
    .bind(...binds)
    .all<Record<string, unknown>>();
  return results;
}

/** A row as if logged at `at`, for the detections and the purge. */
function row(at: string, over: Partial<RequestRow> = {}): RequestRow {
  return {
    at,
    worker: 'public',
    ip: '198.51.100.9',
    visitor: '198.51.100.9',
    country: 'NL',
    asn: 64501,
    asOrg: 'Scanner Hosting',
    method: 'GET',
    host: 'example.test',
    path: '/',
    status: 200,
    rule: '',
    userAgent: 'curl/8.0',
    referrerHost: '',
    identity: '',
    rayId: '',
    bot: '',
    count: 1,
    ...over,
  };
}

beforeEach(async () => {
  await db().batch([
    db().prepare('DELETE FROM log_requests'),
    db().prepare('DELETE FROM log_user_agents'),
    db().prepare('DELETE FROM log_networks'),
    db().prepare('DELETE FROM log_findings'),
  ]);
  await env.DB.prepare('DELETE FROM security_events').run();
  resetOverflowCounts();
  // Rows written at once unless a test wants the batch's waits.
  setRequestLogTimingForTests({ batchMs: 0, idleMs: 0 });
  forgetSeenPlaces();
  forgetNoAccess();
});

describe('what a row keeps', () => {
  it('keeps the path without the query, the referrer host only, the IPv6 /64, no control characters', () => {
    const r = requestRow(
      visit('/search?q=secret+words', {
        ip: '2001:db8:1:2:3:4:5:6',
        referer: 'https://other.example/page?x=1',
        ua: 'Bad\u0001Agent\u007fX',
      }),
      { worker: 'public', status: 200 },
      new Date('2026-12-03T10:00:00Z'),
    );
    expect(r.path).toBe('/search');
    expect(JSON.stringify(r)).not.toContain('secret');
    expect(r.referrerHost).toBe('other.example');
    expect(r.ip).toBe('2001:db8:1:2:3:4:5:6');
    expect(r.visitor).toBe('2001:0db8:0001:0002::/64');
    expect(r.userAgent).toBe('Bad Agent X');
    expect(r.country).toBe('US');
    expect(r.asn).toBe(64500);
  });

  it('stores each user agent and network once', async () => {
    const b = bindings();
    await logRequest(b, visit('/a'), { worker: 'public', status: 200 });
    await logRequest(b, visit('/b'), { worker: 'public', status: 404 });
    expect(await rows()).toHaveLength(2);
    const ua = await db()
      .prepare('SELECT count(*) AS n FROM log_user_agents')
      .first<{ n: number }>();
    const nets = await db()
      .prepare('SELECT count(*) AS n FROM log_networks')
      .first<{ n: number }>();
    expect(ua?.n).toBe(1);
    expect(nets?.n).toBe(1);
    const [found] = await visitorRequests(db(), '203.0.113.7', 1);
    expect(found?.path).toBe('/b');
    expect(found?.userAgent).toBe('TestBrowser/1.0');
    expect(found?.asOrg).toBe('Example Net');
  });

  it('writes nothing to the content database (so backups and the archive never hold it)', async () => {
    await logRequest(bindings(), visit('/x'), { worker: 'public', status: 200 });
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'log_%'",
    ).all();
    expect(results).toEqual([]);
  });
});

describe('the per-visitor allowance', () => {
  it('past the allowance, one summary row a minute stands for the rest', async () => {
    const b = { db: db(), allowance: limiter(3), summary: limiter(1) };
    for (let i = 0; i < 10; i++) {
      await logRequest(b, visit(`/item/x${i}`), { worker: 'public', status: 404 });
    }
    const all = await rows();
    expect(all.filter((r) => r['rule'] !== OVERFLOW_RULE)).toHaveLength(3);
    const summaries = all.filter((r) => r['rule'] === OVERFLOW_RULE);
    expect(summaries).toHaveLength(1);
    // The first request past the allowance writes the summary; the next six
    // are only counted, in memory, until the next minute's summary.
    expect(summaries[0]?.['count']).toBe(1);
  });

  it('the next summary carries the requests counted in between', async () => {
    const summary = limiter(1);
    const b = { db: db(), allowance: limiter(0), summary };
    for (let i = 0; i < 5; i++) await logRequest(b, visit('/'), { worker: 'public', status: 200 });
    // A new minute: the summary limiter allows one more.
    summary.limit.mockResolvedValueOnce({ success: true });
    await logRequest(b, visit('/'), { worker: 'public', status: 200 });
    const counts = (await rows()).map((r) => r['count']);
    expect(counts).toEqual([1, 5]);
  });

  it('each visitor has their own allowance', async () => {
    const b = { db: db(), allowance: limiter(1), summary: limiter(0) };
    await logRequest(b, visit('/', { ip: '192.0.2.1' }), { worker: 'public', status: 200 });
    await logRequest(b, visit('/', { ip: '192.0.2.2' }), { worker: 'public', status: 200 });
    await logRequest(b, visit('/', { ip: '192.0.2.1' }), { worker: 'public', status: 200 });
    expect(await rows()).toHaveLength(2);
  });

  it("logs anyway if the allowance can't be checked, and never throws", async () => {
    const broken = { limit: vi.fn(async () => Promise.reject(new Error('down'))) };
    await logRequest({ db: db(), allowance: broken, summary: limiter(1) }, visit('/'), {
      worker: 'public',
      status: 200,
    });
    expect(await rows()).toHaveLength(1);
    const noDb = {
      db: { batch: () => Promise.reject(new Error('down')) } as unknown as D1Database,
      allowance: limiter(10),
      summary: limiter(1),
    };
    await expect(
      logRequest(noDb, visit('/'), { worker: 'public', status: 200 }),
    ).resolves.toBeUndefined();
  });
});

describe('the pipelines log every answer', () => {
  it('public: pages, refusals and the rule an app noted; the rule never reaches the visitor', async () => {
    const app = vi.fn(async (req: Request) => {
      const path = new URL(req.url).pathname;
      if (path === '/search')
        return new Response('later', { status: 429, headers: { [RULE_HEADER]: 'limit:search' } });
      return new Response('ok');
    });
    const handler = createPublicPipeline(app, { requestLog: () => bindings() });
    for (const [path, method] of [
      ['/', 'GET'],
      ['/search', 'GET'],
      ['/item/x', 'DELETE'],
    ] as const) {
      const ctx = createExecutionContext();
      const res = await handler(visit(path, { method }), publicEnv(), ctx);
      await waitOnExecutionContext(ctx);
      expect(res.headers.get(RULE_HEADER)).toBeNull();
    }
    const logged = (await rows()).map((r) => [r['path'], r['status'], r['rule'], r['worker']]);
    expect(logged).toEqual([
      ['/', 200, '', 'public'],
      ['/search', 429, 'limit:search', 'public'],
      ['/item/x', 405, 'method', 'public'],
    ]);
  });

  describe('admin', () => {
    let issuer: TestIssuer;
    beforeAll(async () => {
      issuer = await createIssuer();
    });

    async function adminSend(token: string | null, alert: AlertSender, ip = '203.0.113.50') {
      const handler = createAdminPipeline(async () => new Response('ok'), {
        keys: issuer.keys,
        requestLog: () => bindings(),
        alert: () => alert,
      });
      const headers = new Headers({ 'cf-connecting-ip': ip });
      if (token !== null) headers.set('Cf-Access-Jwt-Assertion', token);
      const request = new Request(`${ADMIN_ORIGIN}/items`, { headers });
      Object.defineProperty(request, 'cf', {
        value: { country: 'US', asn: 7922, asOrganization: 'Home ISP' },
      });
      const ctx = createExecutionContext();
      const res = await handler(request, adminEnv(), ctx);
      await waitOnExecutionContext(ctx);
      return res;
    }

    it('logs the signed-in identity, and alerts once for a new place', async () => {
      const alert = vi.fn<AlertSender>(async () => true);
      expect((await adminSend(await issuer.sign(), alert)).status).toBe(200);
      expect((await adminSend(await issuer.sign(), alert)).status).toBe(200);
      const logged = await rows();
      expect(logged).toHaveLength(2);
      expect(logged[0]?.['identity']).toBe('owner@example.test');
      expect(logged[0]?.['worker']).toBe('admin');
      expect(alert).toHaveBeenCalledOnce();
      expect(alert.mock.calls[0]?.[0]).toContain('new country and network');
      const [finding] = await listFindings(db());
      expect(finding?.kind).toBe('admin_new_place');
      expect(finding?.notifiedAt).not.toBeNull();
    });

    it('a request without a valid token is refused, logged, and alerted once', async () => {
      const alert = vi.fn<AlertSender>(async () => true);
      expect((await adminSend(null, alert)).status).toBe(403);
      expect((await adminSend('garbage', alert)).status).toBe(403);
      const logged = await rows();
      expect(logged.map((r) => r['rule'])).toEqual(['access_missing', 'access_malformed']);
      expect(logged.every((r) => r['identity'] === '')).toBe(true);
      expect(alert).toHaveBeenCalledOnce();
      const [finding] = await listFindings(db());
      expect(finding?.kind).toBe('admin_no_access');
    });
  });
});

describe('detection (a), directly', () => {
  const owner = {
    at: '2026-12-03T10:00:00.000Z',
    ip: '203.0.113.50',
    visitor: '203.0.113.50',
    country: 'US',
    asn: 7922,
    asOrg: 'Home ISP',
    identity: 'owner@example.test',
  };

  it('a place seen in the last 90 days is not new; one seen only before that is', async () => {
    const alert = vi.fn<AlertSender>(async () => true);
    const now = new Date('2026-12-03T10:00:00Z');
    await writeRows(db(), [row('', { ...owner, at: '2026-11-01T00:00:00.000Z', worker: 'admin' })]);
    expect(await checkAdminPlace(db(), owner, alert, now)).toBe(false);
    forgetSeenPlaces();
    // 100 days later the earlier use is out of the window.
    const later = new Date('2027-02-09T10:00:00Z');
    expect(await checkAdminPlace(db(), owner, alert, later)).toBe(true);
    expect(alert).toHaveBeenCalledOnce();
  });

  it('a failed email leaves the finding for the digest', async () => {
    const failing = vi.fn<AlertSender>(async () => false);
    await checkAdminPlace(db(), owner, failing, new Date('2026-12-03T10:00:00Z'));
    const [finding] = await listFindings(db());
    expect(finding?.notifiedAt).toBeNull();
  });

  it('alerts even when the log cannot record the finding (a full log must not silence it)', async () => {
    const alert = vi.fn<AlertSender>(async () => true);
    // A database whose reads work and whose writes fail, as a full D1 does.
    const real = db();
    const full = {
      prepare: (sql: string) => {
        const stmt = real.prepare(sql);
        if (!/^\s*(INSERT|UPDATE)/i.test(sql)) return stmt;
        const failing = {
          bind: () => failing,
          run: async () => {
            throw new Error('D1_ERROR: database full');
          },
          first: async () => {
            throw new Error('D1_ERROR: database full');
          },
        };
        return failing;
      },
      batch: async () => {
        throw new Error('D1_ERROR: database full');
      },
    } as unknown as D1Database;
    const now = new Date('2026-12-03T10:00:00Z');
    expect(await checkAdminPlace(full, owner, alert, now)).toBe(true);
    expect(alert).toHaveBeenCalledOnce();
    expect(alert.mock.calls[0]?.[1]).toContain('could not be saved');
    // Remembered by this instance: no email for every request after it.
    expect(await checkAdminPlace(full, owner, alert, now)).toBe(false);
    expect(alert).toHaveBeenCalledOnce();

    const r = { ...owner, host: 'admin.example.test', path: '/', rule: 'access_missing' };
    const t = Date.parse('2026-12-03T10:00:00Z');
    expect(await noteAdminWithoutAccess(full, r, alert, new Date(t))).toBe(true);
    // Unrecorded: at most one email an hour per instance.
    expect(await noteAdminWithoutAccess(full, r, alert, new Date(t + 70_000))).toBe(false);
    expect(alert).toHaveBeenCalledTimes(2);
  });

  it('emails never carry an IP address (INV-3: raw IPs stay in the log)', async () => {
    const alert = vi.fn<AlertSender>(async () => true);
    const now = new Date('2026-12-03T10:00:00Z');
    await checkAdminPlace(db(), owner, alert, now);
    const r = { ...owner, host: 'admin.example.test', path: '/', rule: 'access_missing' };
    await noteAdminWithoutAccess(db(), r, alert, now);
    await writeRows(db(), [
      row('2026-12-03T11:20:00.000Z', {
        path: '/.env',
        status: 200,
        rule: PROBE_ANSWERED_RULE,
        ip: '192.0.2.77',
        visitor: '192.0.2.77',
      }),
      row('2026-12-03T11:20:00.000Z', {
        ip: '192.0.2.78',
        visitor: '192.0.2.78',
        rule: OVERFLOW_RULE,
        count: 900,
      }),
    ]);
    await runDetections(db(), env.DB, new Date('2026-12-03T12:10:00Z'), alert);
    await sendDigest(db(), alert, new Date('2026-12-03T12:10:00Z'));
    // A new place, no sign-in, the attack path at once, the flood in the digest.
    expect(alert).toHaveBeenCalledTimes(4);
    for (const [, text] of alert.mock.calls) {
      expect(text).not.toContain(owner.ip);
      expect(text).not.toContain('192.0.2.77');
      expect(text).not.toContain('192.0.2.78');
      expect(text).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    }
  });

  it('warns when the log nears D1 size limit', async () => {
    const alert = vi.fn<AlertSender>(async () => true);
    const size = await checkLogSize(db(), alert);
    expect(size).toBeGreaterThan(0);
    expect(alert).not.toHaveBeenCalled();
    await checkLogSize(db(), alert, 1);
    expect(alert.mock.calls[0]?.[0]).toBe('Security log nearly full');
  });

  it('notes a missing sign-in at most once a minute per instance', async () => {
    const alert = vi.fn<AlertSender>(async () => true);
    const r = { ...owner, host: 'admin.example.test', path: '/', rule: 'access_missing' };
    const t = Date.parse('2026-12-03T10:00:00Z');
    expect(await noteAdminWithoutAccess(db(), r, alert, new Date(t))).toBe(true);
    expect(await noteAdminWithoutAccess(db(), r, alert, new Date(t + 10_000))).toBe(false);
    expect(await noteAdminWithoutAccess(db(), r, alert, new Date(t + 70_000))).toBe(false);
    expect(alert).toHaveBeenCalledOnce();
    const [finding] = await listFindings(db());
    expect(finding?.count).toBe(2);
  });
});

describe('detections (b)–(e)', () => {
  const now = new Date('2026-12-03T12:10:00Z');
  const at = '2026-12-03T11:20:00.000Z'; // inside the last complete hour

  it('looks at the last three complete hours', () => {
    expect(recentHours(now)).toEqual([
      { since: '2026-12-03T09:00:00.000Z', until: '2026-12-03T10:00:00.000Z' },
      { since: '2026-12-03T10:00:00.000Z', until: '2026-12-03T11:00:00.000Z' },
      { since: '2026-12-03T11:00:00.000Z', until: '2026-12-03T12:00:00.000Z' },
    ]);
  });

  it('finds answered attack paths, bulk downloading and floods, once each', async () => {
    const answered = ['/.env', '/.git/config'].map((path, i) =>
      row(at, { path, status: i === 0 ? 200 : 304, rule: PROBE_ANSWERED_RULE }),
    );
    const bulk = Array.from({ length: DETECTION_LIMITS.mediaFiles }, (_, i) =>
      row(at, { ip: '192.0.2.30', visitor: '192.0.2.30', path: `/media/k${i}` }),
    );
    const flood = [
      row(at, { ip: '192.0.2.40', visitor: '192.0.2.40', rule: OVERFLOW_RULE, count: 900 }),
    ];
    // What used to be scanning and enumeration: summaries and 404s, no finding now.
    const junk = [
      row(at, {
        ip: '192.0.2.20',
        visitor: '192.0.2.20',
        path: '/wp-login.php',
        status: 404,
        rule: PROBE_SUMMARY_RULE,
        count: 400,
      }),
      ...Array.from({ length: 40 }, (_, i) =>
        row(at, { ip: '192.0.2.21', visitor: '192.0.2.21', path: `/item/guess-${i}`, status: 404 }),
      ),
      row(at, {
        ip: '192.0.2.21',
        visitor: '192.0.2.21',
        path: '/item/guess-x',
        status: 404,
        rule: NOT_FOUND_SUMMARY_RULE,
        count: 300,
      }),
    ];
    const normal = Array.from({ length: 50 }, (_, i) =>
      row(at, { ip: '192.0.2.50', visitor: '192.0.2.50', path: `/item/real-${i}` }),
    );
    // An old answered attack path, outside the three hours: not looked at.
    const old = [
      row('2026-12-02T01:00:00.000Z', {
        ip: '192.0.2.60',
        visitor: '192.0.2.60',
        path: '/.env',
        rule: PROBE_ANSWERED_RULE,
      }),
    ];
    const all = [...answered, ...bulk, ...flood, ...junk, ...normal, ...old];
    for (let i = 0; i < all.length; i += 100) {
      // D1 batches are capped; write in parts.
      await writeRows(db(), all.slice(i, i + 100));
    }
    expect(await runDetections(db(), env.DB, now)).toBe(3);
    const found = await listFindings(db());
    expect(found.map((f) => `${f.kind} ${f.visitor}`).sort()).toEqual([
      'bulk_media 192.0.2.30',
      'flood 192.0.2.40',
      'probe_answered 198.51.100.9',
    ]);
    const probe = found.find((f) => f.kind === 'probe_answered');
    expect(probe?.count).toBe(2);
    expect(probe?.detail).toMatch(/^(200 \/\.env|304 \/\.git\/config) and 1 other attack path/);
    // A rerun of the same hours adds nothing.
    expect(await runDetections(db(), env.DB, now)).toBe(0);
  });

  it('finds a visitor staying under the allowance for a long time', async () => {
    // Stands for 3,000 ordinary requests in one hour (count sums them).
    await writeRows(db(), [
      row(at, { ip: '192.0.2.80', visitor: '192.0.2.80', count: DETECTION_LIMITS.requests - 1 }),
      row(at, { ip: '192.0.2.80', visitor: '192.0.2.80' }),
      row(at, { ip: '192.0.2.81', visitor: '192.0.2.81', count: DETECTION_LIMITS.requests - 1 }),
    ]);
    expect(await runDetections(db(), env.DB, now)).toBe(1);
    const [f] = await listFindings(db());
    expect(`${f?.kind} ${f?.visitor} ${f?.count}`).toBe('flood 192.0.2.80 3000');
  });

  it('finds day-long blocks (third tier), not shorter ones', async () => {
    await env.DB.prepare(
      `INSERT INTO security_events (id, at, kind, result, reason, until, visitor, ip)
       VALUES ('01JTESTTIER3000000000000001', ?, 'search', 'refused', 'tier3', ?, '192.0.2.70', '192.0.2.70'),
              ('01JTESTTIER1000000000000001', ?, 'search', 'refused', 'tier1', ?, '192.0.2.71', '192.0.2.71')`,
    )
      .bind(at, '2026-12-04T11:20:00.000Z', at, '2026-12-03T11:20:15.000Z')
      .run();
    expect(await runDetections(db(), env.DB, now)).toBe(1);
    const [f] = await listFindings(db());
    expect(f?.kind).toBe('limit_tier3');
    expect(f?.detail).toContain('search');
  });
});

describe('the daily digest', () => {
  it('emails new findings once, and keeps them if the email fails', async () => {
    const now = new Date('2026-12-03T12:10:00Z');
    await writeRows(db(), [
      row('2026-12-03T11:20:00.000Z', {
        path: '/wp-login.php/http://evil.example/x',
        status: 200,
        rule: PROBE_ANSWERED_RULE,
      }),
    ]);
    // Without a sender the hourly run can't email it: it waits for the digest.
    await runDetections(db(), env.DB, now);
    const failing = vi.fn<AlertSender>(async () => false);
    expect(await sendDigest(db(), failing, now)).toBe(0);
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await sendDigest(db(), alert, now)).toBe(1);
    expect(alert.mock.calls[0]?.[0]).toBe('Security log: 1 new finding');
    const text = alert.mock.calls[0]?.[1] ?? '';
    expect(text).toContain('Attack path answered: 1');
    // Paths a visitor chose are never clickable links in the email.
    expect(text).not.toMatch(/evil\.example/);
    expect(await sendDigest(db(), alert, now)).toBe(0);
    expect(alert).toHaveBeenCalledOnce();
  });
});

describe('the 90-day purge', () => {
  it('deletes requests after 90 days and findings after 12 months, then unused lookups', async () => {
    const now = new Date('2026-12-03T04:17:00Z');
    await writeRows(db(), [
      row('2026-09-01T00:00:00.000Z', { userAgent: 'Old/1', asn: 1 }),
      row('2026-09-10T00:00:00.000Z', { userAgent: 'Kept/1', asn: 2 }),
    ]);
    await db()
      .prepare(
        `INSERT INTO log_findings (id, at, kind, dedupe_key, since, until)
         VALUES ('a', '2025-11-01T00:00:00.000Z', 'scanning', 'old', '', ''),
                ('b', '2026-11-01T00:00:00.000Z', 'scanning', 'new', '', '')`,
      )
      .run();
    expect(await purgeRequestLog(db(), now)).toEqual({ requests: 1, findings: 1 });
    expect((await rows()).map((r) => r['at'])).toEqual(['2026-09-10T00:00:00.000Z']);
    const uas = await db().prepare('SELECT text FROM log_user_agents').all<{ text: string }>();
    expect(uas.results.map((u) => u.text)).toEqual(['Kept/1']);
    const nets = await db().prepare('SELECT asn FROM log_networks').all<{ asn: number }>();
    expect(nets.results.map((n) => n.asn)).toEqual([2]);
    expect((await requestLogSize(db())).rows).toBe(1);
  });
});

describe('junk summarised, not logged one by one (D-135)', () => {
  const t0 = Date.parse('2026-12-03T11:20:00Z');

  it(`a 404 burst: the first ${NOT_FOUND_ROWS_PER_MINUTE} a minute are rows, the rest one summary; no finding`, async () => {
    const summary = limiter(1);
    const b = { db: db(), allowance: limiter(1000), summary };
    for (let i = 0; i < 25; i++) {
      await logRequest(
        b,
        visit(`/item/gone-${i}`),
        { worker: 'public', status: 404 },
        new Date(t0 + i),
      );
    }
    let all = await rows();
    expect(all.filter((r) => r['rule'] === '')).toHaveLength(NOT_FOUND_ROWS_PER_MINUTE);
    const summaries = all.filter((r) => r['rule'] === NOT_FOUND_SUMMARY_RULE);
    expect(summaries.map((r) => r['count'])).toEqual([1]);
    expect(summaries[0]?.['path']).toBe(`/item/gone-${NOT_FOUND_ROWS_PER_MINUTE}`);
    // The next minute: 10 more rows, then the next summary carries the 14 counted in between.
    summary.limit.mockResolvedValueOnce({ success: true });
    for (let i = 0; i < 11; i++) {
      await logRequest(
        b,
        visit(`/item/later-${i}`),
        { worker: 'public', status: 404 },
        new Date(t0 + 60_000 + i),
      );
    }
    all = await rows();
    expect(all.filter((r) => r['rule'] === '')).toHaveLength(2 * NOT_FOUND_ROWS_PER_MINUTE);
    expect(all.filter((r) => r['rule'] === NOT_FOUND_SUMMARY_RULE).map((r) => r['count'])).toEqual([
      1, 15,
    ]);
    expect(await runDetections(db(), env.DB, new Date('2026-12-03T12:10:00Z'))).toBe(0);
  });

  it('other answers and other visitors are not held back by one visitor’s 404s', async () => {
    const b = bindings();
    const when = new Date(t0);
    for (let i = 0; i < 15; i++) {
      await logRequest(b, visit(`/item/gone-${i}`), { worker: 'public', status: 404 }, when);
    }
    await logRequest(b, visit('/item/real'), { worker: 'public', status: 200 }, when);
    await logRequest(
      b,
      visit('/item/gone', { ip: '192.0.2.9' }),
      { worker: 'public', status: 404 },
      when,
    );
    const all = await rows();
    expect(all.filter((r) => r['rule'] === '').map((r) => r['path'])).toContain('/item/real');
    expect(all.filter((r) => r['rule'] === '').map((r) => r['path'])).toContain('/item/gone');
  });

  it('attack-path 404s and refusals: no rows one by one, one probe_summary a minute; no finding', async () => {
    const summary = limiter(1);
    const b = { db: db(), allowance: limiter(1000), summary };
    const paths = [
      '/wp-login.php',
      '/.env',
      '/.git/config',
      '/phpmyadmin/',
      '/x/shell.php',
      '/ADMIN',
    ];
    for (let i = 0; i < 30; i++) {
      await logRequest(
        b,
        visit(paths[i % paths.length] ?? '/.env'),
        { worker: 'public', status: i % 5 === 0 ? 403 : 404 },
        new Date(t0 + i),
      );
    }
    let all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]?.['rule']).toBe(PROBE_SUMMARY_RULE);
    expect(all[0]?.['count']).toBe(1);
    expect(all[0]?.['path']).toBe('/wp-login.php');
    // The next minute's summary carries the 29 counted in between, plus its own.
    summary.limit.mockResolvedValueOnce({ success: true });
    await logRequest(b, visit('/.env'), { worker: 'public', status: 404 }, new Date(t0 + 60_000));
    all = await rows();
    expect(all.map((r) => r['count'])).toEqual([1, 30]);
    expect(all.some((r) => r['rule'] === 'probe')).toBe(false);
    expect(await runDetections(db(), env.DB, new Date('2026-12-03T12:10:00Z'))).toBe(0);
  });

  it('the public pipeline summarises an attack path the app answers 404', async () => {
    const handler = createPublicPipeline(async () => new Response('no', { status: 404 }), {
      requestLog: () => bindings(),
    });
    const ctx = createExecutionContext();
    await handler(visit('/.git/HEAD'), publicEnv(), ctx);
    await waitOnExecutionContext(ctx);
    const all = await rows();
    expect(all.map((r) => [r['path'], r['status'], r['rule'], r['count']])).toEqual([
      ['/.git/HEAD', 404, PROBE_SUMMARY_RULE, 1],
    ]);
  });

  it('a rule that already refused it is kept; the admin’s own paths are never marked', async () => {
    const b = bindings();
    await logRequest(b, visit('/.env'), { worker: 'public', status: 429, rule: 'limit:search' });
    await logRequest(b, visit('/admin/backups'), { worker: 'admin', status: 200 });
    await logRequest(b, visit('/login'), { worker: 'admin', status: 404 });
    expect((await rows()).map((r) => r['rule'])).toEqual(['limit:search', '', '']);
  });
});

describe('an attack path answered (D-135)', () => {
  const at = new Date('2026-12-03T11:20:00Z');
  const now = new Date('2026-12-03T12:10:00Z');

  it('200 and 304: own rows past the allowance, one finding, emailed at once', async () => {
    // No allowance and no summaries left: everything else would be dropped.
    const b = { db: db(), allowance: limiter(0), summary: limiter(0) };
    await logRequest(b, visit('/.env'), { worker: 'public', status: 200 }, at);
    await logRequest(b, visit('/.git/config'), { worker: 'public', status: 304 }, at);
    await logRequest(b, visit('/'), { worker: 'public', status: 200 }, at);
    const all = await rows();
    expect(all.map((r) => [r['path'], r['status'], r['rule']])).toEqual([
      ['/.env', 200, PROBE_ANSWERED_RULE],
      ['/.git/config', 304, PROBE_ANSWERED_RULE],
    ]);
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await runDetections(db(), env.DB, now, alert)).toBe(1);
    expect(alert).toHaveBeenCalledOnce();
    expect(alert.mock.calls[0]?.[0]).toBe('Attack path answered');
    const text = alert.mock.calls[0]?.[1] ?? '';
    expect(text).toMatch(/\/\.env|\/\.git\/config/);
    expect(text).not.toContain('203.0.113.7');
    const [f] = await listFindings(db());
    expect(f?.kind).toBe('probe_answered');
    expect(f?.count).toBe(2);
    expect(f?.notifiedAt).not.toBeNull();
    // Already emailed: not again in the digest, nor on a rerun.
    expect(await sendDigest(db(), alert, now)).toBe(0);
    expect(await runDetections(db(), env.DB, now, alert)).toBe(0);
    expect(alert).toHaveBeenCalledOnce();
  });

  it('a failed email is tried again the next hour, and the digest carries it meanwhile', async () => {
    await logRequest(bindings(), visit('/.aws/credentials'), { worker: 'public', status: 200 }, at);
    const failing = vi.fn<AlertSender>(async () => false);
    await runDetections(db(), env.DB, now, failing);
    expect(failing).toHaveBeenCalledOnce();
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await runDetections(db(), env.DB, new Date(now.getTime() + 3_600_000), alert)).toBe(0);
    expect(alert).toHaveBeenCalledOnce();
    expect(alert.mock.calls[0]?.[0]).toBe('Attack path answered');
    expect(await sendDigest(db(), alert, now)).toBe(0);

    // Or, if the next hour's email failed too, the digest.
    await db().prepare('UPDATE log_findings SET notified_at = NULL').run();
    expect(await sendDigest(db(), alert, now)).toBe(1);
  });

  it('many at once: one email', async () => {
    const answered = Array.from({ length: 12 }, (_, i) =>
      row(at.toISOString(), {
        ip: `192.0.2.${100 + i}`,
        visitor: `192.0.2.${100 + i}`,
        path: '/.env',
        rule: PROBE_ANSWERED_RULE,
      }),
    );
    await writeRows(db(), answered);
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await runDetections(db(), env.DB, now, alert)).toBe(12);
    expect(alert).toHaveBeenCalledOnce();
    expect(alert.mock.calls[0]?.[0]).toBe('Attack paths answered (12)');
    expect(alert.mock.calls[0]?.[1]).toContain('and 2 more');
  });
});

describe('verified crawlers (D-135)', () => {
  const at = '2026-12-03T11:20:00.000Z';
  const now = new Date('2026-12-03T12:10:00Z');
  const crawler = { ip: '66.249.66.1', visitor: '66.249.66.1', bot: 'Search Engine Crawler' };

  it('the bot column comes from Cloudflare’s verified-bot category only', async () => {
    await logRequest(bindings(), visit('/', { bot: 'Search Engine Crawler' }), {
      worker: 'public',
      status: 200,
    });
    await logRequest(bindings(), visit('/', { ua: 'Googlebot/2.1', ip: '192.0.2.5' }), {
      worker: 'public',
      status: 200,
    });
    expect((await rows()).map((r) => r['bot'])).toEqual(['Search Engine Crawler', '']);
  });

  it('past the bulk and heavy-use thresholds: no finding; an answered attack path: a finding', async () => {
    const bulk = Array.from({ length: DETECTION_LIMITS.mediaFiles + 10 }, (_, i) =>
      row(at, { ...crawler, path: `/media/k${i}` }),
    );
    const heavy = [
      row(at, { ...crawler, rule: OVERFLOW_RULE, count: 900 }),
      row(at, { ...crawler, count: DETECTION_LIMITS.requests + 1 }),
    ];
    const all = [...bulk, ...heavy];
    for (let i = 0; i < all.length; i += 100) await writeRows(db(), all.slice(i, i + 100));
    expect(await runDetections(db(), env.DB, now)).toBe(0);
    await writeRows(db(), [row(at, { ...crawler, path: '/.env', rule: PROBE_ANSWERED_RULE })]);
    expect(await runDetections(db(), env.DB, now)).toBe(1);
    const found = await listFindings(db());
    expect(found.map((f) => `${f.kind} ${f.visitor}`)).toEqual(['probe_answered 66.249.66.1']);
  });

  it('a visitor merely claiming to be a crawler is an ordinary visitor', async () => {
    await writeRows(db(), [
      row(at, {
        ip: '192.0.2.90',
        visitor: '192.0.2.90',
        userAgent: 'Googlebot/2.1',
        rule: OVERFLOW_RULE,
        count: 900,
      }),
    ]);
    expect(await runDetections(db(), env.DB, now)).toBe(1);
  });
});

describe('the attack-path list', () => {
  it('matches case-insensitively, as a prefix or (for %) anywhere', () => {
    for (const p of [
      '/.ENV',
      '/.env.local',
      '/wp-admin/',
      '/index.php/x',
      '/a/b.php',
      '/old.bak',
      '/Admin',
    ]) {
      expect(isProbePath(p), p).toBe(true);
    }
    for (const p of [
      '/',
      '/item/php-books',
      '/items',
      '/media/abc',
      '/category/wordpress-x',
      '/feed',
    ]) {
      expect(isProbePath(p), p).toBe(false);
    }
  });

  it('route guard: none of the public site’s real routes matches', () => {
    // Every page file of the public site, so a new route is checked too.
    const files = Object.keys(import.meta.glob('../../../apps/public/src/pages/**/*.{astro,ts}'));
    expect(files.length).toBeGreaterThan(20);
    const samples: Record<string, string> = {
      slug: 'a-real-item-2',
      n: '3',
      key: 'm'.repeat(26),
      code: 'abc123',
    };
    const routes = files.map((f) => {
      const route = f
        .replace(/^.*\/src\/pages/, '')
        .replace(/\.(astro|ts)$/, '')
        .replace(/\/index$/, '/')
        .replace(/\[(\w+)\]/g, (_, name: string) => samples[name] ?? 'x');
      return route === '' ? '/' : route;
    });
    expect(routes).toContain('/item/a-real-item-2');
    const named = [
      '/',
      '/items',
      '/item/a-real-item-2',
      '/item/a-real-item-2/photo/3',
      '/category/meteorites',
      '/feed',
      '/slideshow',
      '/search',
      '/embed/item/a-real-item-2',
      '/embed/category/meteorites',
      `/media/${'m'.repeat(26)}`,
      '/contact',
      '/about',
      '/privacy',
      '/using-photos',
      '/sitemap.xml',
      '/robots.txt',
      '/.well-known/security.txt',
      '/collections',
      '/shuffle',
      '/like',
      '/beacon',
      '/try-again-later',
    ];
    const matching = [...routes, ...named].filter((r) => isProbePath(r));
    expect(matching).toEqual([]);
    // /admin and /login are on the list: the public host serves neither.
    expect(PROBE_PATTERNS).toContain('/admin');
  });

  it('R-11: the hourly query binds a handful of parameters, far under D1’s 100', () => {
    const q = hourCountsQuery('2026-12-03T11:00:00.000Z', '2026-12-03T12:00:00.000Z');
    expect(q.binds.length).toBeLessThanOrEqual(10);
    expect((q.sql.match(/\?/g) ?? []).length).toBe(q.binds.length);
  });
});

describe('findings of kinds no longer made (D-135)', () => {
  it('old scanning and enumeration findings still show in words, on the page and in the digest', async () => {
    await db()
      .prepare(
        `INSERT INTO log_findings (id, at, kind, dedupe_key, visitor, ip, country, since, until, count, detail)
         VALUES ('01JOLDSCAN0000000000000001', '2026-12-01T10:00:00.000Z', 'scanning', 'v|1', '192.0.2.1',
                 '192.0.2.1', 'NL', '2026-12-01T09:00:00.000Z', '2026-12-01T10:00:00.000Z', 40, '40 not-found'),
                ('01JOLDENUM0000000000000001', '2026-12-01T10:00:00.000Z', 'enumeration', 'v|1', '192.0.2.1',
                 '192.0.2.1', 'NL', '2026-12-01T09:00:00.000Z', '2026-12-01T10:00:00.000Z', 25, '25 missing')`,
      )
      .run();
    const found = await listFindings(db());
    expect(found.map((f) => FINDING_WORDS[f.kind as keyof typeof FINDING_WORDS]).sort()).toEqual([
      'Scanning',
      'Trying hidden or missing items',
    ]);
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await sendDigest(db(), alert, new Date('2026-12-03T12:10:00Z'))).toBe(2);
    const text = alert.mock.calls[0]?.[1] ?? '';
    expect(text).toContain('Scanning: 1');
    expect(text).toContain('Trying hidden or missing items: 1');
  });

  it('summary rows read in plain words on the Security page', () => {
    expect(requestRuleWords('', 1)).toBe('');
    expect(requestRuleWords(PROBE_SUMMARY_RULE, 30)).toBe(
      'summary of 30 attack-path requests, e.g. this one',
    );
    expect(requestRuleWords(NOT_FOUND_SUMMARY_RULE, 15)).toBe(
      'summary of 15 more not-found, e.g. this one',
    );
    expect(requestRuleWords(OVERFLOW_RULE, 900)).toBe('summary of 900 past the logging allowance');
    expect(requestRuleWords(PROBE_ANSWERED_RULE, 1)).toBe('attack path answered');
    expect(requestRuleWords('limit:search', 1)).toBe('limit:search');
  });
});
