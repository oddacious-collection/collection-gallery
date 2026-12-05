/**
 * POST /api/items/:id/acquired — "I got it" for a wishlist item (ADM-11,
 * D-80): a new draft with its text, categories, tags and fields but no
 * photos; the wishlist entry goes to the trash. Answers the new draft's id.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { acquireWishlistItem, actorOf, api, json } from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const id = await acquireWishlistItem(env.DB, String(params['id']), actorOf(request));
    return json({ id });
  });
