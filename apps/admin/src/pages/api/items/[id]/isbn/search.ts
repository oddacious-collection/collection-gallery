/**
 * POST /api/items/:id/isbn/search {title?, author?, lccn?} — search Open
 * Library for a book without an ISBN (Train 5): a few candidates to pick from,
 * and the categories the book fields can live on. Nothing is changed until
 * the owner picks one and fills the item (./fill).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { api, bookFieldHomes, json, readJson, searchBooks } from '@cg/core/admin';

const Body = z.strictObject({
  title: z.string().max(300).optional(),
  author: z.string().max(300).optional(),
  lccn: z.string().max(40).optional(),
});

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = Body.parse(await readJson(request));
    const homes = await bookFieldHomes(env.DB, String(params['id']));
    const candidates = await searchBooks(body, {
      site: env.SITE_DOMAIN || new URL(env.PUBLIC_ORIGIN).host,
      contact: env.LOOKUP_CONTACT || undefined,
    });
    return json({ candidates, homes });
  });
