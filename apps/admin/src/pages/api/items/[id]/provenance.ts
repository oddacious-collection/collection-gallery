/** POST /api/items/:id/provenance {date, type, counterparty?, description?} — add a provenance event (ADM-13). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { ProvenanceInput, actorOf, addProvenance, api, json, readJson } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = ProvenanceInput.parse(await readJson(request));
    return json(await addProvenance(env.DB, String(params['id']), body, actorOf(request)), 201);
  });
