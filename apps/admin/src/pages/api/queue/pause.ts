/** POST /api/queue/pause {paused} — stops or resumes the posting queue (D-222). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { actorOf, api, json, readJson, setQueuePaused } from '@cg/core/admin';

const Body = z.strictObject({ paused: z.boolean() });

export const POST: APIRoute = ({ request }) =>
  api(async () => {
    const { paused } = Body.parse(await readJson(request));
    await setQueuePaused(env.DB, paused, actorOf(request));
    return json({ paused });
  });
