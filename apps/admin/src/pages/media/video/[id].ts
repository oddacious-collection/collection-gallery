/**
 * GET /media/video/:id — a video's public file, for the caption editor on the
 * item editor (owner only, behind Access). Answers single-range requests,
 * which Safari needs to play and seek a video.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { serveEditorVideo } from '@cg/core/admin';

export const GET: APIRoute = async ({ params, request }) =>
  (await serveEditorVideo(env.DB, env, String(params['id']), request)) ??
  new Response('Not found\n', { status: 404 });
