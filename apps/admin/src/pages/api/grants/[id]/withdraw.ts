/** POST /api/grants/:id/withdraw {withdrawnOn, note} — withdraw permission (D-99). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, readJson, withdrawGrant } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = (await readJson(request)) as Parameters<typeof withdrawGrant>[2];
    await withdrawGrant(env.DB, String(params['id']), body, actorOf(request));
    return json({ ok: true });
  });
