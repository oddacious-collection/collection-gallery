/**
 * PATCH  /api/valuations/:id — change a valuation (only the fields given).
 * DELETE /api/valuations/:id — delete it (it stays in the item's history, ADM-13).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import {
  ValuationUpdate,
  actorOf,
  api,
  json,
  readJson,
  removeValuation,
  updateValuation,
} from '@cg/core/admin';

export const PATCH: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = ValuationUpdate.parse(await readJson(request));
    return json(await updateValuation(env.DB, String(params['id']), body, actorOf(request)));
  });

export const DELETE: APIRoute = ({ request, params }) =>
  api(async () => {
    await removeValuation(env.DB, String(params['id']), actorOf(request));
    return json({ ok: true });
  });
