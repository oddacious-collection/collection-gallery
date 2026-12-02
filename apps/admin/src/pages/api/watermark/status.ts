/** GET /api/watermark/status — the photos and videos whose watermark is out of date (D-100). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { api, json, watermarkStatus } from '@cg/core/admin';
import { watermarkDefaults } from '../../../lib/watermark.ts';

export const GET: APIRoute = () =>
  api(async () => json(await watermarkStatus(env.DB, watermarkDefaults())));
