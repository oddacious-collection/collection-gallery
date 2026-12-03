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
  purgeOldMessages,
  purgeOldSecurityEvents,
  purgeOldLikes,
  purgeOldVisitorText,
  purgeExpiredTrash,
  purgeRemovedInbox,
  purgeRemovedDocuments,
  purgeRemovedMedia,
} from '@cg/core/admin';
import { logEvent } from '@cg/core/errors';
import { createDevPipeline } from './dev-only.ts';

// `import.meta.env.DEV` is a build-time constant: true only under `astro dev`.
// In every build it is `false`, so the dev pipeline is removed from the bundle
// (verified by `npm run check:bundle`).
const fetch = import.meta.env.DEV
  ? createDevPipeline<Env>(handle)
  : createAdminPipeline<Env>(handle);

/**
 * The daily jobs, each on its own: one that fails (an R2 hiccup, say) is
 * logged and the rest still run, so the privacy deletions never wait on
 * an unrelated failure (M6 review). Privacy deletions go first.
 */
const DAILY: Array<[string, (env: Env) => Promise<unknown>]> = [
  // Like hashes and their daily secrets after 48 hours (ANL-03).
  ['likes', (env) => purgeOldLikes(env.DB)],
  // Searches that found nothing and not-found addresses after 90 days (D-106).
  ['visitor_text', (env) => purgeOldVisitorText(env.DB)],
  // Security events older than 12 months (D-98, D-103).
  ['security_events', (env) => purgeOldSecurityEvents(env.DB)],
  // Contact messages 180 days after their last activity, unless linked to a grant (CON-06).
  ['messages', (env) => purgeOldMessages(env.DB)],
  ['trash', (env) => purgeExpiredTrash(env.DB, env)],
  ['media', (env) => purgeRemovedMedia(env.DB, env)],
  ['documents', (env) => purgeRemovedDocuments(env.DB, env)],
  ['inbox', (env) => purgeRemovedInbox(env.DB, env)],
  ['uploads', (env) => cleanupStaleUploads(env.DB, env)],
  ['tag_trash', (env) => purgeExpiredTagTrash(env.DB)],
];

const scheduled: ExportedHandlerScheduledHandler<Env> = async (_controller, env, ctx) => {
  ctx.waitUntil(
    (async () => {
      const failed: string[] = [];
      for (const [name, job] of DAILY) {
        try {
          await job(env);
        } catch (err) {
          failed.push(name);
          logEvent('error', 'daily_job_failed', {
            job: name,
            error: err instanceof Error ? err.name : 'error',
          });
        }
      }
      // The run still shows as failed in Cloudflare's cron history.
      if (failed.length > 0) throw new Error(`daily jobs failed: ${failed.join(', ')}`);
    })(),
  );
};

export default { fetch, scheduled } satisfies ExportedHandler<Env>;
