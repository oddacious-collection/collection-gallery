/**
 * PUT /api/items/:id/fix {note} — mark the item "Needs fixing", or change the note.
 * DELETE /api/items/:id/fix — tick the mark off ("Fixed").
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import {
  FixMarkInput,
  actorOf,
  api,
  clearFixMark,
  json,
  readJson,
  setFixMark,
} from '@cg/core/admin';

export const PUT: APIRoute = ({ request, params }) =>
  api(async () => {
    const { note } = FixMarkInput.parse(await readJson(request));
    const mark = await setFixMark(env.DB, String(params['id']), note, actorOf(request));
    return json({ marked: true, ...mark });
  });

export const DELETE: APIRoute = ({ request, params }) =>
  api(async () => {
    await clearFixMark(env.DB, String(params['id']), actorOf(request));
    return json({ marked: false });
  });
