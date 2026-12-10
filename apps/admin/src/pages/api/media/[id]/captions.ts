/**
 * GET    /api/media/:id/captions — the captions as plain text, for editing
 *        them in place on the item editor.
 * PUT    /api/media/:id/captions — add or replace a video's captions: the raw
 *        .txt, .vtt or .srt file, or the edited text, as the body (MED-12, D-65).
 * POST   /api/media/:id/captions {"restore":"previous"} — bring back the
 *        captions a save or removal replaced (checked again, new keys).
 * DELETE /api/media/:id/captions — remove them (kept as the previous version).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import {
  CAPTIONS_MAX_BYTES,
  DomainError,
  actorOf,
  api,
  getCaptionsForEditing,
  json,
  readBody,
  readJson,
  removeVideoCaptions,
  restorePreviousCaptions,
  setVideoCaptions,
} from '@cg/core/admin';

const Restore = z.strictObject({ restore: z.literal('previous') });

export const GET: APIRoute = ({ params }) =>
  api(async () => json(await getCaptionsForEditing(env.DB, env, String(params['id']))));

export const PUT: APIRoute = ({ request, params }) =>
  api(async () => {
    const declared = request.headers.get('content-length');
    if (declared === null || !/^\d+$/.test(declared)) {
      throw new DomainError('invalid', { reason: 'length_required' });
    }
    if (Number(declared) > CAPTIONS_MAX_BYTES) {
      throw new DomainError('invalid', { reason: 'captions_too_large' });
    }
    const bytes = await readBody(request, CAPTIONS_MAX_BYTES, 'captions_too_large');
    return json(await setVideoCaptions(env.DB, env, String(params['id']), bytes, actorOf(request)));
  });

export const DELETE: APIRoute = ({ request, params }) =>
  api(async () => {
    await removeVideoCaptions(env.DB, env, String(params['id']), actorOf(request));
    return json({ ok: true });
  });

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    Restore.parse(await readJson(request));
    return json(await restorePreviousCaptions(env.DB, env, String(params['id']), actorOf(request)));
  });
