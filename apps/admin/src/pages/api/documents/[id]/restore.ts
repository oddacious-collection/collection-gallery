/** POST /api/documents/:id/restore — bring a document back from the trash. */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, restoreDocument } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    await restoreDocument(env.DB, String(params['id']), actorOf(request));
    return json({ ok: true });
  });
