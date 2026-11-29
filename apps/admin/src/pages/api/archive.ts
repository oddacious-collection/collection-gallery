/**
 * GET /api/archive?part=N&at=<ISO>&fp=<fingerprint> — one part of the full
 * archive (IMP-07, D-72), streamed as a zip while it is built. `at` and `fp`
 * come from the archive page: the part is refused (409) if the collection's
 * files have changed since that page planned the parts.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { actorOf, archivePartStream, planArchive, recordArchiveDownload } from '@cg/core/admin';

const Query = z.strictObject({
  part: z.coerce.number().int().min(1).max(1000),
  at: z.iso.datetime(),
  fp: z.string().regex(/^[0-9a-f]{16}$/),
});

const text = (status: number, body: string) =>
  new Response(`${body}\n`, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });

export const GET: APIRoute = async ({ url, request }) => {
  const q = Query.safeParse(Object.fromEntries(url.searchParams));
  if (!q.success) return text(400, 'This download link is not valid. Open the Archive page again.');
  const at = new Date(q.data.at);
  if (at.getTime() > Date.now() + 60_000) return text(400, 'This download link is not valid.');

  const plan = await planArchive(env.DB, env.MEDIA_PRIVATE, at);
  if (plan.fingerprint !== q.data.fp) {
    return text(
      409,
      'Files in the collection have changed since the Archive page was opened (a file was deleted, renamed or moved). Open the Archive page again and download every part from there.',
    );
  }
  if (q.data.part > plan.parts.length) return text(404, 'There is no such part.');

  await recordArchiveDownload(env.DB, plan, q.data.part, actorOf(request));
  const stamp = plan.at.slice(0, 10);
  const name =
    plan.parts.length === 1
      ? `collection-archive-${stamp}.zip`
      : `collection-archive-${stamp}-part-${q.data.part}-of-${plan.parts.length}.zip`;
  return new Response(
    archivePartStream(env.DB, env.MEDIA_PRIVATE, plan, q.data.part, {
      siteName: `${env.OWNER_NAME}'s collection`,
    }),
    {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${name}"`,
        'cache-control': 'no-store',
      },
    },
  );
};
