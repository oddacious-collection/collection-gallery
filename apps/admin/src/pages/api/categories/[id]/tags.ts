/** PUT /api/categories/:id/tags {tags} — the tags a category suggests for its items, in order (D-91). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { actorOf, api, json, readJson, setCategoryTagNames } from '@cg/core/admin';

const Body = z.strictObject({ tags: z.array(z.string()) });

export const PUT: APIRoute = ({ request, params }) =>
  api(async () => {
    const { tags } = Body.parse(await readJson(request));
    const saved = await setCategoryTagNames(env.DB, String(params['id']), tags, actorOf(request));
    return json({ ok: true, tags: saved });
  });
