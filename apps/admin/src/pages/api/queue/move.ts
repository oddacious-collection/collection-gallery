/** POST /api/queue/move {itemId, to} — moves a waiting item; answers with the new order (D-222). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { QueueMove, actorOf, api, json, moveInQueue, readJson } from '@cg/core/admin';

export const POST: APIRoute = ({ request }) =>
  api(async () => {
    const input = QueueMove.parse(await readJson(request));
    return json({ order: await moveInQueue(env.DB, input, actorOf(request)) });
  });
