/**
 * POST /beacon — the first-party view and visit beacon (ANL-01, ANL-02,
 * ANL-04; M6 step 3), sent by scripts/beacon.ts with navigator.sendBeacon.
 * Since Train 8 the browser batches: one beacon every few seconds and when
 * the page is hidden, carrying everything seen since the last one:
 *
 *   k=b&r=<host>&s=<slug>&s=<slug>…  a batch: the visit (only if `r` is
 *                                    there; '' for no referrer) and the
 *                                    items on screen for a second
 *   k=view&s=<item slug>             one view (pages opened before Train 8)
 *   k=visit&r=<host>                 one visit (pages opened before Train 8)
 *
 * Always answers 204 with nothing in it, whatever happened: counted, not
 * counted (a hidden or unknown item, a bot, the owner's own browser, a beacon
 * from another site, too many from one visitor), or malformed. So the answer says nothing about
 * which items exist, and nobody is ever refused. Nothing about the visitor
 * is kept: their address is only the key of Cloudflare's in-memory rate
 * limit, and the counts are by day, item, country and region. The counts
 * join this Worker instance's batch and reach the database a few seconds
 * later in one write (analytics.ts `queueCounts`).
 */
import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';
import {
  BEACON_MAX_VIEWS,
  isLikelyBot,
  isUncounted,
  queueCounts,
  referrerHostOf,
  visitorFromRequest,
  whereFrom,
  type QueuedCount,
} from '@cg/core/public';
import { primaryDb } from '../lib/db.ts';

/** Room for a full batch: BEACON_MAX_VIEWS slugs of up to 80 characters and a host. */
const MAX_BODY = 2_048;

const done = () => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });

export const POST: APIRoute = async ({ request, url }) => {
  // Only this site's own pages, from a browser that says so.
  if (request.headers.get('sec-fetch-site') !== 'same-origin') return done();
  if (isLikelyBot(request.headers.get('user-agent'))) return done();
  // The owner's own browser (D-211): the same answer, nothing counted.
  if (isUncounted(request, env.ENVIRONMENT)) return done();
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
  if (kind !== 'b' && kind !== 'view' && kind !== 'visit') return done();

  const { visitor } = visitorFromRequest(request);
  const { success } = await env.BEACON_LIMITER.limit({ key: `beacon:${visitor}` });
  if (!success) return done();

  const where = whereFrom(request);
  const counts: QueuedCount[] = [];
  const visit = kind === 'visit' || (kind === 'b' && form.has('r'));
  if (visit) {
    const host = referrerHostOf(form.get('r') ?? '', [url.hostname.toLowerCase()]);
    if (host !== null) counts.push({ kind: 'visit', host, where });
  }
  if (kind !== 'visit') {
    // Each item at most once a beacon, so one beacon adds at most one view
    // to any item (as before batching); the rest of an overlong list is
    // ignored.
    const slugs = [...new Set(form.getAll('s'))].slice(0, BEACON_MAX_VIEWS);
    for (const slug of slugs) counts.push({ kind: 'view', slug, where });
  }
  // Settles once the batch is written; never rejects (failures are logged there).
  if (counts.length > 0) waitUntil(queueCounts(primaryDb(), counts));
  return done();
};
