/**
 * POST /api/items/:id/isbn/fill {categoryId, title?, authors?, publisher?,
 * year?, isbn?} — fill the item with what the owner chose from a lookup:
 * the title, and the public book fields (made on the chosen category the
 * first time, D-106 (5)).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, fillFromLookup, json, readJson, type FillInput } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = (await readJson(request)) as FillInput;
    await fillFromLookup(env.DB, String(params['id']), body, actorOf(request));
    return json({ ok: true });
  });
