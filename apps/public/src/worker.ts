/**
 * Public Worker entry point. Wraps Astro's handler in the public pipeline:
 * config validation, read-only methods, security headers, cookie stripping,
 * counting feature use (analytics.ts: daily counts only, no visitor data)
 * and the security log of every request (seclog.ts, D-98).
 * Also exports the per-visitor limiter's Durable Object class (D-105).
 */
import { handle } from '@astrojs/cloudflare/handler';
import { createPublicPipeline } from '@cg/core/public';

export { VisitorLimiter } from './lib/visitor-limiter.ts';

const fetch = createPublicPipeline<Env>(handle, {
  devServer: import.meta.env.DEV,
  // Feature use and not-found addresses are counted after each answer (M6).
  // Per visitor, at most COUNT_LIMITER's rate is counted (M6 review).
  analytics: (env) => ({ db: env.DB, limiter: env.COUNT_LIMITER }),
  // The public change counter (Train 8, I-1), confirmed once per request.
  publicVersion: (env) => ({ db: env.DB }),
  // Rec. 5 (Train 8): uncached renders per visitor (production 120 a minute).
  renderLimiter: (env) => env.RENDER_LIMITER,
  // Cache keys include the deployed version, so a deploy invalidates copies.
  deployVersion: (env) => env.CF_VERSION_METADATA.id,
  // The security log's every-request tier (D-98, M7 step 2), in its own
  // database; per visitor, a logging allowance a minute, then one summary
  // row a minute.
  requestLog: (env) => ({
    db: env.SECLOG,
    allowance: env.LOG_LIMITER,
    summary: env.LOG_SUMMARY_LIMITER,
  }),
});

export default { fetch } satisfies ExportedHandler<Env>;
