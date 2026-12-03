/**
 * Security events for the escalating limits (D-105, D-98's 12-month tier):
 * a block that starts (or is raised to a higher tier) is recorded with who,
 * which action, which tier and until when, so the owner's rate-limit panel
 * can show who is limited and why. The limiter decides when to record
 * (lowest-tier blocks at most once a minute per visitor and action).
 */
import { drizzle } from 'drizzle-orm/d1';
import { securityEvents } from '../db/schema.ts';
import { ulid } from '../ids.ts';
import type { LimitAction } from '../visitor-limit.ts';
import type { Visitor } from './contact.ts';

export async function recordLimitBlock(
  d1: D1Database,
  v: Visitor,
  action: LimitAction,
  block: { tier: number; until: number },
  now: Date = new Date(),
): Promise<void> {
  await drizzle(d1)
    .insert(securityEvents)
    .values({
      id: ulid(now.getTime()),
      at: now.toISOString(),
      kind: action,
      result: 'refused',
      reason: `tier${block.tier}`,
      until: new Date(block.until).toISOString(),
      visitor: v.visitor,
      ip: v.ip,
      country: v.country,
      asn: v.asn,
      asOrg: v.asOrg,
      userAgent: v.userAgent,
      rayId: v.rayId,
    });
}
