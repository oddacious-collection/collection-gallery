/**
 * GET /shuffle?<list scope> — "Surprise me" (PUB-09, D-83): starts a new
 * shuffle of that list with a fresh random code and goes to its first item.
 * Works without JavaScript. Limited per visitor (D-105) and never cached;
 * nothing is stored and no cookie is set (INV-3).
 */
import type { APIRoute } from 'astro';
import { newShuffleCode } from '@cg/core/public';
import { visitorAllowed } from '../../lib/visitor-limiter.ts';
import { contextFromUrl, scopeQuery } from '../../lib/context.ts';
import { surpriseGo, surpriseLimited } from '../../lib/surprise.ts';

export const GET: APIRoute = async (context) => {
  const { request, url } = context;
  if (!(await visitorAllowed(request, 'shuffle'))) return surpriseLimited(context);
  const scope = scopeQuery(contextFromUrl(url));
  const sep = scope ? '&' : '?';
  return surpriseGo(request, `/shuffle/${newShuffleCode()}${scope}${sep}n=1`);
};
