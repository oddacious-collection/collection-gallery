/** POST /api/messages/:id/reopen — reopen a closed conversation (D-96). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, reopenConversation } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    await reopenConversation(env.DB, String(params['id']), actorOf(request));
    return json({ ok: true });
  });
