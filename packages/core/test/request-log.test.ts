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
  checkAdminPlace,
  checkLogSize,
  createAdminPipeline,
  forgetNoAccess,
  forgetSeenPlaces,
  listFindings,
  noteAdminWithoutAccess,
  purgeRequestLog,
  recentHours,
  requestLogSize,
  runDetections,
  sendDigest,
  visitorRequests,
  type AlertSender,
} from '../src/admin/index.ts';
import { createPublicPipeline } from '../src/public/index.ts';
import {
  OVERFLOW_RULE,
  RULE_HEADER,
  logRequest,
  requestRow,
  resetOverflowCounts,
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
    value: { country: opts.country ?? 'US', asn: opts.asn ?? 64500, asOrganization: 'Example Net' },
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
    await writeRows(
      db(),
      ['/.env', '/.git/config', '/wp-login.php'].map((path) =>
        row('2026-12-03T11:20:00.000Z', {
          path,
          status: 404,
          ip: '192.0.2.77',
          visitor: '192.0.2.77',
        }),
      ),
    );
    await runDetections(db(), env.DB, new Date('2026-12-03T12:10:00Z'));
    await sendDigest(db(), alert, new Date('2026-12-03T12:10:00Z'));
    expect(alert).toHaveBeenCalledTimes(3);
    for (const [, text] of alert.mock.calls) {
      expect(text).not.toContain(owner.ip);
      expect(text).not.toContain('192.0.2.77');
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

  it('finds scanning, enumeration, bulk downloading and floods, once each', async () => {
    const scan = ['/wp-login.php', '/.env', '/.git/config'].map((path) =>
      row(at, { path, status: 404 }),
    );
    const enumerate = Array.from({ length: DETECTION_LIMITS.missingItems }, (_, i) =>
      row(at, { ip: '192.0.2.20', visitor: '192.0.2.20', path: `/item/guess-${i}`, status: 404 }),
    );
    const bulk = Array.from({ length: DETECTION_LIMITS.mediaFiles }, (_, i) =>
      row(at, { ip: '192.0.2.30', visitor: '192.0.2.30', path: `/media/k${i}.webp` }),
    );
    const flood = [
      row(at, { ip: '192.0.2.40', visitor: '192.0.2.40', rule: OVERFLOW_RULE, count: 900 }),
    ];
    const normal = Array.from({ length: 50 }, (_, i) =>
      row(at, { ip: '192.0.2.50', visitor: '192.0.2.50', path: `/item/real-${i}` }),
    );
    // An old scan, outside the three hours: not looked at.
    const old = ['/wp-admin', '/.env', '/.git'].map((path) =>
      row('2026-12-02T01:00:00.000Z', {
        ip: '192.0.2.60',
        visitor: '192.0.2.60',
        path,
        status: 404,
      }),
    );
    for (let i = 0; i < 600; i += 100) {
      // D1 batches are capped; write in parts.
      await writeRows(
        db(),
        [...scan, ...enumerate, ...bulk, ...flood, ...normal, ...old].slice(i, i + 100),
      );
    }
    expect(await runDetections(db(), env.DB, now)).toBe(4);
    const kinds = (await listFindings(db())).map((f) => `${f.kind} ${f.visitor}`).sort();
    expect(kinds).toEqual([
      'bulk_media 192.0.2.30',
      'enumeration 192.0.2.20',
      'flood 192.0.2.40',
      'scanning 198.51.100.9',
    ]);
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
    await writeRows(
      db(),
      ['/wp-login.php/http://evil.example/x', '/.env', '/.git/config'].map((path) =>
        row('2026-12-03T11:20:00.000Z', { path, status: 404 }),
      ),
    );
    await runDetections(db(), env.DB, now);
    const failing = vi.fn<AlertSender>(async () => false);
    expect(await sendDigest(db(), failing, now)).toBe(0);
    const alert = vi.fn<AlertSender>(async () => true);
    expect(await sendDigest(db(), alert, now)).toBe(1);
    expect(alert.mock.calls[0]?.[0]).toBe('Security log: 1 new finding');
    const text = alert.mock.calls[0]?.[1] ?? '';
    expect(text).toContain('Scanning: 1');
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
