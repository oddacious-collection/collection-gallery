/**
 * Mail Worker entry (D-96, M6 step 8). Email only: there is no fetch
 * handler, so it can't be reached over HTTP. Every email is either filed in
 * its conversation or refused (`@cg/core/mail`); an email that arrives
 * while the configuration is incomplete (before NOTIFY_TO is set) is
 * refused too, so the sender learns it didn't arrive.
 */
import { loadConfig } from '@cg/core/config';
import { logEvent } from '@cg/core/errors';
import {
  MailConfigSchema,
  REFUSAL,
  authVerdicts,
  notifyLoops,
  receiveReply,
  refusedShape,
} from '@cg/core/mail';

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
    if (notifyLoops(config)) logEvent('error', 'notify_to_is_site_domain', {});
    // Verdict words only (no addresses or IPs), kept to judge whether answers
    // could later be refused instead of labelled (D-124). The filed answer's
    // own check (`verified`) reads only Cloudflare's first header.
    const ar = message.headers.get('Authentication-Results');
    const auth = authVerdicts(ar ?? message.headers.get('ARC-Authentication-Results'));
    const authFields = {
      authHeader: ar ? 'ar' : message.headers.has('ARC-Authentication-Results') ? 'arc' : 'none',
      dkim: auth.dkim ?? '-',
      spf: auth.spf ?? '-',
      dmarc: auth.dmarc ?? '-',
    };
    try {
      const outcome = await receiveReply(message, env.DB, env.EMAIL, config);
      logEvent(
        outcome.filed ? 'info' : 'warn',
        outcome.filed ? 'mail_filed' : 'mail_refused',
        outcome.filed
          ? { notified: outcome.notified, verified: outcome.verified, ...authFields }
          : {
              why: outcome.why,
              ...authFields,
              ...(outcome.why === 'not a reply address'
                ? refusedShape(message.to, config.REPLY_ADDRESS, message.headers)
                : {}),
            },
      );
    } catch {
      logEvent('error', 'mail_unhandled_error', {});
      message.setReject(REFUSAL);
    }
  },
} satisfies ExportedHandler<Env>;
