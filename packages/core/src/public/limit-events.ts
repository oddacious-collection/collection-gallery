/**
 * Security events for the escalating limits (D-105, D-98's 12-month tier):
 * a block that starts (or is raised to a higher tier) is recorded with who,
 * which action, which tier and until when, so the owner's rate-limit panel
 * can show who is limited and why. The limiter decides when to record
 * (lowest-tier blocks at most once a minute per visitor and action).
 */
import type { LimitAction } from '../visitor-limit.ts';
import { ulid } from '../ids.ts';
import type { Visitor } from './contact.ts';

/**
 * At most this many notes a day across all visitors (M6 review): someone
 * rotating through many addresses (IPv6 makes that cheap) can't fill the
 * database with notes. Level-1 notes have their own, smaller allowance so a
 * flood of them can't crowd out the longer blocks. Blocks themselves always
 * apply; only the note is skipped.
 */
export const LIMIT_NOTES_PER_DAY = { tier1: 500, higher: 1_000 } as const;

export async function recordLimitBlock(
  d1: D1Database,
  v: Visitor,
  action: LimitAction,
  block: { tier: number; until: number },
  now: Date = new Date(),
): Promise<void> {
  const at = now.toISOString();
  const tier1 = block.tier <= 1;
  await d1
    .prepare(
      `INSERT INTO security_events
         (id, at, kind, result, reason, until, visitor, ip, country, asn, as_org, user_agent, ray_id)
       SELECT ?, ?, ?, 'refused', ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE (SELECT count(*) FROM security_events
              WHERE at >= ? AND kind IN ('search', 'shuffle', 'like') AND result = 'refused'
                AND ${tier1 ? "reason = 'tier1'" : "reason != 'tier1'"}) < ?`,
    )
    .bind(
      ulid(now.getTime()),
      at,
      action,
      `tier${block.tier}`,
      new Date(block.until).toISOString(),
      v.visitor,
      v.ip,
      v.country,
      v.asn,
      v.asOrg,
      v.userAgent,
      v.rayId,
      `${at.slice(0, 10)}T00:00:00.000Z`,
      tier1 ? LIMIT_NOTES_PER_DAY.tier1 : LIMIT_NOTES_PER_DAY.higher,
    )
    .run();
}
