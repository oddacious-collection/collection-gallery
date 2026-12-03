/**
 * Escalating limits per visitor (D-105) for search, "Surprise me" and likes.
 * One small Durable Object per visitor (named by the visitor's network, as
 * for the contact form) keeps each action's recent tries and block in memory;
 * the rules are in @cg/core's visitor-limit.ts.
 *
 * What is kept: a light visitor leaves nothing. An idle object leaves memory
 * after about 10 seconds, which would quietly reset the hour-long counts of
 * someone hammering slowly, so once a visitor is heavy enough (or blocked for
 * 10 minutes or more) the object writes its state, at most every few seconds,
 * and sets an alarm that deletes everything once the blocks are over and the
 * tries have aged out (at most a day after the last try).
 *
 * One visitor being limited never limits anyone else.
 */
import { DurableObject, env } from 'cloudflare:workers';
import { logEvent } from '@cg/core/errors';
import {
  type ActionState,
  type LimitAction,
  VISITOR_LIMITS,
  decide,
  emptyState,
  forgetAt,
  limiterName,
  recordLimitBlock,
  visitorFromRequest,
  worthKeeping,
} from '@cg/core/public';

type States = Partial<Record<LimitAction, ActionState>>;

const STATE_KEY = 'state';
/** A heavy visitor's state is written at most this often (blocks are written at once). */
const WRITE_EVERY_MS = 5_000;

export class VisitorLimiter extends DurableObject<Env> {
  private states: States = {};
  private stored = false;
  private lastWrite = 0;
  private alarmAt: number | null = null;

  constructor(ctx: DurableObjectState, environment: Env) {
    super(ctx, environment);
    void ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<States>(STATE_KEY);
      if (saved) {
        this.states = saved;
        this.stored = true;
        this.alarmAt = await ctx.storage.getAlarm();
      }
    });
  }

  /** May this visitor do `action` now? `record` is set when a block started that should be logged. */
  async check(
    action: LimitAction,
  ): Promise<{ ok: boolean; record?: { tier: number; until: number } }> {
    const now = Date.now();
    const tiers = VISITOR_LIMITS[action];
    const d = decide(this.states[action] ?? emptyState(), now, tiers);
    this.states[action] = d.state;
    const heavy = worthKeeping(d.state, now, tiers);
    if (heavy && (d.record || now - this.lastWrite >= WRITE_EVERY_MS)) await this.save(now);
    return d.record ? { ok: d.ok, record: d.record } : { ok: d.ok };
  }

  /** The owner lifted this visitor's limit for `action` (admin's Lift limit). */
  async lift(action: LimitAction): Promise<void> {
    this.states = Object.fromEntries(
      Object.entries(this.states).filter(([a]) => a !== action),
    ) as States;
    if (this.stored) await this.save(Date.now());
  }

  /** Writes the state and makes sure the alarm will delete it in time. */
  private async save(now: number): Promise<void> {
    const forget = Math.max(
      0,
      ...Object.entries(this.states).map(([a, s]) => forgetAt(s, VISITOR_LIMITS[a as LimitAction])),
    );
    if (forget <= now) {
      await this.forget();
      return;
    }
    await this.ctx.storage.put(STATE_KEY, this.states);
    this.stored = true;
    this.lastWrite = now;
    // Only ever move the alarm later (each set is a billed write).
    if (this.alarmAt === null || forget > this.alarmAt) {
      await this.ctx.storage.setAlarm(forget);
      this.alarmAt = forget;
    }
  }

  private async forget(): Promise<void> {
    this.states = {};
    this.stored = false;
    this.alarmAt = null;
    await this.ctx.storage.deleteAll(); // the alarm too (compatibility date ≥ 2026-02-24)
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const pending = Object.entries(this.states).some(
      ([a, s]) => forgetAt(s, VISITOR_LIMITS[a as LimitAction]) > now,
    );
    this.alarmAt = null;
    if (pending) await this.save(now);
    else await this.forget();
  }
}

/**
 * Asks the visitor's limiter whether `action` may go ahead, and records a
 * block that started in the security log. If the limiter can't be reached,
 * the request goes ahead: these actions show only public content, and a
 * hiccup shouldn't break them (logged without visitor data).
 */
export async function visitorAllowed(request: Request, action: LimitAction): Promise<boolean> {
  // Something another website's page made the browser fetch (an image, a
  // script call), rather than a link the visitor followed, is refused without
  // counting: no other site can use up, or get blocked, a visitor's allowance
  // (M6 review). Our own pages' fetches are same-origin.
  const site = request.headers.get('sec-fetch-site');
  if (
    site !== null &&
    site !== 'same-origin' &&
    site !== 'none' &&
    request.headers.get('sec-fetch-mode') !== 'navigate'
  ) {
    return false;
  }
  const who = visitorFromRequest(request);
  let answer: { ok: boolean; record?: { tier: number; until: number } };
  try {
    answer = await env.VISITOR_LIMITER.getByName(limiterName(who.visitor)).check(action);
  } catch (err) {
    // One visitor flooding their own limiter overloads it: refuse, don't
    // let the flood through (M6 review). Any other failure lets the visitor
    // through, so an outage of the limiter never takes the site down.
    const overloaded =
      typeof err === 'object' &&
      err !== null &&
      (err as { overloaded?: unknown }).overloaded === true;
    logEvent('warn', 'visitor_limiter_unavailable', {
      action,
      error: err instanceof Error ? err.name : 'error',
      overloaded,
    });
    return !overloaded;
  }
  if (answer.record) {
    try {
      await recordLimitBlock(env.DB, who, action, answer.record);
    } catch (err) {
      logEvent('error', 'limit_event_not_recorded', {
        action,
        error: err instanceof Error ? err.name : 'error',
      });
    }
  }
  return answer.ok;
}
