/**
 * PATCH  /api/tags/:id {name}     — rename a tag (D-84).
 * DELETE /api/tags/:id            — move it to the trash; ?purge=1 deletes a
 *                                   tag already in the trash for good.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { actorOf, api, json, purgeTagNow, readJson, renameTag, trashTag } from '@cg/core/admin';

const Body = z.strictObject({ name: z.string() });

export const PATCH: APIRoute = ({ request, params }) =>
  api(async () => {
    const { name } = Body.parse(await readJson(request));
    const tag = await renameTag(env.DB, String(params['id']), name, actorOf(request));
    return json({ id: tag.id, slug: tag.slug });
  });

export const DELETE: APIRoute = ({ request, params, url }) =>
  api(async () => {
    const id = String(params['id']);
    if (url.searchParams.get('purge') === '1') {
      await purgeTagNow(env.DB, id, actorOf(request));
      return json({ ok: true });
    }
    const items = await trashTag(env.DB, id, actorOf(request));
    return json({ ok: true, items });
  });
