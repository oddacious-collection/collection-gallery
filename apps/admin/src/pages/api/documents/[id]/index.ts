/**
 * PATCH  /api/documents/:id {filename?, provenanceEventId?} — rename it or
 *        attach it to one of the item's provenance events (null: none).
 * DELETE /api/documents/:id — move it to the trash (restorable for 30 days).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, readJson, removeDocument, updateDocument } from '@cg/core/admin';

export const PATCH: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = (await readJson(request)) as Parameters<typeof updateDocument>[2];
    return json(await updateDocument(env.DB, String(params['id']), body, actorOf(request)));
  });

export const DELETE: APIRoute = ({ request, params }) =>
  api(async () => {
    await removeDocument(env.DB, String(params['id']), actorOf(request));
    return json({ ok: true });
  });
