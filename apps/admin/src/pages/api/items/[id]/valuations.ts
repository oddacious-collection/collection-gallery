/** POST /api/items/:id/valuations {date, valueCents, source?, note?} — add a valuation (ADM-13). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { ValuationInput, actorOf, addValuation, api, json, readJson } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = ValuationInput.parse(await readJson(request));
    return json(await addValuation(env.DB, String(params['id']), body, actorOf(request)), 201);
  });
