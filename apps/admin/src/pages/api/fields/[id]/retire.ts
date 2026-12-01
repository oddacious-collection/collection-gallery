/** POST /api/fields/:id/retire {retired} — retire a field or bring it back (D-78). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { actorOf, api, json, readJson, setFieldRetired } from '@cg/core/admin';

const Body = z.strictObject({ retired: z.boolean() });

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const { retired } = Body.parse(await readJson(request));
    await setFieldRetired(env.DB, String(params['id']), retired, actorOf(request));
    return json({ ok: true });
  });
