/**
 * POST /beacon — the first-party view and visit beacon (ANL-01, ANL-02,
 * ANL-04; M6 step 3), sent by scripts/beacon.ts with navigator.sendBeacon:
 *
 *   k=view&s=<item slug>    an item was on screen for a second
 *   k=visit&r=<host>        a page was opened from another site ('' for none)
 *
 * Always answers 204 with nothing in it, whatever happened: counted, not
 * counted (a hidden or unknown item, a bot, a beacon from another site, too
 * many from one visitor), or malformed. So the answer says nothing about
 * which items exist, and nobody is ever refused. Nothing about the visitor
 * is kept: their address is only the key of Cloudflare's in-memory rate
 * limit, and the counts are by day, item, country and region.
 */
import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';
import { logEvent } from '@cg/core/errors';
import {
  isLikelyBot,
  recordView,
  recordVisit,
  referrerHostOf,
  visitorFromRequest,
  whereFrom,
} from '@cg/core/public';

const MAX_BODY = 512;

const done = () => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });

export const POST: APIRoute = async ({ request, url }) => {
  // Only this site's own pages, from a browser that says so.
  if (request.headers.get('sec-fetch-site') !== 'same-origin') return done();
  if (isLikelyBot(request.headers.get('user-agent'))) return done();
  if (Number(request.headers.get('content-length') ?? MAX_BODY + 1) > MAX_BODY) return done();
  let form: URLSearchParams;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) return done();
    form = new URLSearchParams(text);
  } catch {
    return done();
  }
  const kind = form.get('k');
  if (kind !== 'view' && kind !== 'visit') return done();

  const { visitor } = visitorFromRequest(request);
  const { success } = await env.BEACON_LIMITER.limit({ key: `beacon:${visitor}` });
  if (!success) return done();

  const where = whereFrom(request);
  const work =
    kind === 'view'
      ? recordView(env.DB, form.get('s') ?? '', where)
      : (() => {
          const host = referrerHostOf(form.get('r') ?? '', [url.hostname.toLowerCase()]);
          return host === null ? Promise.resolve() : recordVisit(env.DB, host, where);
        })();
  waitUntil(
    work.catch((err: unknown) =>
      logEvent('warn', 'beacon_not_recorded', {
        kind,
        error: err instanceof Error ? err.name : 'error',
      }),
    ),
  );
  return done();
};
