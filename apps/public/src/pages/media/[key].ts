/**
 * GET/HEAD /media/:key — a public photo, video or caption file (MED-10).
 * Served only while its item is publicly visible and the file isn't
 * removed; otherwise the same 404 as an unknown key. With edge caching on
 * (M7 step 5, Train 8) the visibility verdict is kept under the public
 * change counter and the bytes by address (media.ts, edge-cache.ts): the
 * pipeline has confirmed the counter, so `edgeCacheFor` keys by it, or
 * gives null (live) when it is too old. Other websites can't show our files on their
 * pages (MED-11): checked first, the same for every key.
 *
 * With MEDIA_ORIGIN set (production, M7 step 4) this route answers on the
 * media host only; the pipeline turns /media/ on the public host into the
 * same 404 (ABU-03).
 */
import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';
import { PublicConfigSchema, loadConfig } from '@cg/core/config';
import {
  edgeCacheFor,
  hotlinkAllowed,
  hotlinkRefused,
  knownPublicVersion,
  mediaNotFound,
  publicReadStamp,
  servePublicMedia,
} from '@cg/core/public';
import { publicDb } from '../../lib/db.ts';

export const GET: APIRoute = async ({ params, request, locals }) => {
  const config = loadConfig(PublicConfigSchema, env);
  // Our own pages are on the public host; a file opened directly on the
  // media host asks for its ranges from there.
  const own = config.MEDIA_ORIGIN
    ? [config.PUBLIC_ORIGIN, config.MEDIA_ORIGIN]
    : [config.PUBLIC_ORIGIN];
  if (!hotlinkAllowed(request, own)) return hotlinkRefused();
  // Verdicts are keyed by the stamp this request's read session was opened
  // under (lane D), never a newer one another request confirmed meanwhile:
  // with read replication the verdict may come from a database copy that is
  // only that new.
  const edge = edgeCacheFor(
    config.EDGE_CACHE_SECONDS,
    waitUntil,
    undefined,
    publicReadStamp(locals, knownPublicVersion),
    Date.now,
    env.CF_VERSION_METADATA.id,
  );
  return (
    (await servePublicMedia(
      publicDb(locals),
      env.MEDIA_PUBLIC,
      String(params['key']),
      request,
      edge,
    )) ?? mediaNotFound()
  );
};

export const HEAD = GET;
