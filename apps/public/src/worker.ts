/**
 * Public Worker entry point. Wraps Astro's handler in the public pipeline:
 * config validation, read-only methods, security headers, cookie stripping.
 * Also exports the "Surprise me" limiter's Durable Object class (D-104).
 */
import { handle } from '@astrojs/cloudflare/handler';
import { createPublicPipeline } from '@cg/core/public';

export { ShuffleLimiter } from './lib/shuffle-limiter.ts';

const fetch = createPublicPipeline<Env>(handle, { devServer: import.meta.env.DEV });

export default { fetch } satisfies ExportedHandler<Env>;
