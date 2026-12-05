/**
 * The contact form's back-off per visitor (D-103), shared by the public
 * Worker (which enforces it) and the admin (which shows who is limited).
 *
 * A visitor is the connecting IP address; an IPv6 address counts by its /64
 * network, which one household or phone holds whole. The first FREE_MESSAGES
 * messages in WINDOW_MS are free; after that each further message must wait
 * twice as long after the previous one: 1 minute, 2, 4 … up to MAX_WAIT_MS.
 * Counted from the security log's `sent` events since the owner last lifted
 * the visitor's limit (`lifted`), within the window: no second store.
 */
import { and, asc, eq, gte, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { securityEvents } from './db/schema.ts';

export const FREE_MESSAGES = 2;
export const FIRST_WAIT_MS = 60_000;
export const MAX_WAIT_MS = 24 * 3600_000;
export const WINDOW_MS = 24 * 3600_000;
/** Security events are kept 12 months (D-98), then deleted by the daily job. */
export const SECURITY_RETENTION_DAYS = 365;

/** The IPv6 address written out in full: eight groups of four hex digits. */
function expandIPv6(ip: string): string[] | null {
  const [head, tail, ...rest] = ip.toLowerCase().split('::');
  if (rest.length > 0) return null;
  const left = head ? head.split(':') : [];
  const right = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return null;
  const groups = [...left, ...Array<string>(tail === undefined ? 0 : missing).fill('0'), ...right];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => g.padStart(4, '0'));
}

/**
 * Who the rate limits count. IPv4 as it is; IPv6 by its /64 network
 * ("2001:0db8:0001:0002::/64"); an IPv4 address written as IPv6
 * (::ffff:192.0.2.1) as IPv4. Anything unreadable counts as itself.
 */
export function visitorOf(ip: string): string {
  const raw = ip.trim();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(raw);
  if (mapped?.[1]) return mapped[1];
  if (!raw.includes(':')) return raw;
  const groups = expandIPv6(raw);
  return groups ? `${groups.slice(0, 4).join(':')}::/64` : raw;
}

/** How long to wait after the latest message, once `sent` messages are counted. */
export function waitAfter(sent: number): number {
  if (sent < FREE_MESSAGES) return 0;
  return Math.min(FIRST_WAIT_MS * 2 ** (sent - FREE_MESSAGES), MAX_WAIT_MS);
}

export interface Standing {
  /** Messages counted (sent within the window, since any lift). */
  sent: number;
  /** When the latest counted message was sent. */
  latest: string | null;
  /** When the visitor may send again, if that's in the future; else null. */
  until: string | null;
}

/** A visitor's standing from their `sent` and `lifted` events, oldest first. */
export function standingFrom(events: Array<{ at: string; result: string }>, now: Date): Standing {
  let sent = 0;
  let latest: string | null = null;
  for (const e of events) {
    if (e.result === 'lifted') {
      sent = 0;
      latest = null;
    } else if (e.result === 'sent') {
      sent++;
      latest = e.at;
    }
  }
  if (latest === null) return { sent, latest, until: null };
  const until = new Date(Date.parse(latest) + waitAfter(sent));
  return { sent, latest, until: until > now ? until.toISOString() : null };
}

/** One visitor's standing now. */
export async function contactStanding(
  d1: D1Database,
  visitor: string,
  now: Date = new Date(),
): Promise<Standing> {
  const since = new Date(now.getTime() - WINDOW_MS).toISOString();
  const events = await drizzle(d1)
    .select({ at: securityEvents.at, result: securityEvents.result })
    .from(securityEvents)
    .where(
      and(
        eq(securityEvents.kind, 'contact'),
        eq(securityEvents.visitor, visitor),
        gte(securityEvents.at, since),
        inArray(securityEvents.result, ['sent', 'lifted']),
      ),
    )
    .orderBy(asc(securityEvents.at), asc(securityEvents.id));
  return standingFrom(events, now);
}
