/** PUT /api/categories/:id/fields {fieldIds} — the fields a category picks, in order (D-79). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { actorOf, api, json, readJson, setCategoryFields } from '@cg/core/admin';

const Body = z.strictObject({ fieldIds: z.array(z.string()) });

export const PUT: APIRoute = ({ request, params }) =>
  api(async () => {
    const { fieldIds } = Body.parse(await readJson(request));
    await setCategoryFields(env.DB, String(params['id']), fieldIds, actorOf(request));
    return json({ ok: true });
  });
