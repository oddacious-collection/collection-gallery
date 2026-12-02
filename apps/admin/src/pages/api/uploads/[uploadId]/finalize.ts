/**
 * POST /api/uploads/:uploadId/finalize {altText?, sourceHash?, watermark?} —
 * finish a photo or video upload (sourceHash: the importer's SHA-256 of the
 * source file, D-70; watermark: the text the browser drew, D-100): attach it
 * to its item, put it in the inbox (D-55), or, for a re-make, swap in the new
 * public files.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import {
  actorOf,
  api,
  DrawnWatermark,
  finalizeInboxUpload,
  finalizeRemakeUpload,
  isRemakeUpload,
  finalizeUpload,
  json,
  readJson,
  uploadTarget,
  SOURCE_HASH_PATTERN,
} from '@cg/core/admin';

const Body = z.strictObject({
  altText: z.string().optional(),
  sourceHash: z.string().regex(SOURCE_HASH_PATTERN).optional(),
  watermark: DrawnWatermark.optional(),
  posterTimeS: z.number().min(0).max(3600).optional(),
});

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const {
      altText,
      sourceHash,
      watermark = null,
      posterTimeS,
    } = Body.parse(await readJson(request));
    const uploadId = String(params['uploadId']);
    const actor = actorOf(request);
    if (await isRemakeUpload(env.DB, uploadId)) {
      return json(await finalizeRemakeUpload(env.DB, env, uploadId, watermark, actor), 200);
    }
    if ((await uploadTarget(env.DB, uploadId)) === 'inbox') {
      return json(
        await finalizeInboxUpload(env.DB, env, uploadId, actor, new Date(), watermark),
        201,
      );
    }
    return json(
      await finalizeUpload(env.DB, env, uploadId, altText ?? '', actor, new Date(), {
        ...(sourceHash ? { sourceHash } : {}),
        watermark,
        ...(posterTimeS !== undefined ? { posterTimeS } : {}),
      }),
      201,
    );
  });
