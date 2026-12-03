/**
 * POST /api/items/:id/isbn {isbn} — look a book up on Open Library (ADM-14).
 * Answers what was found (or null) and the categories the book fields can
 * live on; nothing is changed until the owner fills the item (./fill).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { api, bookFieldHomes, json, lookupIsbn, readJson } from '@cg/core/admin';

const Body = z.strictObject({ isbn: z.string().max(40) });

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const { isbn } = Body.parse(await readJson(request));
    const homes = await bookFieldHomes(env.DB, String(params['id']));
    const found = await lookupIsbn(isbn, {
      site: env.SITE_DOMAIN || new URL(env.PUBLIC_ORIGIN).host,
      contact: env.LOOKUP_CONTACT || undefined,
    });
    return json({ found, homes });
  });
