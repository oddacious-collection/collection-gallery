/**
 * PATCH  /api/fields/:id — rename, change type, choices or "several values" (D-78).
 * DELETE /api/fields/:id — delete a field that holds no values.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import {
  actorOf,
  api,
  deleteField,
  json,
  readJson,
  updateField,
  type FieldUpdateInput,
} from '@cg/core/admin';

export const PATCH: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = (await readJson(request)) as FieldUpdateInput;
    const field = await updateField(env.DB, String(params['id']), body, actorOf(request));
    return json({ id: field.id });
  });

export const DELETE: APIRoute = ({ request, params }) =>
  api(async () => {
    await deleteField(env.DB, String(params['id']), actorOf(request));
    return json({ ok: true });
  });
