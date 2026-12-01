/** POST /api/tags/:id/merge {intoId} — merge this tag into another (D-84). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { actorOf, api, json, mergeTags, readJson } from '@cg/core/admin';

const Body = z.strictObject({ intoId: z.string().min(1).max(32) });

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const { intoId } = Body.parse(await readJson(request));
    const items = await mergeTags(env.DB, String(params['id']), intoId, actorOf(request));
    return json({ ok: true, items });
  });
