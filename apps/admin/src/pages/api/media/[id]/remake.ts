/**
 * Re-making a photo's or video's public files with the current watermark (D-100).
 * GET  /api/media/:id/remake — what to draw, and for a video its poster time.
 * POST /api/media/:id/remake — start: a photo with no body; a video with the
 *      new public file's {width, height, durationS, hasAudio, videoBytes}.
 * The browser then uploads the parts (/api/uploads/:uploadId/...) and
 * finishes with /api/uploads/:uploadId/finalize {watermark}.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import {
  VideoRemakeBegin,
  api,
  beginRemake,
  beginVideoRemake,
  json,
  readJson,
  remakeInfo,
} from '@cg/core/admin';
import { watermarkDefaults } from '../../../../lib/watermark.ts';

export const GET: APIRoute = ({ params }) =>
  api(async () => json(await remakeInfo(env.DB, String(params['id']), watermarkDefaults())));

export const POST: APIRoute = ({ params, request }) =>
  api(async () => {
    const id = String(params['id']);
    const info = await remakeInfo(env.DB, id, watermarkDefaults());
    if (info.kind === 'video') {
      const began = await beginVideoRemake(
        env.DB,
        env,
        id,
        VideoRemakeBegin.parse(await readJson(request)),
      );
      return json({ ...began, watermark: info.watermark }, 201);
    }
    return json(await beginRemake(env.DB, id, watermarkDefaults()), 201);
  });
