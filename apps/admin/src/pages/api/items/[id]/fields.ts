/**
 * PUT /api/items/:id/fields {<field id>: value or [values]} — set an item's
 * custom field values; an empty value removes it (D-78, D-79).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import {
  actorOf,
  api,
  json,
  readJson,
  setItemFieldValues,
  type ItemFieldsInputType,
} from '@cg/core/admin';

export const PUT: APIRoute = ({ request, params }) =>
  api(async () => {
    const body = (await readJson(request)) as ItemFieldsInputType;
    await setItemFieldValues(env.DB, String(params['id']), body, actorOf(request));
    return json({ ok: true });
  });
