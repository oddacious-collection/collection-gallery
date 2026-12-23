/** POST /api/queue/:id/post — "Post now": publishes a waiting item straight away (D-222). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, postNow } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const id = String(params['id']);
    await postNow(env.DB, id, actorOf(request));
    return json({ id });
  });
