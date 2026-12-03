/**
 * POST /api/items/:id/documents — attach a document (ADM-13): the raw file
 * as the body, its name in `x-cg-filename` (URL-encoded) and, optionally,
 * the provenance event in `x-cg-event`. PDF, JPEG, PNG or WebP up to 25 MB;
 * what it is comes from its bytes, and pictures lose their metadata.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import {
  DOCUMENT_MAX_BYTES,
  DomainError,
  actorOf,
  addDocument,
  api,
  json,
  readBody,
} from '@cg/core/admin';

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const declared = request.headers.get('content-length');
    if (declared === null || !/^\d+$/.test(declared)) {
      throw new DomainError('invalid', { reason: 'length_required' });
    }
    let filename: string;
    try {
      filename = decodeURIComponent(request.headers.get('x-cg-filename') ?? '');
    } catch {
      filename = '';
    }
    const event = request.headers.get('x-cg-event');
    const bytes = await readBody(request, DOCUMENT_MAX_BYTES, 'document_too_large');
    const row = await addDocument(
      env.DB,
      env,
      String(params['id']),
      { filename, provenanceEventId: event ? event : null },
      bytes,
      actorOf(request),
    );
    return json(row, 201);
  });
