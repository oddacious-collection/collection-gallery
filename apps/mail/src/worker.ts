/**
 * Mail Worker entry (D-96, M6 step 8). Email only: there is no fetch
 * handler, so it can't be reached over HTTP. Every email is either filed in
 * its conversation or refused (`@cg/core/mail`); an email that arrives
 * while the configuration is incomplete (before NOTIFY_TO is set) is
 * refused too, so the sender learns it didn't arrive.
 */
import { loadConfig } from '@cg/core/config';
import { logEvent } from '@cg/core/errors';
import { MailConfigSchema, REFUSAL, receiveReply } from '@cg/core/mail';

interface Env {
  DB: D1Database;
  EMAIL: SendEmail;
  ENVIRONMENT: string;
  REPLY_ADDRESS: string;
  NOTIFY_FROM: string;
  NOTIFY_TO?: string;
  ADMIN_ORIGIN: string;
  SITE_NAME?: string;
}

export default {
  async email(message, env) {
    let config;
    try {
      config = loadConfig(MailConfigSchema, env);
    } catch {
      logEvent('error', 'mail_config_invalid', {});
      message.setReject(REFUSAL);
      return;
    }
    try {
      const outcome = await receiveReply(message, env.DB, env.EMAIL, config);
      logEvent(
        outcome.filed ? 'info' : 'warn',
        outcome.filed ? 'mail_filed' : 'mail_refused',
        outcome.filed ? { notified: outcome.notified } : { why: outcome.why },
      );
    } catch {
      logEvent('error', 'mail_unhandled_error', {});
      message.setReject(REFUSAL);
    }
  },
} satisfies ExportedHandler<Env>;
