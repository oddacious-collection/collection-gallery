/**
 * GET /media/captions/:id — download a video's caption file exactly as it was
 * uploaded (MED-12, D-65): owner only, always as a plain-text attachment.
 * `?version=previous`: the captions a save or removal replaced (Train 5).
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getCaptionsSource } from '@cg/core/admin';

export const GET: APIRoute = async ({ params, url }) => {
  const id = String(params['id']);
  const previous = url.searchParams.get('version') === 'previous';
  const object = await getCaptionsSource(env.DB, env, id, previous ? 'previous' : 'current');
  if (!object) return new Response('Not found\n', { status: 404 });
  return new Response(object.body, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-length': String(object.size),
      'content-disposition': `attachment; filename="captions-${id.toLowerCase()}${previous ? '-previous' : ''}.txt"`,
    },
  });
};
