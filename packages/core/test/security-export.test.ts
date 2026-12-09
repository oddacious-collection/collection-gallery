/**
 * The security log's CSV download (owner decision 2026-12-09, amending D-98
 * and D-118 (1)): the range rules, same-origin only, recorded as a finding
 * before any byte, no-store, the file name and first line naming the range
 * and the IP addresses, RFC 4180 quoting and formula protection, paging and
 * the row ceiling, and a last line that says how the file ended.
 */
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EXPORT_MAX_DAYS,
  FINDING_COLUMNS,
  REQUEST_COLUMNS,
  addFinding,
  createAdminPipeline,
  csvLines,
  exportFileName,
  listFindings,
  parseExportQuery,
  securityLogExport,
  sendDigest,
} from '../src/admin/index.ts';
import { readCsv } from '../src/import/csv.ts';
import { writeRows, type RequestRow } from '../src/seclog.ts';
import { ADMIN_ORIGIN, adminEnv, createIssuer, type TestIssuer } from './helpers.ts';

const db = () => env.SECLOG;
const NOW = new Date('2026-12-09T15:30:00.000Z');

function row(at: string, over: Partial<RequestRow> = {}): RequestRow {
  return {
    at,
    worker: 'public',
    ip: '198.51.100.9',
    visitor: '198.51.100.9',
    country: 'NL',
    asn: 64501,
    asOrg: 'Example Hosting',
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

function exportRequest(
  query: Record<string, string>,
  opts: { site?: string | null; ip?: string } = {},
): Request {
  const headers = new Headers({ 'cf-connecting-ip': opts.ip ?? '192.0.2.44' });
  const site = opts.site === undefined ? 'same-origin' : opts.site;
  if (site !== null) headers.set('sec-fetch-site', site);
  const request = new Request(
    `${ADMIN_ORIGIN}/api/security/export?${new URLSearchParams(query).toString()}`,
    { headers },
  );
  Object.defineProperty(request, 'cf', { value: { country: 'GB', asn: 64999 } });
  return request;
}

const week = { kind: 'requests', from: '2026-12-03', to: '2026-12-09' };

/** The file as rows (formula protection removed by the reader, so check raw text separately). */
async function download(res: Response): Promise<{ text: string; rows: string[][] }> {
  // `res.text()` would drop the byte-order mark; keep it to check it.
  const text = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(
    await res.arrayBuffer(),
  );
  return { text, rows: readCsv(text) };
}

beforeEach(async () => {
  await db().batch([
    db().prepare('DELETE FROM log_requests'),
    db().prepare('DELETE FROM log_user_agents'),
    db().prepare('DELETE FROM log_networks'),
    db().prepare('DELETE FROM log_findings'),
  ]);
});

describe('the range rules (the same words the page shows)', () => {
  const parse = (q: Record<string, string>) => parseExportQuery(new URLSearchParams(q), NOW);
  const fields = (q: Record<string, string>) => {
    const r = parse(q);
    return r.ok ? [] : r.problems.map((p) => p.field);
  };

  it('accepts a week of requests and a year of findings', () => {
    expect(parse(week)).toEqual({
      ok: true,
      value: { kind: 'requests', from: '2026-12-03', to: '2026-12-09', visitor: undefined },
    });
    expect(parse({ kind: 'findings', from: '2025-12-09', to: '2026-12-09' }).ok).toBe(true);
  });

  it('caps requests at 31 days and findings at 366, saying so', () => {
    expect(EXPORT_MAX_DAYS).toEqual({ requests: 31, findings: 366 });
    expect(parse({ kind: 'requests', from: '2026-11-09', to: '2026-12-09' }).ok).toBe(true);
    const tooLong = parse({ kind: 'requests', from: '2026-11-08', to: '2026-12-09' });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.problems).toEqual([
        {
          field: 'from',
          message:
            'That’s 32 days; one download of requests covers at most 31. Choose a later first day, or download it in parts.',
        },
      ]);
    }
    expect(fields({ kind: 'findings', from: '2025-12-08', to: '2026-12-09' })).toEqual(['from']);
  });

  it('ties every problem to its field', () => {
    expect(fields({})).toEqual(['kind', 'from', 'to']);
    expect(fields({ ...week, kind: 'events' })).toEqual(['kind']);
    expect(fields({ ...week, from: '2026-02-30' })).toEqual(['from']);
    expect(fields({ ...week, to: '12/09/2026' })).toEqual(['to']);
    expect(fields({ ...week, to: '2026-12-10' })).toEqual(['to']);
    expect(fields({ ...week, from: '2026-12-09', to: '2026-12-08' })).toEqual(['from']);
    expect(fields({ ...week, visitor: 'x'.repeat(81) })).toEqual(['visitor']);
  });

  it('reads a single IPv6 address as its /64 visitor', () => {
    const r = parse({ ...week, visitor: '2001:db8:1:2:3:4:5:6' });
    expect(r.ok && r.value.visitor).toBe('2001:0db8:0001:0002::/64');
  });
});

