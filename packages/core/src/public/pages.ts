/**
 * The site's own pages for the public Worker (PUB-12): the owner's saved
 * text, else the default. Page text is public by nature: the owner writes it
 * to be shown.
 */
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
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

export interface PublicPage {
  title: string;
  /** Restricted Markdown, tokens filled in. */
  body: string;
  /** For search engines and link previews. */
  description: string;
  /** When the owner last saved it; null while it shows the default text. */
  updatedAt: string | null;
}

export async function getPublicPage(
  d1: D1Database,
  slug: PageSlug,
  site: { owner: string; domain: string; license: LicenseInfo },
): Promise<PublicPage> {
  const [row] = await drizzle(d1).select().from(sitePages).where(eq(sitePages.slug, slug)).limit(1);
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
