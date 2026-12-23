/**
 * The posting queue, one item (D-222).
 * POST /api/queue/:id — the owner approves this draft: it joins the queue.
 * DELETE /api/queue/:id — takes it out; it stays a draft.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { actorOf, api, approveOne, json, removeFromQueue } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const id = String(params['id']);
    await approveOne(env.DB, id, actorOf(request));
    return json({ id });
  });

export const DELETE: APIRoute = ({ request, params }) =>
  api(async () => {
    const id = String(params['id']);
    await removeFromQueue(env.DB, id, actorOf(request));
    return json({ id });
  });
