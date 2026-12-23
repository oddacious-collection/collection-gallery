/**
 * GET/HEAD /media/:key — a public photo, video or caption file (MED-10).
 * Served only while its item is publicly visible and the file isn't
 * removed; otherwise the same 404 as an unknown key. With edge caching on
 * (M7 step 5, Train 8) the visibility verdict is kept under the public
 * change counter and the bytes by address (media.ts, edge-cache.ts): the
 * pipeline has confirmed the counter, so `edgeCacheFor` keys by it, or
 * gives null (live) when it is too old. Other websites can't show our files on their
 * pages (MED-11): checked first, the same for every key. Google's and Bing's
 * result pages may show photos (D-218): those answers carry a note for the
 * pipeline, set here on the answer only, after anything was stored.
 *
 * With MEDIA_ORIGIN set (production, M7 step 4) this route answers on the
 * media host only; the pipeline turns /media/ on the public host into the
 * same 404 (ABU-03).
 */
import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';
import { PublicConfigSchema, loadConfig } from '@cg/core/config';
import {
  SEARCH_PHOTO_HEADER,
  edgeCacheFor,
  fromSearchResults,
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
  const allowed = hotlinkAllowed(request, own);
  const search = fromSearchResults(request);
  if (!allowed && !search) return hotlinkRefused();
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
  const file = await servePublicMedia(
    publicDb(locals),
    env.MEDIA_PUBLIC,
    String(params['key']),
    request,
    edge,
    search,
  );
  if (!file) return mediaNotFound();
  // A new Response: its headers are this answer's alone.
  if (search && file.status !== 403) {
    const out = new Response(file.body, file);
    out.headers.set(SEARCH_PHOTO_HEADER, '1');
    return out;
  }
  return file;
};

export const HEAD = GET;
