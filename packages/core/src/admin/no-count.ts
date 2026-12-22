/**
 * Setting the owner's "don't count me" cookie (D-211; read by ../no-count.ts).
 * The admin pipeline adds it to pages, and only after Access has verified the
 * sign-in, so no visitor ever gets it. It outlasts the sign-in on purpose:
 * counting would otherwise resume whenever the Access session ends. Every
 * admin page opened renews it.
 */
import type { EnvironmentName } from '../config.ts';
import { noCountCookieName } from '../no-count.ts';

/** 400 days: the longest browsers keep a cookie. */
const MAX_AGE_SECONDS = 400 * 24 * 3600;

/**
 * The domain that covers both hosts: the public site's own when the admin is
 * under it (production), or the parent they share (staging, D-21). Null when
 * they are one host (local: ports share cookies) or share no parent.
 */
function sharedDomain(adminOrigin: string, publicOrigin: string): string | null {
  const admin = new URL(adminOrigin).hostname;
  const site = new URL(publicOrigin).hostname;
  if (admin === site) return null;
  if (admin.endsWith(`.${site}`)) return site;
  const parent = site.slice(site.indexOf('.') + 1);
  return parent.includes('.') && admin.endsWith(`.${parent}`) ? parent : null;
}

/** The whole `Set-Cookie` value. */
export function noCountCookie(config: {
  ENVIRONMENT: EnvironmentName;
  ADMIN_ORIGIN: string;
  PUBLIC_ORIGIN: string;
}): string {
  const domain = sharedDomain(config.ADMIN_ORIGIN, config.PUBLIC_ORIGIN);
  return [
    `${noCountCookieName(config.ENVIRONMENT)}=1`,
    ...(domain ? [`Domain=${domain}`] : []),
    'Path=/',
    `Max-Age=${MAX_AGE_SECONDS}`,
    ...(config.ADMIN_ORIGIN.startsWith('https:') ? ['Secure'] : []),
    'HttpOnly',
    'SameSite=Lax',
  ].join('; ');
}
