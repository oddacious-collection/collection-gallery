/** DELETE /api/messages/:id — delete a contact message (CON-06). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, deleteMessage, json } from '@cg/core/admin';

export const DELETE: APIRoute = ({ request, params }) =>
  api(async () => {
    await deleteMessage(env.DB, String(params['id']), actorOf(request));
    return json({ ok: true });
  });
