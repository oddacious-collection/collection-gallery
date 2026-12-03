/** POST /api/security/:id/lift — lift the contact back-off of the visitor behind event :id (D-103). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, liftLimit } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const { visitor } = await liftLimit(env.DB, String(params['id']), actorOf(request));
    return json({ ok: true, visitor });
  });
