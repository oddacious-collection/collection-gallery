/**
 * Public Worker entry point. Wraps Astro's handler in the public pipeline:
 * config validation, read-only methods, security headers, cookie stripping,
 * and counting feature use (analytics.ts: daily counts only, no visitor data).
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
});

export default { fetch } satisfies ExportedHandler<Env>;
