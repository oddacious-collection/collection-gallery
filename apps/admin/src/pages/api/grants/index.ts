/** POST /api/grants — record a permission grant (ADM-17), optionally from a message. */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, createGrant, json, readJson, type GrantCreateInput } from '@cg/core/admin';

export const POST: APIRoute = ({ request }) =>
  api(async () => {
    const body = (await readJson(request)) as GrantCreateInput;
    return json(await createGrant(env.DB, body, actorOf(request)), 201);
  });
