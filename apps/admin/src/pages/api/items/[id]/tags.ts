/**
 * PUT /api/items/:id/tags {tags} — replace an item's tags by name. A name
 * whose tag is in the trash restores it; `note` then says so.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { actorOf, api, json, readJson, restoredNote, setItemTags } from '@cg/core/admin';

const Body = z.strictObject({ tags: z.array(z.string()) });

export const PUT: APIRoute = ({ request, params }) =>
  api(async () => {
    const { tags } = Body.parse(await readJson(request));
    const { restored } = await setItemTags(env.DB, String(params['id']), tags, actorOf(request));
    const note = restoredNote(restored);
    return json({ ok: true, ...(note ? { note } : {}) });
  });
