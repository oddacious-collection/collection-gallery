import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { robotsTxt } from '@cg/core/public';
import { absolute } from '../lib/site.ts';

// RGT-06, D-93: on production, search engines are welcome and AI-training
// crawlers are asked to stay away; staging and local must never be crawled.
export const GET: APIRoute = () =>
  new Response(robotsTxt(env.ENVIRONMENT === 'production', absolute('/sitemap.xml')), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
