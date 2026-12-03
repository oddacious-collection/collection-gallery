/**
 * "Surprise me" limits per visitor (D-104). One small Durable Object per
 * visitor (named by the visitor's network, as for the contact form) counts
 * their recent surprises in memory: Cloudflare's rate-limit binding only
 * counts per 10 or 60 seconds and per location, which can't express "3 in 5
 * seconds, 60 in 2 minutes, 300 in 10 minutes".
 *
 * Nothing is ever written to the object's storage, so it leaves nothing
 * behind: once a visitor stops, Cloudflare drops the object and the times
 * with it. That can also happen while someone is still spinning slowly (after
 * about 10 seconds without a surprise), which only ever makes the limit more
 * generous; anyone spinning fast enough to matter keeps it alive.
 *
 * One visitor being limited never limits anyone else.
 */
import { DurableObject, env } from 'cloudflare:workers';
import { logEvent } from '@cg/core/errors';
import { admitShuffle, visitorOf } from '@cg/core/public';

export class ShuffleLimiter extends DurableObject<Env> {
  private times: number[] = [];

  /** May this visitor have another surprise now? */
  admit(): boolean {
    const { ok, times } = admitShuffle(this.times, Date.now());
    this.times = times;
    return ok;
  }
}

/**
 * Asks the visitor's limiter. If the limiter can't be reached, the surprise
 * goes ahead: a fun button shouldn't break because of a hiccup, and the
 * pages it leads to are public anyway.
 */
export async function shuffleAllowed(request: Request): Promise<boolean> {
  const visitor = visitorOf(request.headers.get('cf-connecting-ip') ?? '');
  try {
    return await env.SHUFFLE_LIMITER.getByName(`shuffle:${visitor}`).admit();
  } catch (err) {
    logEvent('warn', 'shuffle_limiter_unavailable', {
      error: err instanceof Error ? err.name : 'error',
    });
    return true;
  }
}
