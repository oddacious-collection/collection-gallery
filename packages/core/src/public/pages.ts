/**
 * The site's own pages for the public Worker (PUB-12): the owner's saved
 * text, else the default. Page text is public by nature: the owner writes it
 * to be shown.
 */
import { eq } from 'drizzle-orm';
import { sitePages } from '../db/schema.ts';
import type { LicenseInfo } from '../licenses.ts';
import { markdownToText } from './markdown.ts';
import {
  PAGE_DEFAULTS,
  USING_PHOTOS_ALL_RIGHTS_RESERVED,
  fillPageTokens,
  type PageSlug,
} from './page-defaults.ts';
import { summarize } from './seo.ts';
import { drizzleRead, type PublicReadDb } from './read-session.ts';

export interface PublicPage {
  title: string;
  /** Restricted Markdown, tokens filled in. */
  body: string;
  /** For search engines and link previews. */
  description: string;
  /** When the owner last saved it; null while it shows the default text. */
  updatedAt: string | null;
}

export interface PageSite {
  owner: string;
  domain: string;
  license: LicenseInfo;
}

/**
 * The page, its tokens filled in from `site`. `site` may still be loading
 * (the settings read): the page's own row is read at the same time, so the
 * two cost one database round trip, not two (NFR-01).
 */
export async function getPublicPage(
  d1: PublicReadDb,
  slug: PageSlug,
  siteOrPending: PageSite | Promise<PageSite>,
): Promise<PublicPage> {
  const [[row], site] = await Promise.all([
    drizzleRead(d1).select().from(sitePages).where(eq(sitePages.slug, slug)).limit(1),
    siteOrPending,
  ]);
  const fallback =
    slug === 'using-photos' && site.license.url === null
      ? USING_PHOTOS_ALL_RIGHTS_RESERVED
      : PAGE_DEFAULTS[slug];
  const values = {
    owner: site.owner,
    domain: site.domain,
    license: site.license.label,
    licenseUrl: site.license.url ?? '',
  };
  const title = row?.title ?? fallback.title;
  const body = fillPageTokens(row?.body ?? fallback.body, values);
  return {
    title,
    body,
    description: summarize(markdownToText(body)),
    updatedAt: row?.updatedAt ?? null,
  };
}
