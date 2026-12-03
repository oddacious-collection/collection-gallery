/**
 * The admin's Security page (D-98, D-103): who tried the contact form and
 * what happened, who is rate-limited right now (until when, and why), and
 * lifting a limit. Holds IP addresses: admin-only, never public, deleted
 * after SECURITY_RETENTION_DAYS by the daily job, never exported.
 *
 * Visitors' name and email are as they typed them: shown as plain text only
 * (Astro escapes them), never as links or HTML (INV-5).
 *
 * Only the admin Worker may import this module.
 */
import { and, asc, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { SECURITY_RETENTION_DAYS, WINDOW_MS, standingFrom, waitAfter } from '../contact-backoff.ts';
import { securityEvents } from '../db/schema.ts';
import { ULID_PATTERN, ulid } from '../ids.ts';
import { DomainError } from './domain-error.ts';

export { SECURITY_RETENTION_DAYS };

export type SecurityEvent = typeof securityEvents.$inferSelect;

/** Recent events, newest first; one visitor's only when `visitor` is given. */
export async function listSecurityEvents(
  d1: D1Database,
  opts: { visitor?: string | undefined; limit?: number } = {},
): Promise<SecurityEvent[]> {
  const db = drizzle(d1);
  return db
    .select()
    .from(securityEvents)
    .where(opts.visitor ? eq(securityEvents.visitor, opts.visitor) : undefined)
    .orderBy(desc(securityEvents.at), desc(securityEvents.id))
    .limit(Math.min(Math.max(opts.limit ?? 200, 1), 1000));
}

export interface LimitedVisitor {
  visitor: string;
  /** When they may send again. */
  until: string;
  /** Why, in plain words. */
  why: string;
  /** Messages counted towards the back-off (0 for a burst). */
  sent: number;
  /** From their latest event: what they typed and where from. */
  name: string;
  email: string;
  country: string;
  asOrg: string;
  /** Their latest event, for Lift limit. */
  eventId: string;
}

const minutes = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} minute${m === 1 ? '' : 's'}` : `${Math.round(m / 60)} hours`;
};

/**
 * Everyone rate-limited right now (D-103): by the back-off (their messages
 * in the last 24 hours), or by the per-minute burst limit (a burst refusal in
 * the last minute). Soonest-ending last, so the longest limits come first.
 */
export async function limitedNow(
  d1: D1Database,
  now: Date = new Date(),
): Promise<LimitedVisitor[]> {
  const db = drizzle(d1);
  const since = new Date(now.getTime() - WINDOW_MS).toISOString();
  const rows = await db
    .select()
    .from(securityEvents)
    .where(and(eq(securityEvents.kind, 'contact'), gte(securityEvents.at, since)))
    .orderBy(asc(securityEvents.at), asc(securityEvents.id));
  const byVisitor = new Map<string, SecurityEvent[]>();
  for (const r of rows) byVisitor.set(r.visitor, [...(byVisitor.get(r.visitor) ?? []), r]);

  const out: LimitedVisitor[] = [];
  const minuteAgo = now.getTime() - 60_000;
  for (const [visitor, events] of byVisitor) {
    const latest = events[events.length - 1];
    if (!latest) continue;
    const typed = [...events].reverse().find((e) => e.name || e.email) ?? latest;
    const base = {
      visitor,
      name: typed.name,
      email: typed.email,
      country: latest.country,
      asOrg: latest.asOrg,
      eventId: latest.id,
    };
    const standing = standingFrom(events, now);
    if (standing.until) {
      out.push({
        ...base,
        until: standing.until,
        sent: standing.sent,
        why: `${standing.sent} messages in 24 hours: each one waits twice as long (now ${minutes(waitAfter(standing.sent))})`,
      });
      continue;
    }
    // The burst limit: Cloudflare's own per-minute count, which can't be
    // lifted from here; it ends within a minute of the last refusal.
    const lifted = events.filter((e) => e.result === 'lifted').at(-1);
    const burst = events
      .filter((e) => e.reason === 'burst' && Date.parse(e.at) > minuteAgo)
      .filter((e) => !lifted || e.at > lifted.at)
      .at(-1);
    if (burst) {
      out.push({
        ...base,
        until: new Date(Date.parse(burst.at) + 60_000).toISOString(),
        sent: 0,
        why: 'Too many tries at once (more than 2 in a minute)',
      });
    }
  }
  return out.sort((a, b) => b.until.localeCompare(a.until));
}

/**
 * Lifts a visitor's back-off (D-103): records a `lifted` event, which
 * restarts their count. `eventId` is any of their events. Cloudflare's
 * per-minute burst count can't be lifted; it ends by itself.
 */
export async function liftLimit(
  d1: D1Database,
  eventId: string,
  actor: string,
  now: Date = new Date(),
): Promise<{ visitor: string }> {
  if (!ULID_PATTERN.test(eventId)) throw new DomainError('not_found');
  const db = drizzle(d1);
  const [e] = await db.select().from(securityEvents).where(eq(securityEvents.id, eventId)).limit(1);
  if (!e) throw new DomainError('not_found');
  await db.insert(securityEvents).values({
    id: ulid(now.getTime()),
    at: now.toISOString(),
    kind: e.kind,
    result: 'lifted',
    reason: 'owner',
    visitor: e.visitor,
    ip: e.ip,
    country: e.country,
    asn: e.asn,
    asOrg: e.asOrg,
    actor,
  });
  return { visitor: e.visitor };
}

/** The daily job: events older than SECURITY_RETENTION_DAYS are deleted (D-98). */
export async function purgeOldSecurityEvents(
  d1: D1Database,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - SECURITY_RETENTION_DAYS * 24 * 3600_000).toISOString();
  const db = drizzle(d1);
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(securityEvents)
    .where(lt(securityEvents.at, cutoff));
  if ((row?.n ?? 0) > 0) await db.delete(securityEvents).where(lt(securityEvents.at, cutoff));
  return row?.n ?? 0;
}

/** What each result reason means, in plain words. */
export const EVENT_WORDS: Record<string, string> = {
  wait: 'Asked to wait (back-off)',
  burst: 'Too many at once',
  robot: 'Robot check failed',
  trap: 'Filled in the hidden trap field',
  too_fast: 'Sent too quickly after opening',
  expired: 'Form left open too long',
  daily: 'Daily ceiling reached',
  emailed: 'Sent; you were emailed',
  email_paused: 'Sent; email paused (daily limit)',
  email_failed: 'Sent; the email failed',
  owner: 'Limit lifted',
  tier1: 'Blocked briefly (too many at once)',
  tier2: 'Blocked for longer (kept going)',
  tier3: 'Blocked for a day (heavy use for an hour)',
};
