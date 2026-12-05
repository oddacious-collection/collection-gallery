/**
 * GET/HEAD /media/:key — a public photo file (MED-10). Served only while its
 * item is publicly visible and the photo isn't removed; otherwise the same
 * 404 as an unknown key. No edge caching in M1 (D-45). Other websites can't
 * show our files on their pages (MED-11): checked first, the same for every key.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { hotlinkAllowed, hotlinkRefused, servePublicMedia } from '@cg/core/public';

const notFound = () =>
  new Response('Not found\n', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });

export const GET: APIRoute = async ({ params, request }) => {
  if (!hotlinkAllowed(request, [env.PUBLIC_ORIGIN])) return hotlinkRefused();
  return (
    (await servePublicMedia(env.DB, env.MEDIA_PUBLIC, String(params['key']), request)) ?? notFound()
  );
};

export const HEAD = GET;
