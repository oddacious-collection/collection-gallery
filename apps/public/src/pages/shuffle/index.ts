/**
 * GET /shuffle?<list scope> — "Surprise me" (PUB-09, D-83): starts a new
 * shuffle of that list with a fresh random code and goes to its first item.
 * Works without JavaScript. Rate-limited (one shared key, D-53) and never
 * cached; nothing is stored and no cookie is set (INV-3).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { newShuffleCode } from '@cg/core/public';
import { contextFromUrl, scopeQuery } from '../../lib/context.ts';

export const GET: APIRoute = async ({ url }) => {
  const { success } = await env.SEARCH_LIMITER.limit({ key: 'shuffle' });
  if (!success) {
    return new Response('Too many surprises right now. Please try again in a minute.', {
      status: 429,
      headers: { 'retry-after': '60', 'cache-control': 'no-store' },
    });
  }
  const scope = scopeQuery(contextFromUrl(url));
  const sep = scope ? '&' : '?';
  return new Response(null, {
    status: 302,
    headers: {
      location: `/shuffle/${newShuffleCode()}${scope}${sep}n=1`,
      'cache-control': 'no-store',
    },
  });
};
