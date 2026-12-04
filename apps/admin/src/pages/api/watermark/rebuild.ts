/**
 * Rebuilding every public file from the masters (M7 step 6; D-100's re-make
 * for all, not only out-of-date ones).
 * GET  /api/watermark/rebuild — what's left, and since when.
 * POST /api/watermark/rebuild {restart?} — start the rebuild (or carry on with
 *      the one already started; `restart` starts again from now) and return
 *      the photos and videos still to make. The browser then re-makes each
 *      one (/api/media/:id/remake ...), exactly as for an out-of-date watermark.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { actorOf, api, json, readJson, rebuildStatus, startRebuild } from '@cg/core/admin';

const Body = z.strictObject({ restart: z.boolean().optional() });

export const GET: APIRoute = () =>
  api(async () => json(await rebuildStatus(env.DB, env.ENVIRONMENT)));

export const POST: APIRoute = ({ request }) =>
  api(async () => {
    const { restart = false } = Body.parse(await readJson(request));
    return json(await startRebuild(env.DB, env.ENVIRONMENT, restart, actorOf(request)));
  });
