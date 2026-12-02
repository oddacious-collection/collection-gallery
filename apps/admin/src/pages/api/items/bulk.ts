/**
 * POST /api/items/bulk {ids, action, ...} — one action on up to 50 ticked
 * items (ADM-09, D-85); each succeeds or fails on its own. See BULK_ACTIONS.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { BulkAction, actorOf, api, bulkItems, json, readJson } from '@cg/core/admin';

export const POST: APIRoute = ({ request }) =>
  api(async () => {
    const input = BulkAction.parse(await readJson(request));
    return json({ results: await bulkItems(env.DB, input, actorOf(request)) });
  });
