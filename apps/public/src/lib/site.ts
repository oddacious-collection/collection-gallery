/** Site-wide values for public pages. */
import { env } from 'cloudflare:workers';
import {
  LICENSE_INFO,
  SITE_DEFAULT_LICENSE,
  getPublicSettings,
  isLicense,
  type LicenseInfo,
} from '@cg/core/public';

/** Until the owner names the site in Settings (ADM-15). */
export const DEFAULT_SITE_NAME = 'Collection Gallery';

/** The contact form has everything it needs (§5.7). */
export function contactConfigured(): boolean {
  return Boolean(
    env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET && env.CONTACT_TO && env.CONTACT_FROM,
  );
}

export interface SiteInfo {
  name: string;
  /** The pen name (D-49). */
  owner: string;
  /** The site-wide default licence (RGT-01). */
  license: LicenseInfo;
  slideshowSeconds: number;
  contactEnabled: boolean;
  /** Switched on in Settings AND set up (Turnstile keys, addresses): the form takes messages. */
  contactOpen: boolean;
}

/** One read of the settings per request (keyed on that request's `Astro.locals`). */
const perRequest = new WeakMap<object, Promise<SiteInfo>>();

/**
 * The public settings (only the keys in PUBLIC_SETTING_KEYS are ever read).
 * Pass `Astro.locals`: the page, its layout and its components then share
 * one database read, which the page starts alongside its own queries
 * (NFR-01), instead of each waiting for its own in turn. Without it, a
 * fresh read.
 */
export function siteInfo(locals?: object): Promise<SiteInfo> {
  if (!locals) return readSiteInfo();
  let info = perRequest.get(locals);
  if (!info) {
    info = readSiteInfo();
    perRequest.set(locals, info);
  }
  return info;
}

async function readSiteInfo(): Promise<SiteInfo> {
  const s = await getPublicSettings(env.DB);
  const seconds = Number(s.slideshow_seconds);
  return {
    name: s.site_name?.trim() || DEFAULT_SITE_NAME,
    owner: s.owner_name?.trim() || env.OWNER_NAME,
    license: LICENSE_INFO[isLicense(s.default_license) ? s.default_license : SITE_DEFAULT_LICENSE],
    slideshowSeconds: Number.isInteger(seconds) && seconds >= 3 && seconds <= 15 ? seconds : 6,
    contactEnabled: s.contact_enabled !== '0',
    contactOpen: s.contact_enabled !== '0' && contactConfigured(),
  };
}

/** The pen name (D-49): the settings value, else the configured default. */
export async function ownerName(): Promise<string> {
  return (await siteInfo()).owner;
}

/** Absolute URL on the public origin (canonical links, Open Graph). */
export function absolute(path: string): string {
  return new URL(path, env.PUBLIC_ORIGIN).href;
}

export function formatDate(iso: string | null): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(iso),
  );
}
