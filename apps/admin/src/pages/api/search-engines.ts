/** POST /api/search-engines — sends every public address to search engines (IndexNow, D-220). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { AdminConfigSchema, actorOf, api, json, tellAboutEveryPage } from '@cg/core/admin';
import { loadConfig } from '@cg/core/config';

export const POST: APIRoute = ({ request }) =>
  api(async () => {
    const config = loadConfig(AdminConfigSchema, env);
    return json({ ok: true, ...(await tellAboutEveryPage(env.DB, config, actorOf(request))) });
  });
