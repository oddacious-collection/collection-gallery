/** PUT /api/queue {perDay, hour, timezone} — the posting queue's schedule (D-222). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, json, readJson, saveQueueSchedule } from '@cg/core/admin';
import type { QueueScheduleInput } from '@cg/core/admin';
import type { z } from 'zod';

export const PUT: APIRoute = ({ request }) =>
  api(async () => {
    // Checked by saveQueueSchedule itself.
    const input = (await readJson(request)) as z.input<typeof QueueScheduleInput>;
    await saveQueueSchedule(env.DB, input, actorOf(request));
    return json({ ok: true });
  });
