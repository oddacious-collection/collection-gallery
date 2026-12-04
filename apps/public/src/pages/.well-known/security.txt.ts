import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { securityTxt } from '@cg/core/public';

// SEC-15: how to report a security problem (RFC 9116). Served on every
// environment; staging stays behind Access, so only production is seen.
export const GET: APIRoute = () =>
  new Response(securityTxt(env.PUBLIC_ORIGIN), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
