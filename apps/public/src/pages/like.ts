/**
 * Likes (ANL-03; M6 step 4), used by scripts/likes.ts:
 *
 *   GET  /like?s=<slug>   {"liked": true|false} (+ "count" when the owner made counts public)
 *   POST /like  s=<slug>  204 once counted (or not: hidden, unknown, already liked today)
 *
 * Hidden, unknown and malformed items answer exactly like a public item this
 * visitor hasn't liked: nothing says whether an item exists. Liking is
 * limited per visitor, escalating (D-105); a limited visitor is told only
 * "try again later" (D-103). The check is limited by Cloudflare's in-memory
 * rate limit; over it, the answer is simply "not liked". Nothing is stored
 * about the visitor except a daily hash that is deleted after 48 hours.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { logEvent } from '@cg/core/errors';
import {
  getPublicSettings,
  isLikelyBot,
  likeCount,
  likeItem,
  likedToday,
  visitorFromRequest,
  whereFrom,
  RULE_HEADER,
} from '@cg/core/public';
import { visitorAllowed } from '../lib/visitor-limiter.ts';

const noStore = { 'cache-control': 'no-store' };
const MAX_BODY = 256;

export const GET: APIRoute = async ({ request, url }) => {
  const slug = (url.searchParams.get('s') ?? '').slice(0, 200);
  const { visitor } = visitorFromRequest(request);
  let liked = false;
  const { success } = await env.LIKE_CHECK_LIMITER.limit({ key: `likecheck:${visitor}` });
  if (success && !isLikelyBot(request.headers.get('user-agent'))) {
    liked = await likedToday(env.DB, slug, visitor);
  }
  const settings = await getPublicSettings(env.DB);
  const body: { liked: boolean; count?: number } = { liked };
  if (settings.like_count_public === '1') body.count = await likeCount(env.DB, slug);
  return Response.json(body, { headers: noStore });
};

export const POST: APIRoute = async ({ request }) => {
  if (request.headers.get('sec-fetch-site') !== 'same-origin')
    return new Response(null, { status: 204, headers: noStore });
  if (!(await visitorAllowed(request, 'like'))) {
    // No Retry-After and no numbers (D-103).
    return new Response('Please try again later.', {
      status: 429,
      headers: { ...noStore, [RULE_HEADER]: 'limit:like' },
    });
  }
  if (isLikelyBot(request.headers.get('user-agent')))
    return new Response(null, { status: 204, headers: noStore });
  let slug = '';
  try {
    const text = await request.text();
    if (text.length <= MAX_BODY) slug = new URLSearchParams(text).get('s') ?? '';
  } catch {
    slug = '';
  }
  try {
    await likeItem(env.DB, slug, visitorFromRequest(request).visitor, whereFrom(request));
  } catch (err) {
    logEvent('warn', 'like_not_recorded', { error: err instanceof Error ? err.name : 'error' });
  }
  return new Response(null, { status: 204, headers: noStore });
};
