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

export interface SiteInfo {
  name: string;
  /** The pen name (D-49). */
  owner: string;
  /** The site-wide default licence (RGT-01). */
  license: LicenseInfo;
  slideshowSeconds: number;
  contactEnabled: boolean;
}

/** The public settings (only the keys in PUBLIC_SETTING_KEYS are ever read). */
export async function siteInfo(): Promise<SiteInfo> {
  const s = await getPublicSettings(env.DB);
  const seconds = Number(s.slideshow_seconds);
  return {
    name: s.site_name?.trim() || DEFAULT_SITE_NAME,
    owner: s.owner_name?.trim() || env.OWNER_NAME,
    license: LICENSE_INFO[isLicense(s.default_license) ? s.default_license : SITE_DEFAULT_LICENSE],
    slideshowSeconds: Number.isInteger(seconds) && seconds >= 3 && seconds <= 15 ? seconds : 6,
    contactEnabled: s.contact_enabled !== '0',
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
