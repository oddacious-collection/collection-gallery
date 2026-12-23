/** Site-wide values for public pages. */
import { env } from 'cloudflare:workers';
import {
  LICENSE_INFO,
  SITE_DEFAULT_LICENSE,
  getPublicSettings,
  isLicense,
  remembered,
  rememberedOnly,
  type LicenseInfo,
  type PublicReadDb,
  type PublicSettings,
} from '@cg/core/public';
import { oncePerRequest } from './per-request.ts';
import { publicDb } from './db.ts';

/** Until the owner names the site in Settings (ADM-15). */
export const DEFAULT_SITE_NAME = 'Collection Gallery';

/**
 * What the site is, for people who aren't on it yet: search engines, link
 * previews and RSS (owner's wording, D-213). Also shown at the top of the
 * home page (D-218), because search engines trust what visitors can read.
 */
export const SITE_DESCRIPTION =
  'A modern wunderkammer of oddities and curiosities: meteorites, fossils, stone tools, medical quackery, secret societies, espionage and more.';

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
  contactEnabled: boolean;
  /** Switched on in Settings AND set up (Turnstile keys, addresses): the form takes messages. */
  contactOpen: boolean;
}

/**
 * The public settings (only the keys in PUBLIC_SETTING_KEYS are ever read).
 * Kept in isolate memory under the change counter (core site-memory.ts,
 * Train 8): a page miss reads them only after something public changed. Pass
 * `Astro.locals`: when memory can't be used, the page, its layout and its
 * components still share one database read per request (per-request.ts),
 * which the page starts alongside its own queries (NFR-01). A failed read
 * fails the page (the busy page); no stale copy is used in its place.
 */
export const siteInfo: (locals?: object) => Promise<SiteInfo> = oncePerRequest((locals) =>
  remembered('settings', publicDb(locals), readSiteInfo),
);

/** The site as it is before the owner changes any setting. */
export function defaultSiteInfo(): SiteInfo {
  return fromSettings({});
}

/**
 * For the busy page (I-2): never touches the database. The kept copy while
 * the change counter allows (site-memory.ts), else the defaults.
 */
export function siteInfoWithoutDatabase(): SiteInfo {
  return rememberedOnly<SiteInfo>('settings') ?? defaultSiteInfo();
}

/**
 * For the not-found page (PUB-15): never fails. The kept copy, else one read
 * (once per change per isolate, so a flood of 404s costs almost nothing),
 * else the defaults if the database can't answer.
 */
export function siteInfoForNotFound(locals?: object): Promise<SiteInfo> {
  return siteInfo(locals).catch(() => defaultSiteInfo());
}

async function readSiteInfo(db: PublicReadDb): Promise<SiteInfo> {
  return fromSettings(await getPublicSettings(db));
}

function fromSettings(s: PublicSettings): SiteInfo {
  return {
    name: s.site_name?.trim() || DEFAULT_SITE_NAME,
    owner: s.owner_name?.trim() || env.OWNER_NAME,
    license: LICENSE_INFO[isLicense(s.default_license) ? s.default_license : SITE_DEFAULT_LICENSE],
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
