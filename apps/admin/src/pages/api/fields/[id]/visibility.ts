/**
 * POST /api/fields/:id/visibility {visibility, count} — public or admin-only.
 * Making it public needs `count`: the public items that will start showing it,
 * as the owner was shown (D-78).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { actorOf, api, json, readJson, setFieldVisibility } from '@cg/core/admin';

const Body = z.strictObject({
  visibility: z.enum(['public', 'admin']),
  count: z.number().int().min(0).nullable().default(null),
});

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const { visibility, count } = Body.parse(await readJson(request));
    await setFieldVisibility(env.DB, String(params['id']), visibility, count, actorOf(request));
    return json({ ok: true });
  });
