/**
 * The busy page (Train 8, interface I-2): what a visitor sees when the site
 * can't answer right now, instead of a bare error. Generic on purpose
 * (D-103): it never says why, for how long, or which limit, and sends no
 * Retry-After.
 */
import { RULE_HEADER } from '@cg/core/public';

/**
 * What the busy page says (BusyPage.astro). Generic on purpose: nothing about
 * why, how long or which limit (D-103; tested in public-site-memory.test.ts).
 */
export const BUSY_TITLE = 'Very busy';
export const BUSY_HEADING = 'Very busy right now';
export const BUSY_MESSAGE = 'The site is very busy right now. Please try again in a little while.';

/** The security-log rule of a busy answer (the pipeline takes the header off). */
export const BUSY_RULE = 'busy';

/** Status, caching and the log rule of every busy answer (busy.astro, 500.astro). */
export function markBusy(response: { status?: number; readonly headers: Headers }): void {
  response.status = 503;
  response.headers.set('cache-control', 'no-store');
  response.headers.set(RULE_HEADER, BUSY_RULE);
}

/**
 * What kind of failure ended a render, for the Workers log only (the owner's
 * runbook, docs/runbooks/traffic-spike.md): the database refusing work
 * because it is overloaded, another database error, or anything else. The
 * error's text is never logged (it could hold query details).
 */
export function failureKind(error: unknown): 'd1_overloaded' | 'd1' | 'other' {
  const message = error instanceof Error ? `${error.message} ${String(error.cause ?? '')}` : '';
  if (/overloaded|too many (requests|resources)|queued for too long/i.test(message)) {
    return 'd1_overloaded';
  }
  if (/\bD1(_ERROR)?\b|SQLITE/.test(message)) return 'd1';
  return 'other';
}
