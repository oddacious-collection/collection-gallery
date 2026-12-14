import type { APIRoute } from 'astro';
import { listRssItems, rssXml } from '@cg/core/public';
import { absolute, siteInfo } from '../lib/site.ts';
import { mediaUrl } from '../lib/images.ts';
import { publicDb } from '../lib/db.ts';

/**
 * rss.xml (D-NEW-P-2): the newest public items as an RSS 2.0 feed, linked
 * from every page's <head>. Public data only (INV-1; the leak suite crawls
 * it). No Cache-Control of its own, like the other pages: the edge cache
 * keeps it for at most 60 s, so hiding an item leaves the feed in time.
 */
export const GET: APIRoute = async ({ locals }) => {
  const [site, items] = await Promise.all([siteInfo(locals), listRssItems(publicDb(locals))]);
  const body = rssXml(
    {
      title: site.name,
      link: absolute('/'),
      description: `${site.owner}'s collection of collections.`,
      self: absolute('/rss.xml'),
    },
    items.map((item) => ({
      title: item.title,
      link: absolute(`/item/${encodeURIComponent(item.slug)}`),
      summary: item.summary,
      postedAt: item.postedAt,
      image: item.image
        ? {
            url: absolute(mediaUrl(item.image.key)),
            width: item.image.width,
            height: item.image.height,
            alt: item.image.alt,
          }
        : null,
    })),
  );
  return new Response(body, {
    headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' },
  });
};
