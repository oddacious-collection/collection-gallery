/**
 * Admin Worker entry point. Every request (pages, API and — because of
 * `run_worker_first` — static assets) goes through the admin pipeline, which
 * validates the Cloudflare Access JWT before anything else runs (SEC-03).
 *
 * The daily Cron Trigger purges items, photos and tags (D-84) that have been in the
 * trash for more than 30 days (ADM-04).
 */
import { handle } from '@astrojs/cloudflare/handler';
import {
  cleanupStaleUploads,
  createAdminPipeline,
  purgeExpiredTagTrash,
  purgeExpiredTrash,
  purgeRemovedInbox,
  purgeRemovedMedia,
} from '@cg/core/admin';
import { createDevPipeline } from './dev-only.ts';

// `import.meta.env.DEV` is a build-time constant: true only under `astro dev`.
// In every build it is `false`, so the dev pipeline is removed from the bundle
// (verified by `npm run check:bundle`).
const fetch = import.meta.env.DEV
  ? createDevPipeline<Env>(handle)
  : createAdminPipeline<Env>(handle);

const scheduled: ExportedHandlerScheduledHandler<Env> = async (_controller, env, ctx) => {
  ctx.waitUntil(
    (async () => {
      await purgeExpiredTrash(env.DB, env);
      await purgeRemovedMedia(env.DB, env);
      await purgeRemovedInbox(env.DB, env);
      await cleanupStaleUploads(env.DB, env);
      await purgeExpiredTagTrash(env.DB);
    })(),
  );
};

export default { fetch, scheduled } satisfies ExportedHandler<Env>;
