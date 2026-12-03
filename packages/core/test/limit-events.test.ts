import { env } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { securityEvents } from '../src/db/schema.ts';
import { recordLimitBlock } from '../src/public/limit-events.ts';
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
});
