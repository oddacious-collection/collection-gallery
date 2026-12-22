/** PUT /api/categories/:id/cover {mediaId} — choose a category's cover photo; null: automatic (D-214). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import type { z } from 'zod';
import {
  actorOf,
  api,
  json,
  readJson,
  setCategoryCover,
  type CategoryCoverInput,
} from '@cg/core/admin';

export const PUT: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = (await readJson(request)) as z.input<typeof CategoryCoverInput>;
    await setCategoryCover(env.DB, String(params['id']), body, actorOf(request));
    return json({ ok: true });
  });
