/** POST /api/messages/:id/close — close the conversation: its reply addresses stop working (D-96). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, closeConversation, json } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    await closeConversation(env.DB, String(params['id']), actorOf(request));
    return json({ ok: true });
  });
