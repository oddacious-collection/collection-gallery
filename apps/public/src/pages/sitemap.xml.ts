import type { APIRoute } from 'astro';
import { listSitemap, sitemapPaths, sitemapXml } from '@cg/core/public';
import { absolute } from '../lib/site.ts';
import { mediaUrl } from '../lib/images.ts';
import { publicDb } from '../lib/db.ts';

/**
 * sitemap.xml (PUB-14, D-93): the home page (the list of every item,
 * D-NEW-C-1; the old `/items` redirects there), the collections, every public
 * category and every public item with its photos, each with the date its
 * visible content last changed, where that is known (D-219). Public data only (INV-1;
 * the leak suite crawls it). Served everywhere; only production's robots.txt
 * points search engines at it.
 */
export const GET: APIRoute = async ({ locals }) => {
  const data = await listSitemap(publicDb(locals));
  const entries = sitemapPaths(data).map((page) => ({
    loc: absolute(page.path),
    lastmod: page.changedAt,
    images: page.images.map((key) => ({ loc: absolute(mediaUrl(key)) })),
  }));
  return new Response(sitemapXml(entries), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      // No Cache-Control of its own, like the pages: the pipeline keeps it at
      // the edge under the public change counter (Train 8), so making an item
      // private makes the old copy unreachable within about 15 s (M1's 60 s).
    },
  });
};
