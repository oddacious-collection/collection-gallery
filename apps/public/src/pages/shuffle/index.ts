/**
 * GET /shuffle?<list scope> — "Surprise me" (PUB-09, D-83): starts a new
 * shuffle of that list with a fresh random code and goes to its first item.
 * Works without JavaScript. Never cached; nothing is stored and no cookie is
 * set (INV-3). Not counted by the limiter itself: it only makes a code, and
 * the next step (/shuffle/{code}) is counted, so each surprise counts once
 * (D-110; it used to count twice).
 */
import type { APIRoute } from 'astro';
import { newShuffleCode } from '@cg/core/public';
import { contextFromUrl, scopeQuery } from '../../lib/context.ts';
import { surpriseGo } from '../../lib/surprise.ts';

export const GET: APIRoute = (context) => {
  const { request, url } = context;
  const scope = scopeQuery(contextFromUrl(url));
  const sep = scope ? '&' : '?';
  return surpriseGo(request, `/shuffle/${newShuffleCode()}${scope}${sep}n=1`);
};
