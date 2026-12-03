/**
 * Public Worker entry point. Wraps Astro's handler in the public pipeline:
 * config validation, read-only methods, security headers, cookie stripping.
 * Also exports the per-visitor limiter's Durable Object class (D-105).
 */
import { handle } from '@astrojs/cloudflare/handler';
import { createPublicPipeline } from '@cg/core/public';

export { VisitorLimiter } from './lib/visitor-limiter.ts';

const fetch = createPublicPipeline<Env>(handle, { devServer: import.meta.env.DEV });

export default { fetch } satisfies ExportedHandler<Env>;
