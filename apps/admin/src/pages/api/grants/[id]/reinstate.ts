/** POST /api/grants/:id/reinstate — undo a withdrawal entered by mistake. */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, reinstateGrant } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    await reinstateGrant(env.DB, String(params['id']), actorOf(request));
    return json({ ok: true });
  });
