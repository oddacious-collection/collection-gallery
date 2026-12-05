/**
 * How "Surprise me" answers (PUB-09, D-105), shared by /shuffle and
 * /shuffle/{code}. The site's own script asks first, with the header below,
 * and gets JSON: where to go, or "limited" (then it shows a short notice and
 * the visitor stays on the page they were looking at). Anything else (no
 * JavaScript, a new tab) gets the redirect, or when limited the
 * "try again later" page in the site's own layout. Either way: never cached,
 * no cookie, no Retry-After and nothing about how long or which limit (D-103).
 *
 * The header is not a CORS-safelisted one, so another site's page can't send
 * it without a preflight this site never approves.
 */
import type { APIContext } from 'astro';
import { RULE_HEADER } from '@cg/core/public';

export const SURPRISE_HEADER = 'x-cg-surprise';

const NO_STORE = { 'cache-control': 'no-store' };

function fromScript(request: Request): boolean {
  return request.headers.get(SURPRISE_HEADER) === '1';
}

/** Allowed: where the surprise is (always a path on this site). */
export function surpriseGo(request: Request, location: string): Response {
  if (fromScript(request)) return Response.json({ location }, { headers: NO_STORE });
  return new Response(null, { status: 302, headers: { ...NO_STORE, location } });
}

/** Limited: JSON for the script, the "try again later" page for everyone else. */
export function surpriseLimited(context: APIContext): Response | Promise<Response> {
  if (fromScript(context.request)) {
    return Response.json(
      { limited: true },
      { status: 429, headers: { ...NO_STORE, [RULE_HEADER]: 'limit:shuffle' } },
    );
  }
  return context.rewrite('/try-again-later');
}
