/** PUT /api/settings {…any subset} — site settings (ADM-15, M5). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, readJson, updateSettings } from '@cg/core/admin';

export const PUT: APIRoute = ({ request }) =>
  api(async () => {
    const changed = await updateSettings(env.DB, await readJson(request), actorOf(request));
    return json({ ok: true, changed });
  });
