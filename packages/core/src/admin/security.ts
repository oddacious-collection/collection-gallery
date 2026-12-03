/**
 * The admin's Security page (D-98, D-103, D-105): who tried the contact form
 * and what happened, who is limited right now on every limit (which limit,
 * which tier, until when, and why), and lifting a limit. Holds IP addresses: admin-only, never public, deleted
 * after SECURITY_RETENTION_DAYS by the daily job, never exported.
 *
 * Visitors' name and email are as they typed them: shown as plain text only
 * (Astro escapes them), never as links or HTML (INV-5).
 *
 * Only the admin Worker may import this module.
 */
import { desc, eq, gte, lt, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { SECURITY_RETENTION_DAYS, WINDOW_MS, standingFrom, waitAfter } from '../contact-backoff.ts';
import { type SECURITY_EVENT_KINDS, securityEvents } from '../db/schema.ts';
import { ULID_PATTERN, ulid } from '../ids.ts';
import {
  LIMIT_ACTIONS,
  VISITOR_LIMITS,
  type LimitAction,
  type VisitorLimiterLift,
  limiterName,
  tierWords,
} from '../visitor-limit.ts';
import { DomainError } from './domain-error.ts';

export { SECURITY_RETENTION_DAYS, limiterName };
export type { VisitorLimiterLift };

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

/** Which limit: the contact form's back-off (D-103) or an escalating limit (D-105). */
export type LimitKind = (typeof SECURITY_EVENT_KINDS)[number];

/** Each limit's name, for the owner. */
export const LIMIT_WORDS: Record<LimitKind, string> = {
  contact: 'Contact form',
  search: 'Search',
  shuffle: 'Surprise me',
  like: 'Likes',
};

export interface LimitedVisitor {
  visitor: string;
  /** Which limit they're under. A visitor under several appears once per limit. */
  limit: LimitKind;
  /** The escalating limits' tier (1–3); 0 for the contact form. */
  tier: number;
  /** When they may try again. */
  until: string;
  /** Why, in plain words (for the owner only: visitors are never told, D-103). */
  why: string;
  /** Messages counted towards the contact back-off (0 otherwise). */
  sent: number;
  /** Whether Lift limit can end it (the contact form's per-minute burst count is Cloudflare's and can't be). */
  canLift: boolean;
  /** From their latest event: what they typed (contact form only) and where from. */
  name: string;
  email: string;
  country: string;
  asOrg: string;
  /** Their latest event for this limit, for Lift limit. */
  eventId: string;
}

const minutes = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} minute${m === 1 ? '' : 's'}` : `${Math.round(m / 60)} hours`;
};

const TIER_WHY = ['Too many at once', 'Kept going after a short block', 'Heavy use for an hour'];

/** The longest any limit can last: how far back "Limited right now" must look. */
const LOOK_BACK_MS = Math.max(
  WINDOW_MS,
  ...LIMIT_ACTIONS.flatMap((a) => VISITOR_LIMITS[a].map((t) => t.blockMs)),
);

/** The contact form's limits for one visitor (D-103), from their events in the last 24 hours. */
function contactLimit(visitor: string, events: SecurityEvent[], now: Date): LimitedVisitor | null {
  const latest = events.at(-1);
  if (!latest) return null;
  const typed = [...events].reverse().find((e) => e.name || e.email) ?? latest;
  const base = {
    visitor,
    limit: 'contact' as const,
    tier: 0,
    name: typed.name,
    email: typed.email,
    country: latest.country,
    asOrg: latest.asOrg,
    eventId: latest.id,
  };
  const inWindow = events.filter((e) => Date.parse(e.at) > now.getTime() - WINDOW_MS);
  const standing = standingFrom(inWindow, now);
  if (standing.until) {
    return {
      ...base,
      until: standing.until,
      sent: standing.sent,
      canLift: true,
      why: `${standing.sent} messages in 24 hours: each one waits twice as long (now ${minutes(waitAfter(standing.sent))})`,
    };
  }
  // The burst limit: Cloudflare's own per-minute count, which can't be
  // lifted from here; it ends within a minute of the last refusal.
  const minuteAgo = now.getTime() - 60_000;
  const lifted = events.filter((e) => e.result === 'lifted').at(-1);
  const burst = events
    .filter((e) => e.reason === 'burst' && Date.parse(e.at) > minuteAgo)
    .filter((e) => !lifted || e.at > lifted.at)
    .at(-1);
  if (!burst) return null;
  return {
    ...base,
    until: new Date(Date.parse(burst.at) + 60_000).toISOString(),
    sent: 0,
    canLift: false,
    why: 'Too many tries at once (more than 2 in a minute)',
  };
}

/**
 * An escalating limit for one visitor (D-105): the block recorded since the
 * owner last lifted it that ends latest, if it hasn't ended. Tier-1 blocks
 * are recorded at most once a minute per visitor, so a short repeat block
 * may not show here; every longer one does.
 */
function escalatingLimit(
  visitor: string,
  action: LimitAction,
  events: SecurityEvent[],
  now: Date,
): LimitedVisitor | null {
  const lifted = events.filter((e) => e.result === 'lifted').at(-1);
  const block = events
    .filter((e) => e.result === 'refused' && e.until && e.until > now.toISOString())
    .filter((e) => !lifted || e.at > lifted.at)
    .reduce<SecurityEvent | null>(
      (best, e) => (!best || (e.until ?? '') > (best.until ?? '') ? e : best),
      null,
    );
  if (!block?.until) return null;
  const tier = Number(block.reason.replace('tier', '')) || 1;
  const rule = VISITOR_LIMITS[action][tier - 1];
  const latest = events.at(-1) ?? block;
  return {
    visitor,
    limit: action,
    tier,
    until: block.until,
    sent: 0,
    canLift: true,
    why: `${TIER_WHY[tier - 1] ?? 'Blocked'} (level ${tier} of ${VISITOR_LIMITS[action].length}${rule ? `: ${tierWords(rule)}` : ''})`,
    name: '',
    email: '',
    country: latest.country,
    asOrg: latest.asOrg,
    eventId: latest.id,
  };
}

/**
 * Everyone limited right now, on every limit (D-103, D-105): the contact
 * form's back-off and burst limit, and the escalating limits on search,
 * Surprise me and likes. The longest limits come first.
 */
const PANEL_MAX_EVENTS = 10_000;

export async function limitedNow(
  d1: D1Database,
  now: Date = new Date(),
): Promise<LimitedVisitor[]> {
  const db = drizzle(d1);
  const since = new Date(now.getTime() - LOOK_BACK_MS).toISOString();
  const rows = await db
    .select()
    .from(securityEvents)
    .where(gte(securityEvents.at, since))
    // A ceiling for the page, keeping the newest; the daily caps on notes
    // (limit-events.ts) and the contact limits keep a day's events well
    // under it (M6 review).
    .orderBy(desc(securityEvents.at), desc(securityEvents.id))
    .limit(PANEL_MAX_EVENTS);
  const groups = new Map<string, SecurityEvent[]>();
  for (const r of rows.reverse()) {
    const key = `${r.kind} ${r.visitor}`;
    const group = groups.get(key);
    if (group) group.push(r);
    else groups.set(key, [r]);
  }

  const out: LimitedVisitor[] = [];
  for (const events of groups.values()) {
    const first = events[0];
    if (!first) continue;
    const limited =
      first.kind === 'contact'
        ? contactLimit(first.visitor, events, now)
        : escalatingLimit(first.visitor, first.kind, events, now);
    if (limited) out.push(limited);
  }
  return out.sort((a, b) => b.until.localeCompare(a.until));
}

/**
 * Lifts a visitor's limit (D-103, D-105). `eventId` is any of their events
 * for that limit. For the contact form, a `lifted` event restarts their
 * count. For search, Surprise me and likes, their limiter object is first
 * asked to forget that action (through `limiter`); only then is the `lifted`
 * event recorded. Cloudflare's per-minute contact burst count can't be
 * lifted; it ends by itself.
 */
export async function liftLimit(
  d1: D1Database,
  eventId: string,
  actor: string,
  opts: {
    now?: Date;
    /** Reaches a visitor's limiter object (the admin's binding to the public Worker's class). */
    limiter?: (visitor: string) => VisitorLimiterLift;
  } = {},
): Promise<{ visitor: string; limit: LimitKind }> {
  const now = opts.now ?? new Date();
  if (!ULID_PATTERN.test(eventId)) throw new DomainError('not_found');
  const db = drizzle(d1);
  const [e] = await db.select().from(securityEvents).where(eq(securityEvents.id, eventId)).limit(1);
  if (!e) throw new DomainError('not_found');
  if (e.kind !== 'contact') {
    if (!opts.limiter) throw new DomainError('conflict', { reasons: ['limiter_unreachable'] });
    try {
      await opts.limiter(e.visitor).lift(e.kind);
    } catch {
      throw new DomainError('conflict', { reasons: ['limiter_unreachable'] });
    }
  }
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
  return { visitor: e.visitor, limit: e.kind };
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

/** What each event's limit is called (LIMIT_WORDS), and what each reason means, in plain words. */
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
