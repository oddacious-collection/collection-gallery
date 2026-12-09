/**
 * GET /api/security/export?kind=requests|findings&from=YYYY-MM-DD&to=YYYY-MM-DD[&visitor=…]
 * — the security log as a CSV download, with IP addresses (owner decision
 * 2026-12-09, amending D-98 and D-118 (1)). Same-origin only, recorded as a
 * finding before the file is made, streamed, `Cache-Control: no-store`.
 * Everything is in `securityLogExport` (core), where it is tested.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { securityLogExport } from '@cg/core/admin';

export const GET: APIRoute = ({ request }) => securityLogExport(env.SECLOG, request);
