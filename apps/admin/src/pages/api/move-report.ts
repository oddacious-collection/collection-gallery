/**
 * GET /api/move-report — the "what will move" report (M7 step 6) as a
 * spreadsheet download, dated, with an empty first column for keep or drop.
 * Reads only. CSV cells are formula-protected.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { moveReport, moveReportSheet } from '@cg/core/admin';
import { writeCsv } from '@cg/core/import';

export const GET: APIRoute = async () => {
  const report = await moveReport(env.DB);
  return new Response(writeCsv(moveReportSheet(report)), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="what-will-move-${report.madeAt.slice(0, 10)}.csv"`,
    },
  });
};
