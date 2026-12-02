/**
 * Editing the site's own pages (PUB-12): About, Using my photos, Privacy.
 * Saving stores the owner's text; "Restore the default" deletes it, so the
 * page shows the default again. Both are audited.
 *
 * Only the admin Worker may import this module.
 */
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { sitePages } from '../db/schema.ts';
import {
  PAGE_DEFAULTS,
  PAGE_SLUGS,
  USING_PHOTOS_ALL_RIGHTS_RESERVED,
  type PageSlug,
} from '../public/page-defaults.ts';
import { audit, run } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { singleLine } from './validation.ts';

export const PAGE_BODY_MAX = 20_000;

export const PageInput = z.strictObject({
  title: singleLine(100).pipe(z.string().min(1)),
  body: z.string().max(PAGE_BODY_MAX),
});

export interface AdminPage {
  slug: PageSlug;
  title: string;
  /** The saved text, or the default (with its {tokens}) when none is saved. */
  body: string;
  isDefault: boolean;
  updatedAt: string | null;
}

export function isPageSlug(v: string): v is PageSlug {
  return (PAGE_SLUGS as readonly string[]).includes(v);
}

/** Every page, saved text or default. `allRightsReserved`: the site default licence. */
export async function listPages(d1: D1Database, allRightsReserved: boolean): Promise<AdminPage[]> {
  const rows = await drizzle(d1).select().from(sitePages);
  return PAGE_SLUGS.map((slug) => {
    const row = rows.find((r) => r.slug === slug);
    const def =
      slug === 'using-photos' && allRightsReserved
        ? USING_PHOTOS_ALL_RIGHTS_RESERVED
        : PAGE_DEFAULTS[slug];
    return {
      slug,
      title: row?.title ?? def.title,
      body: row?.body ?? def.body,
      isDefault: !row,
      updatedAt: row?.updatedAt ?? null,
    };
  });
}

export async function savePage(
  d1: D1Database,
  slug: string,
  input: unknown,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  if (!isPageSlug(slug)) throw new DomainError('not_found');
  const { title, body } = PageInput.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  await run(db, [
    db
      .insert(sitePages)
      .values({ slug, title, body, updatedAt: at })
      .onConflictDoUpdate({ target: sitePages.slug, set: { title, body, updatedAt: at } }),
    audit(db, 'settings', actor, 'page.save', slug, { title, length: body.length }, at),
  ]);
}

export async function resetPage(
  d1: D1Database,
  slug: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  if (!isPageSlug(slug)) throw new DomainError('not_found');
  const db = drizzle(d1);
  await run(db, [
    db.delete(sitePages).where(eq(sitePages.slug, slug)),
    audit(db, 'settings', actor, 'page.reset', slug, {}, now.toISOString()),
  ]);
}