describe('who may download', () => {
  it('only a same-origin request (the Security page): any other site, or none, is refused with the reason', async () => {
    for (const site of ['cross-site', 'same-site', 'none', null]) {
      const res = await securityLogExport(db(), exportRequest(week, { site }), { now: NOW });
      expect(res.status, String(site)).toBe(403);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.text()).toContain('only be downloaded from the admin’s Security page');
    }
    // Refused before anything was recorded.
    expect(await listFindings(db())).toEqual([]);
  });

  it('a bad range makes no file and no record, and says why in plain text', async () => {
    const res = await securityLogExport(
      db(),
      exportRequest({ kind: 'requests', from: '2026-10-01', to: '2026-12-09' }),
      { now: NOW },
    );
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(res.headers.get('content-disposition')).toBeNull();
    expect(await res.text()).toContain('covers at most 31');
    expect(await listFindings(db())).toEqual([]);
  });
});

describe('the download', () => {
  it('is an attachment, never stored, named for the range and the IP addresses', async () => {
    const res = await securityLogExport(db(), exportRequest(week), { now: NOW });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="security-log-requests-2026-12-03-to-2026-12-09-contains-IP-addresses.csv"',
    );
    await res.body?.cancel();
    expect(
      exportFileName({
        kind: 'findings',
        from: '2026-01-01',
        to: '2026-01-31',
        visitor: '1.2.3.4',
      }),
    ).toBe('security-log-findings-2026-01-01-to-2026-01-31-one-visitor-contains-IP-addresses.csv');
  });

  it('starts with a line naming the range and the IP addresses, then the columns, oldest first, with IPs', async () => {
    await writeRows(db(), [
      row('2026-12-05T10:00:00.000Z', { path: '/second' }),
      row('2026-12-04T09:00:00.000Z', {
        path: '/first',
        ip: '203.0.113.5',
        visitor: '203.0.113.5',
      }),
      row('2026-12-02T23:59:59.999Z', { path: '/before-the-range' }),
      row('2026-12-10T00:00:00.000Z', { path: '/after-the-range' }),
    ]);
    const { text, rows } = await download(
      await securityLogExport(db(), exportRequest(week), { now: NOW }),
    );
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text).toContain('\r\n');
    expect(rows[0]?.[0]).toBe(
      'Security log: requests from 2026-12-03 to 2026-12-09 (UTC, whole days). Made 2026-12-09 15:30 UTC. CONTAINS IP ADDRESSES (personal data): keep it out of synced and shared folders, and delete it when the investigation is done.',
    );
    expect(rows[1]).toEqual([...REQUEST_COLUMNS]);
    expect(rows.slice(2, -1).map((r) => r[9])).toEqual(['/first', '/second']);
    expect(rows[2]?.[2]).toBe('203.0.113.5');
    expect(rows[2]?.[6]).toBe('Example Hosting');
    expect(rows[2]?.[14]).toBe('TestBrowser/1.0');
    expect(rows.at(-1)).toEqual(['End of file: 2 rows, complete.']);
    expect(text).not.toContain('the-range');
  });

  it('one visitor only, when asked', async () => {
    await writeRows(db(), [
      row('2026-12-05T10:00:00.000Z', { path: '/theirs' }),
      row('2026-12-05T11:00:00.000Z', {
        path: '/someone-else',
        ip: '203.0.113.5',
        visitor: '203.0.113.5',
      }),
    ]);
    const { rows } = await download(
      await securityLogExport(db(), exportRequest({ ...week, visitor: '198.51.100.9' }), {
        now: NOW,
      }),
    );
    expect(rows[0]?.[0]).toContain('visitor 198.51.100.9 only');
    expect(rows.slice(2, -1).map((r) => r[9])).toEqual(['/theirs']);
  });

  it('protects cells a spreadsheet would run, and quotes per RFC 4180', async () => {
    const nasty = [
      '=HYPERLINK("http://evil.example","x")',
      '+1+1',
      '-2+3',
      '@SUM(A1)',
      '\tcmd',
      '\rcmd',
      '＝1+1',
    ];
    await writeRows(
      db(),
      nasty.map((ua, i) =>
        row(`2026-12-05T10:00:0${i}.000Z`, { userAgent: ua, path: `/p,"${i}"\nline` }),
      ),
    );
    const { text, rows } = await download(
      await securityLogExport(db(), exportRequest(week), { now: NOW }),
    );
    // Raw text: each dangerous browser string is quoted or not as needed, and starts with '.
    expect(text).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")"`);
    expect(text).toContain(",'+1+1,");
    expect(text).toContain(",'-2+3,");
    expect(text).toContain(",'@SUM(A1),");
    expect(text).toContain(",'\tcmd,");
    expect(text).toContain(`,"'\rcmd",`);
    expect(text).toContain(",'＝1+1,");
    // Commas, quotes and line breaks inside a cell survive a reader exactly.
    const data = rows.slice(2, -1);
    expect(data.map((r) => r[9])).toEqual(nasty.map((_, i) => `/p,"${i}"\nline`));
    expect(data.map((r) => r[14])).toEqual(nasty);
    // Every data row has every column.
    for (const r of data) expect(r).toHaveLength(REQUEST_COLUMNS.length);
  });

  it('reads in pages and stops at the ceiling with a line saying where', async () => {
    await writeRows(
      db(),
      Array.from({ length: 7 }, (_, i) =>
        row(`2026-12-05T10:00:0${i}.000Z`, { path: `/n${i}`, userAgent: '' }),
      ),
    );
    const paged = await download(
      await securityLogExport(db(), exportRequest(week), { now: NOW, pageRows: 2 }),
    );
    expect(paged.rows.slice(2, -1).map((r) => r[9])).toEqual(
      Array.from({ length: 7 }, (_, i) => `/n${i}`),
    );
    expect(paged.rows.at(-1)).toEqual(['End of file: 7 rows, complete.']);

    const capped = await download(
      await securityLogExport(db(), exportRequest(week), { now: NOW, pageRows: 2, maxRows: 5 }),
    );
    expect(capped.rows.slice(2, -1)).toHaveLength(5);
    expect(capped.rows.at(-1)?.[0]).toBe(
      'Stopped at the limit of 5 rows per download; the last row is from 2026-12-05T10:00:04.000Z. Download again starting that day for the rest.',
    );

    // Exactly at the ceiling is complete, not "stopped".
    const exact = await download(
      await securityLogExport(db(), exportRequest(week), { now: NOW, pageRows: 3, maxRows: 7 }),
    );
    expect(exact.rows.at(-1)).toEqual(['End of file: 7 rows, complete.']);
  });

  it('rows with the same second keep going across pages (time, then id)', async () => {
    await writeRows(
      db(),
      Array.from({ length: 5 }, (_, i) => row('2026-12-05T10:00:00.000Z', { path: `/same${i}` })),
    );
    const { rows } = await download(
      await securityLogExport(db(), exportRequest(week), { now: NOW, pageRows: 2 }),
    );
    expect(rows.slice(2, -1).map((r) => r[9])).toEqual(
      Array.from({ length: 5 }, (_, i) => `/same${i}`),
    );
  });

  it('findings, with their IP addresses and meanings', async () => {
    await addFinding(
      db(),
      {
        kind: 'bulk_media',
        dedupeKey: 'k1',
        visitor: '198.51.100.9',
        ip: '198.51.100.9',
        country: 'NL',
        asn: 64501,
        since: '2026-12-05T10:00:00.000Z',
        until: '2026-12-05T11:00:00.000Z',
        count: 600,
        detail: '-600 different media files in an hour',
      },
      new Date('2026-12-05T11:47:00.000Z'),
    );
    const { text, rows } = await download(
      await securityLogExport(
        db(),
        exportRequest({ kind: 'findings', from: '2026-12-01', to: '2026-12-09' }),
        { now: NOW },
      ),
    );
    expect(rows[1]).toEqual([...FINDING_COLUMNS]);
    // The download's own finding is made now, after the 5th: in range too.
    const data = rows.slice(2, -1);
    expect(data.map((r) => r[1])).toEqual(['bulk_media', 'log_exported']);
    expect(data[0]?.[2]).toBe('Bulk downloading');
    expect(data[0]?.[6]).toBe('198.51.100.9');
    expect(text).toContain(",'-600 different media files in an hour,");
  });
});

describe('each download is recorded', () => {
  it('as a finding before the file, with where it came from (on the Security page only), and the row count after', async () => {
    await writeRows(db(), [row('2026-12-05T10:00:00.000Z')]);
    const res = await securityLogExport(
      db(),
      exportRequest({ ...week, visitor: '198.51.100.9' }, { ip: '192.0.2.44' }),
      { now: NOW },
    );
    // Recorded before a byte is read.
    const [before] = await listFindings(db());
    expect(before).toMatchObject({
      kind: 'log_exported',
      visitor: '192.0.2.44',
      ip: '192.0.2.44',
      country: 'GB',
      asn: 64999,
      since: '2026-12-03T00:00:00.000Z',
      until: '2026-12-10T00:00:00.000Z',
      detail:
        'Requests from 2026-12-03 to 2026-12-09 (UTC), one visitor only downloaded as CSV, with IP addresses',
      notifiedAt: null,
    });
    // The visitor asked about is not in the record's words (emails carry the detail).
    expect(before?.detail).not.toContain('198.51.100.9');
    await res.text();
    const [after] = await listFindings(db());
    expect(after?.count).toBe(1);
    expect(after?.detail).toMatch(/\(1 row\)$/);
  });

  it('no record, no file', async () => {
    const broken = {
      prepare: () => {
        throw new Error('database unavailable');
      },
    } as unknown as D1Database;
    const res = await securityLogExport(broken, exportRequest(week), { now: NOW });
    expect(res.status).toBe(503);
    expect(res.headers.get('content-disposition')).toBeNull();
    expect(await res.text()).toContain('couldn’t be recorded');
  });

  it('a database failure mid-file ends it with a line that says it is incomplete', async () => {
    const real = db();
    let reads = 0;
    const flaky = {
      prepare(sql: string) {
        if (sql.includes('FROM log_requests') && ++reads > 1) throw new Error('gone');
        return real.prepare(sql);
      },
    } as unknown as D1Database;
    await writeRows(real, [
      row('2026-12-05T10:00:00.000Z'),
      row('2026-12-05T10:00:01.000Z'),
      row('2026-12-05T10:00:02.000Z'),
    ]);
    const { rows } = await download(
      await securityLogExport(flaky, exportRequest(week), { now: NOW, pageRows: 2 }),
    );
    expect(rows.slice(2, -1)).toHaveLength(2);
    expect(rows.at(-1)?.[0]).toBe(
      'INCOMPLETE: the database stopped answering after 2 rows. Download again.',
    );
    const [finding] = await listFindings(real);
    expect(finding?.detail).toMatch(/\(2 rows, stopped by an error\)$/);
  });

  it('goes out in the daily digest as the admin, with no IP address', async () => {
    await (await securityLogExport(db(), exportRequest(week), { now: NOW })).text();
    const sent: string[] = [];
    await sendDigest(db(), async (_subject, text) => {
      sent.push(text);
      return true;
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Security log downloaded: 1');
    expect(sent[0]).toContain('the admin, from GB, AS64999: Requests from 2026-12-03');
    expect(sent[0]).not.toContain('192.0.2.44');
  });
});

describe('csvLines', () => {
  it('is writeCsv without the byte-order mark, and nothing for no rows', () => {
    expect(csvLines([])).toBe('');
    expect(csvLines([['a', 'b,c'], ['=x']])).toBe('a,"b,c"\r\n\'=x\r\n');
  });
});

describe('behind the admin pipeline (as the admin Worker serves it)', () => {
  let issuer: TestIssuer;
  beforeAll(async () => {
    issuer = await createIssuer();
  });
  const handler = () =>
    createAdminPipeline((req: Request) => securityLogExport(db(), req, { now: NOW }), {
      keys: issuer.keys,
    });

  it('refuses anyone without a valid Access sign-in, before anything is recorded', async () => {
    const res = await handler()(exportRequest(week), adminEnv(), createExecutionContext());
    expect(res.status).toBe(403);
    expect(res.headers.get('content-disposition')).toBeNull();
    expect(await res.text()).not.toContain('Security log');
    expect(await listFindings(db())).toEqual([]);
  });

  it('signed in: the file keeps no-store, gets the security headers, and its CSP is sandboxed', async () => {
    const request = exportRequest(week);
    request.headers.set('Cf-Access-Jwt-Assertion', await issuer.sign());
    const res = await handler()(request, adminEnv(), createExecutionContext());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="security-log-/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toMatch(/; sandbox$/);
    expect(await res.text()).toContain('CONTAINS IP ADDRESSES');
  });
});
