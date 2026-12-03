/**
 * GET /shuffle/{code}?n=<k>&<list scope> — the k-th surprise of a shuffle
 * (PUB-09/10, D-83): redirects to that item's page in shuffle mode, so the
 * feed walks the same order. The order is derived from the code each time:
 * no repeats until the list has been shown, after a reload too; a shared
 * link shows the same order. Limited per visitor (D-105), never cached,
 * nothing stored.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { SHUFFLE_CODE, shufflePick } from '@cg/core/public';
import { visitorAllowed } from '../../lib/visitor-limiter.ts';
import { contextFromUrl, contextQuery, listScope, scopeQuery } from '../../lib/context.ts';

export const GET: APIRoute = async ({ params, request, url }) => {
  const code = String(params['code'] ?? '');
  const headers = { 'cache-control': 'no-store' };
  if (!SHUFFLE_CODE.test(code)) return new Response(null, { status: 404, headers });
  if (!(await visitorAllowed(request, 'shuffle'))) {
    return new Response('Too many surprises right now. Please try again later.', {
      status: 429,
      headers, // no Retry-After (D-103)
    });
  }
  const scope = contextFromUrl(url);
  const n = Math.min(
    Math.max(Number.parseInt(url.searchParams.get('n') ?? '1', 10) || 1, 1),
    100_000,
  );
  const slug = await shufflePick(env.DB, listScope(scope), code, n);
  if (!slug) {
    // An empty list: back to where the visitor came from.
    const list = scopeQuery(scope);
    return new Response(null, { status: 302, headers: { ...headers, location: `/items${list}` } });
  }
  const ctx = contextQuery({ ...listScope(scope), shuffle: { code, n } });
  return new Response(null, {
    status: 302,
    headers: { ...headers, location: `/item/${encodeURIComponent(slug)}${ctx}` },
  });
};
