/**
 * Admin Worker entry point. Every request (pages, API and — because of
 * `run_worker_first` — static assets) goes through the admin pipeline, which
 * validates the Cloudflare Access JWT before anything else runs (SEC-03).
 *
 * The daily Cron Trigger purges items, photos and tags (D-84) that have been in the
 * trash for more than 30 days (ADM-04), and the security log's old rows; it
 * also sends the security log's daily digest. The hourly one runs the
 * security log's detections (M7 step 2), posts what is due from the posting
 * queue (Train 19, D-222), then notes which public pages changed and tells
 * search engines (Train 18, D-219, D-220).
 */
import { handle } from '@astrojs/cloudflare/handler';
import {
  AdminConfigSchema,
  alertSender,
  checkLogSize,
  cleanupStaleUploads,
  createAdminPipeline,
  postFromQueue,
  purgeRequestLog,
  runDetections,
  searchEnginesHourly,
  sendDigest,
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
import { loadConfig } from '@cg/core/config';
import { logEvent } from '@cg/core/errors';
import { createDevPipeline } from './dev-only.ts';

// `import.meta.env.DEV` is a build-time constant: true only under `astro dev`.
// In every build it is `false`, so the dev pipeline is removed from the bundle
// (verified by `npm run check:bundle`).
const fetch = import.meta.env.DEV
  ? createDevPipeline<Env>(handle)
  : createAdminPipeline<Env>(handle, {
      // The security log's every-request tier (D-98, M7 step 2).
      requestLog: (env) => ({
        db: env.SECLOG,
        allowance: env.LOG_LIMITER,
        summary: env.LOG_SUMMARY_LIMITER,
      }),
    });

/** The owner's alert emails (security log), from the admin's configuration. */
const alerts = (env: Env) => alertSender(env.EMAIL, loadConfig(AdminConfigSchema, env));

/**
 * The daily jobs, each on its own: one that fails (an R2 hiccup, say) is
 * logged and the rest still run, so the privacy deletions never wait on
 * an unrelated failure (M6 review). Privacy deletions go first.
 */
const DAILY: Array<[string, (env: Env) => Promise<unknown>]> = [
  // Like hashes and their daily secrets after 48 hours (ANL-03).
  ['likes', (env) => purgeOldLikes(env.DB)],
  // Searches that found nothing after 90 days (D-106).
  ['visitor_text', (env) => purgeOldVisitorText(env.DB)],
  // Security events older than 12 months (D-98, D-103).
  ['security_events', (env) => purgeOldSecurityEvents(env.DB)],
  // The every-request log after 90 days, its findings after 12 months (D-98).
  ['request_log', (env) => purgeRequestLog(env.SECLOG)],
  // The security log's findings not yet emailed, in one email (M7 step 2),
  // with the public site's error count for the last 24 hours.
  ['security_digest', (env) => sendDigest(env.SECLOG, alerts(env))],
  // A warning before the log's database gets near D1's 10 GB (M7 review).
  ['security_log_size', (env) => checkLogSize(env.SECLOG, alerts(env))],
  // Contact messages 180 days after their last activity, unless linked to a grant (CON-06).
  ['messages', (env) => purgeOldMessages(env.DB)],
  ['trash', (env) => purgeExpiredTrash(env.DB, env)],
  ['media', (env) => purgeRemovedMedia(env.DB, env)],
  ['documents', (env) => purgeRemovedDocuments(env.DB, env)],
  ['inbox', (env) => purgeRemovedInbox(env.DB, env)],
  ['uploads', (env) => cleanupStaleUploads(env.DB, env)],
  ['tag_trash', (env) => purgeExpiredTagTrash(env.DB)],
];

/**
 * Every hour: the security log's detections (b)–(e) over the last few hours; an
 * attack path answered is emailed at once. Then the posting queue, before the
 * public pages' change dates and, on production only, IndexNow
 * (search-engines.ts), so a new post is in the same hour's news.
 */
const HOURLY: Array<[string, (env: Env) => Promise<unknown>]> = [
  ['detections', (env) => runDetections(env.SECLOG, env.DB, new Date(), alerts(env))],
  ['posting_queue', (env) => postFromQueue(env.DB)],
  ['search_engines', (env) => searchEnginesHourly(env.DB, loadConfig(AdminConfigSchema, env))],
];
/** Must match the hourly schedule in wrangler.jsonc, and QUEUE_RUN_MINUTE (post-schedule.ts). */
const HOURLY_CRON = '47 * * * *';

const scheduled: ExportedHandlerScheduledHandler<Env> = async (controller, env, ctx) => {
  const jobs = controller.cron === HOURLY_CRON ? HOURLY : DAILY;
  ctx.waitUntil(
    (async () => {
      const failed: string[] = [];
      for (const [name, job] of jobs) {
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
      if (failed.length > 0) throw new Error(`scheduled jobs failed: ${failed.join(', ')}`);
    })(),
  );
};

export default { fetch, scheduled } satisfies ExportedHandler<Env>;
