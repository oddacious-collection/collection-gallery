/**
 * POST /api/items/:id/suggest {title, description, includePhoto} — AI
 * suggestions for the item's tags and categories (Suggest tags, Train 1
 * lane E). Answers {available: true, tags, categories, photo} or
 * {available: false}; nothing is changed. The photo, when asked for, is read
 * from R2 by the server; the item's Notes are never read or sent.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { SuggestRequest, api, json, readJson, suggestForItem } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const input = SuggestRequest.parse(await readJson(request));
    const result = await suggestForItem(
      { db: env.DB, ai: env.AI, limiter: env.AI_LIMITER, media: env.MEDIA_PUBLIC },
      String(params['id']),
      input,
    );
    return json(result);
  });
