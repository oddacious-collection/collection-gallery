import { env } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { securityEvents } from '../src/db/schema.ts';
import { LIMIT_NOTES_PER_DAY, recordLimitBlock } from '../src/public/limit-events.ts';
import { liftLimit, limitedNow } from '../src/admin/security.ts';
import type { LimitAction } from '../src/visitor-limit.ts';
import { visitorFromRequest } from '../src/public/contact.ts';

describe('security events for the escalating limits (D-105)', () => {
  it('records who, which action, which tier and until when', async () => {
    const request = new Request('https://example.test/search?q=x', {
      headers: {
        'cf-connecting-ip': '2001:db8:aa:bb::7',
        'user-agent': 'TestBrowser/1.0',
        'cf-ray': 'ray-limit-1',
      },
    });
    const who = visitorFromRequest(request);
    const now = new Date('2026-12-02T10:00:00Z');
    const until = now.getTime() + 15 * 60_000;
    await recordLimitBlock(env.DB, who, 'search', { tier: 2, until }, now);
    const [row] = await drizzle(env.DB)
      .select()
      .from(securityEvents)
      .where(eq(securityEvents.rayId, 'ray-limit-1'));
    expect(row).toMatchObject({
      kind: 'search',
      result: 'refused',
      reason: 'tier2',
      until: new Date(until).toISOString(),
      visitor: '2001:0db8:00aa:00bb::/64',
      ip: '2001:db8:aa:bb::7',
      userAgent: 'TestBrowser/1.0',
    });
  });

  it('takes at most a set number of notes a day, keeping room for longer blocks', async () => {
    const day = '2032-01-01';
    const stmt = env.DB.prepare(
      `INSERT INTO security_events (id, at, kind, result, reason, visitor, ip)
       VALUES (?, ?, 'search', 'refused', 'tier1', ?, '192.0.2.1')`,
    );
    await env.DB.batch(
      Array.from({ length: LIMIT_NOTES_PER_DAY.tier1 }, (_, i) =>
        stmt.bind(`cap-${i}`, `${day}T01:00:00.000Z`, `v${i}`),
      ),
    );
    const who = visitorFromRequest(
      new Request('https://example.test/', {
        headers: { 'cf-connecting-ip': '192.0.2.99', 'cf-ray': 'ray-cap' },
      }),
    );
    const now = new Date(`${day}T12:00:00Z`);
    const until = now.getTime() + 60_000;
    await recordLimitBlock(env.DB, who, 'shuffle', { tier: 1, until }, now);
    await recordLimitBlock(env.DB, who, 'shuffle', { tier: 2, until }, now);
    const rows = await drizzle(env.DB)
      .select({ reason: securityEvents.reason })
      .from(securityEvents)
      .where(eq(securityEvents.rayId, 'ray-cap'));
    expect(rows.map((r) => r.reason)).toEqual(['tier2']);
    // The next day starts afresh.
    const next = new Date('2032-01-02T00:00:01Z');
    await recordLimitBlock(env.DB, who, 'shuffle', { tier: 1, until: next.getTime() + 1 }, next);
    expect(
      (
        await drizzle(env.DB)
          .select()
          .from(securityEvents)
          .where(eq(securityEvents.rayId, 'ray-cap'))
      ).length,
    ).toBe(2);
  });

  it('the table takes every limit kind (migration 0017) and nothing else', async () => {
    const who = visitorFromRequest(
      new Request('https://example.test/', { headers: { 'cf-connecting-ip': '192.0.2.50' } }),
    );
    for (const action of ['search', 'shuffle', 'like'] as const)
      await recordLimitBlock(env.DB, who, action, { tier: 1, until: Date.now() + 1_000 });
    await expect(
      env.DB.prepare(
        "INSERT INTO security_events (id, at, kind, result, visitor, ip) VALUES ('x', 'now', 'other', 'refused', 'v', 'i')",
      ).run(),
    ).rejects.toThrow();
  });

  it('the rate-limit panel shows who, which limit, which level and until when (D-103, D-105)', async () => {
    const who = visitorFromRequest(
      new Request('https://example.test/', { headers: { 'cf-connecting-ip': '192.0.2.70' } }),
    );
    const t0 = new Date('2031-07-07T10:00:00Z');
    const at = (ms: number) => new Date(t0.getTime() + ms);
    await recordLimitBlock(env.DB, who, 'search', { tier: 1, until: at(30_000).getTime() }, t0);
    await recordLimitBlock(env.DB, who, 'shuffle', { tier: 2, until: at(600_000).getTime() }, t0);
    // A later, longer block on the same limit is the one shown.
    await recordLimitBlock(
      env.DB,
      who,
      'search',
      { tier: 3, until: at(24 * 3600_000 + 5_000).getTime() },
      at(5_000),
    );

    const mine = (rows: Awaited<ReturnType<typeof limitedNow>>) =>
      rows.filter((l) => l.visitor === '192.0.2.70');
    const now = mine(await limitedNow(env.DB, at(10_000)));
    expect(now.map((l) => [l.limit, l.tier, l.canLift])).toEqual([
      ['search', 3, true],
      ['shuffle', 2, true],
    ]);
    expect(now[0]?.until).toBe(at(24 * 3600_000 + 5_000).toISOString());
    expect(now[0]?.why).toContain('more than 300 in an hour, blocked for a day');
    expect(now[1]?.why).toContain('level 2 of 3');
    // The 10-minute Surprise me block has ended by then; the day-long search block hasn't.
    expect(mine(await limitedNow(env.DB, at(700_000))).map((l) => l.limit)).toEqual(['search']);
    expect(mine(await limitedNow(env.DB, at(24 * 3600_000 + 6_000)))).toEqual([]);
  });

  it("Lift limit asks the visitor's limiter to forget that action, then records it", async () => {
    const who = visitorFromRequest(
      new Request('https://example.test/', { headers: { 'cf-connecting-ip': '2001:db8:77::1' } }),
    );
    const t0 = new Date();
    const until = t0.getTime() + 3600_000;
    await recordLimitBlock(env.DB, who, 'like', { tier: 3, until }, t0);
    await recordLimitBlock(env.DB, who, 'search', { tier: 2, until }, t0);
    const mine = async (ms: number) =>
      (await limitedNow(env.DB, new Date(t0.getTime() + ms))).filter(
        (l) => l.visitor === who.visitor,
      );
    const like = (await mine(1_000)).find((l) => l.limit === 'like');
    expect(like).toBeTruthy();

    // The limiter can't be reached: nothing is recorded, the limit stays.
    const broken = () => ({
      lift: async () => {
        throw new Error('down');
      },
    });
    await expect(
      liftLimit(env.DB, like?.eventId ?? '', 'owner@example.com', { limiter: broken }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(liftLimit(env.DB, like?.eventId ?? '', 'owner@example.com')).rejects.toMatchObject(
      {
        code: 'conflict',
      },
    );
    expect((await mine(2_000)).map((l) => l.limit).sort()).toEqual(['like', 'search']);

    const asked: Array<[string, LimitAction]> = [];
    const limiter = (visitor: string) => ({
      lift: async (action: LimitAction) => {
        asked.push([visitor, action]);
      },
    });
    const result = await liftLimit(env.DB, like?.eventId ?? '', 'owner@example.com', {
      limiter,
      now: new Date(t0.getTime() + 3_000),
    });
    expect(result).toEqual({ visitor: who.visitor, limit: 'like' });
    expect(asked).toEqual([[who.visitor, 'like']]);
    // Only likes were lifted: the search block stays.
    expect((await mine(4_000)).map((l) => l.limit)).toEqual(['search']);
    const lifted = await env.DB.prepare(
      "SELECT kind, actor FROM security_events WHERE visitor = ? AND result = 'lifted'",
    )
      .bind(who.visitor)
      .all();
    expect(lifted.results).toEqual([{ kind: 'like', actor: 'owner@example.com' }]);
  });
});
