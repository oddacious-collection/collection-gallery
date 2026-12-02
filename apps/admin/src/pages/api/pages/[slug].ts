/**
 * PUT    /api/pages/:slug {title, body} — save the text of About, Using my
 *        photos or Privacy (PUB-12).
 * DELETE /api/pages/:slug — forget it, so the default text shows again.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, readJson, resetPage, savePage } from '@cg/core/admin';

export const PUT: APIRoute = ({ request, params }) =>
  api(async () => {
    await savePage(env.DB, String(params['slug']), await readJson(request), actorOf(request));
    return json({ ok: true });
  });

export const DELETE: APIRoute = ({ request, params }) =>
  api(async () => {
    await resetPage(env.DB, String(params['slug']), actorOf(request));
    return json({ ok: true });
  });
