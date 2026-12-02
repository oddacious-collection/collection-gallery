/**
 * PATCH  /api/tags/:id {name, combine?} — rename a tag; if another tag has
 *        that name, 409 with its item count, or with combine: move every item
 *        to it (the typed name survives) (D-84).
 * DELETE /api/tags/:id — move it to the trash (an unused tag is removed
 *        outright); ?purge=1 deletes a tag already in the trash for good.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import {
  actorOf,
  api,
  json,
  purgeTagNow,
  readJson,
  renameOrCombineTag,
  trashTag,
} from '@cg/core/admin';

const Body = z.strictObject({ name: z.string(), combine: z.boolean().optional() });

export const PATCH: APIRoute = ({ request, params }) =>
  api(async () => {
    const { name, combine } = Body.parse(await readJson(request));
    const result = await renameOrCombineTag(
      env.DB,
      String(params['id']),
      name,
      actorOf(request),
      combine ? { combine } : {},
    );
    return json(result);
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
