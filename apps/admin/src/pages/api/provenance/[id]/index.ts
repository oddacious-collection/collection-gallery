/**
 * PATCH  /api/provenance/:id — change a provenance event (only the fields given).
 * DELETE /api/provenance/:id — delete it (it stays in the item's history, ADM-13).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import {
  ProvenanceUpdate,
  actorOf,
  api,
  json,
  readJson,
  removeProvenance,
  updateProvenance,
} from '@cg/core/admin';

export const PATCH: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = ProvenanceUpdate.parse(await readJson(request));
    return json(await updateProvenance(env.DB, String(params['id']), body, actorOf(request)));
  });

export const DELETE: APIRoute = ({ request, params }) =>
  api(async () => {
    await removeProvenance(env.DB, String(params['id']), actorOf(request));
    return json({ ok: true });
  });
