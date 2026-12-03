/**
 * POST /api/security/:id/lift — lift the limit of the visitor behind event :id
 * (D-103, D-105). For search, Surprise me and likes, the visitor's limiter
 * object in the public Worker is asked to forget that action first.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import {
  type VisitorLimiterLift,
  actorOf,
  api,
  json,
  liftLimit,
  limiterName,
} from '@cg/core/admin';

// The binding is to another Worker's class, so its stub isn't typed here; it
// answers the one method the admin uses.
const limiter = (visitor: string) =>
  env.VISITOR_LIMITER.getByName(limiterName(visitor)) as unknown as VisitorLimiterLift;

export const POST: APIRoute = ({ request, params }) =>
  api(async () => {
    const lifted = await liftLimit(env.DB, String(params['id']), actorOf(request), { limiter });
    return json({ ok: true, ...lifted });
  });
