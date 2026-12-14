/**
 * GET /shuffle/{code}?n=<k>&<list scope> — the k-th surprise of a shuffle
 * (PUB-09/10, D-83): redirects to that item's page in shuffle mode, so the
 * feed walks the same order. The order is derived from the code each time:
 * no repeats until the list has been shown, after a reload too; a shared
 * link shows the same order. Limited per visitor (D-105), never cached,
 * nothing stored. A search's list is remembered (R-14), and reused; a new
 * one runs here without counting as a search too (each surprise counts
 * once, under Surprise me).
 */
import type { APIRoute } from 'astro';
import { SHUFFLE_CODE, shufflePick } from '@cg/core/public';
import { visitorAllowed } from '../../lib/visitor-limiter.ts';
import { contextFromUrl, contextQuery, listScope, scopeQuery } from '../../lib/context.ts';
import { surpriseGo, surpriseLimited } from '../../lib/surprise.ts';
import { withRememberedSearch } from '../../lib/search-memory.ts';
import { publicDb } from '../../lib/db.ts';

export const GET: APIRoute = async (context) => {
  const { params, request, url, locals } = context;
  const code = String(params['code'] ?? '');
  const headers = { 'cache-control': 'no-store' };
  if (!SHUFFLE_CODE.test(code)) return new Response(null, { status: 404, headers });
  if (!(await visitorAllowed(request, 'shuffle'))) return surpriseLimited(context);
  const scope = contextFromUrl(url);
  const n = Math.min(
    Math.max(Number.parseInt(url.searchParams.get('n') ?? '1', 10) || 1, 1),
    100_000,
  );
  const remembered = await withRememberedSearch(request, locals, listScope(scope), {
    count: false,
  });
  const pickFrom = remembered.ok ? remembered.context : listScope(scope);
  const slug = await shufflePick(publicDb(locals), pickFrom, code, n);
  if (!slug) {
    // An empty list: back to where the visitor came from.
    const list = scopeQuery(scope);
    return surpriseGo(request, `/${list}`);
  }
  const ctx = contextQuery({ ...listScope(scope), shuffle: { code, n } });
  return surpriseGo(request, `/item/${encodeURIComponent(slug)}${ctx}`);
};
