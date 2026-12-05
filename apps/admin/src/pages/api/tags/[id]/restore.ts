/** POST /api/tags/:id/restore — bring a tag back from the trash (D-84). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, restoreTag } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    await restoreTag(env.DB, String(params['id']), actorOf(request));
    return json({ ok: true });
  });
