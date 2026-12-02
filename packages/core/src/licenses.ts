/**
 * Licences (RGT-01–04, D-11). Shared by both Workers: the admin shows and
 * sets them, the public site shows the effective one with its badge, link
 * and machine-readable markup.
 *
 * Resolution (RGT-02): an item's own override wins. Otherwise each of its
 * categories gives a licence (its own default, else the nearest ancestor's,
 * else the site default), and the most restrictive of those applies:
 * All rights reserved > BY-NC-ND > BY-NC-SA > BY-NC > BY.
 */
import { LICENSES } from './db/schema.ts';

export type License = (typeof LICENSES)[number];
export { LICENSES };

/** RGT-01 as amended by D-99: all rights reserved, with sharing granted on Using my photos. */
export const SITE_DEFAULT_LICENSE: License = 'arr';

export interface LicenseInfo {
  code: License;
  /** Short name, e.g. "CC BY-NC 4.0". */
  label: string;
  /** The licence text (Creative Commons deed); null for All rights reserved. */
  url: string | null;
  /** Higher is more restrictive. */
  rank: number;
}

export const LICENSE_INFO: Readonly<Record<License, LicenseInfo>> = {
  'cc-by': {
    code: 'cc-by',
    label: 'CC BY 4.0',
    url: 'https://creativecommons.org/licenses/by/4.0/',
    rank: 1,
  },
  'cc-by-nc': {
    code: 'cc-by-nc',
    label: 'CC BY-NC 4.0',
    url: 'https://creativecommons.org/licenses/by-nc/4.0/',
    rank: 2,
  },
  'cc-by-nc-sa': {
    code: 'cc-by-nc-sa',
    label: 'CC BY-NC-SA 4.0',
    url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    rank: 3,
  },
  'cc-by-nc-nd': {
    code: 'cc-by-nc-nd',
    label: 'CC BY-NC-ND 4.0',
    url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    rank: 4,
  },
  arr: { code: 'arr', label: 'All rights reserved', url: null, rank: 5 },
};

export function isLicense(v: unknown): v is License {
  return typeof v === 'string' && (LICENSES as readonly string[]).includes(v);
}

/** The most restrictive of several licences (RGT-02). */
export function mostRestrictive(list: readonly License[]): License | null {
  let best: License | null = null;
  for (const l of list)
    if (best === null || LICENSE_INFO[l].rank > LICENSE_INFO[best].rank) best = l;
  return best;
}

/**
 * An item's licence: its override, else the most restrictive of its
 * categories' licences (each already resolved up the tree, null = none set
 * anywhere above it, which means the site default), else the site default.
 */
export function resolveLicense(
  override: string | null | undefined,
  categoryLicenses: readonly (string | null)[],
  siteDefault: string | null | undefined,
): License {
  if (isLicense(override)) return override;
  const site = isLicense(siteDefault) ? siteDefault : SITE_DEFAULT_LICENSE;
  const each = categoryLicenses.map((l) => (isLicense(l) ? l : site));
  return mostRestrictive(each) ?? site;
}
