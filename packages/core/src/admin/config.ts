/** Admin Worker configuration (SEC-05). Admin-only: never imported by public code. */
import { z } from 'zod';
import { EnvironmentName, Origin, OwnerName, checkOriginsMatchEnvironment } from '../config.ts';

/** e.g. https://myteam.cloudflareaccess.com — also the JWT issuer. Shared with scripts/deploy.ts. */
export const AccessTeamDomain = z
  .string()
  .regex(/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/);
/** The Access application's AUD tag (64 hex characters). Shared with scripts/deploy.ts. */
export const AccessAud = z.string().regex(/^[a-f0-9]{64}$/);

export const AdminConfigSchema = z
  .object({
    ENVIRONMENT: EnvironmentName,
    ADMIN_ORIGIN: Origin,
    PUBLIC_ORIGIN: Origin,
    OWNER_NAME: OwnerName,
    /**
     * The site's real domain (e.g. example.org), for the watermark's {domain}
     * (MED-06): staging must still name the real site. Optional: without it, the
     * public origin's host is used.
     */
    SITE_DOMAIN: z
      .string()
      .max(253)
      .refine((v) => {
        try {
          return new URL(`https://${v}`).hostname === v && v.includes('.');
        } catch {
          return false;
        }
      }, 'must be a bare domain such as example.org')
      .optional(),
    /**
     * The site's public address, given to Open Library in the ISBN lookup's
     * User-Agent (ADM-14, D-106 (5)); never the owner's own. Optional: without
     * it the lookup paces itself to Open Library's slower anonymous rate.
     */
    LOOKUP_CONTACT: z.email().max(254).optional(),
    /**
     * Replies from the site (D-96, M6 step 8): the sending address, and the
     * base reply address that Email Routing passes to the mail Worker (each
     * reply adds +token). Both optional: without them, replying is off.
     */
    REPLY_FROM: z.email().max(254).optional(),
    REPLY_ADDRESS: z
      .email()
      .max(200)
      .refine((v) => !v.slice(0, v.lastIndexOf('@')).includes('+'), 'no + in the base address')
      .optional(),
    ACCESS_TEAM_DOMAIN: AccessTeamDomain,
    ACCESS_AUD: AccessAud,
    /**
     * The security log's alerts (M7 step 2): sent from ALERT_FROM (the site's
     * own address) to ALERT_TO (a secret: the owner's mailbox), or, without
     * ALERT_TO, to ADMIN_EMAIL. Without ALERT_FROM, alerts are only logged.
     */
    ALERT_FROM: z.email().max(254).optional(),
    ALERT_TO: z.string().trim().toLowerCase().pipe(z.email().max(254)).optional(),
    /** The only identity allowed into admin (SEC-02/03). A Worker secret, never committed. */
    ADMIN_EMAIL: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  })
  .superRefine((c, ctx) => {
    checkOriginsMatchEnvironment(c.ENVIRONMENT, [c.ADMIN_ORIGIN, c.PUBLIC_ORIGIN], ctx);
    // The lookup contact goes to Open Library: only ever the site's own
    // address, never the owner's (D-106 (5), M6 review).
    if (c.LOOKUP_CONTACT !== undefined) {
      const contact = c.LOOKUP_CONTACT.toLowerCase();
      const site = (c.SITE_DOMAIN ?? new URL(c.PUBLIC_ORIGIN).hostname).toLowerCase();
      if (!contact.endsWith(`@${site}`) || contact === c.ADMIN_EMAIL) {
        ctx.addIssue({
          code: 'custom',
          path: ['LOOKUP_CONTACT'],
          message: "must be an address at the site's own domain, not the owner's",
        });
      }
    }
  });
export type AdminConfig = z.infer<typeof AdminConfigSchema>;
