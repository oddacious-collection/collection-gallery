/**
 * GET /documents/:id — download a collector document (ADM-13, ABU-04):
 * owner only, always as an attachment, never shown inline. The pipeline adds
 * `nosniff` and a sandboxed CSP to every download.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getDocumentObject } from '@cg/core/admin';

/** RFC 6266/5987: an ASCII fallback plus the exact name, encoded. */
function disposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export const GET: APIRoute = async ({ params }) => {
  const found = await getDocumentObject(env.DB, env, String(params['id']));
  if (!found) return new Response('Not found\n', { status: 404 });
  return new Response(found.object.body, {
    headers: {
      'content-type': found.row.mime,
      'content-length': String(found.object.size),
      'content-disposition': disposition(found.row.filename),
    },
  });
};
