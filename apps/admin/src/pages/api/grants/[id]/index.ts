/** PATCH /api/grants/:id — change a grant (only the fields given; ADM-17). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, readJson, updateGrant, type GrantUpdateInput } from '@cg/core/admin';

export const PATCH: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = (await readJson(request)) as GrantUpdateInput;
    await updateGrant(env.DB, String(params['id']), body, actorOf(request));
    return json({ ok: true });
  });
