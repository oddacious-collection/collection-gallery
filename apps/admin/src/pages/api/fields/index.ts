/** POST /api/fields — define a custom field (ADM-08, D-79). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, createField, json, readJson, type FieldCreateInput } from '@cg/core/admin';

export const POST: APIRoute = ({ request }) =>
  api(async () => {
    const body = (await readJson(request)) as FieldCreateInput;
    const field = await createField(env.DB, body, actorOf(request));
    return json({ id: field.id });
  });
