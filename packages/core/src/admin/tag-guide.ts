/**
 * The tag guide (Suggest tags, Train 1 lane E): tags with a group and a
 * one-line meaning that tells the model (and the owner) what the tag is for
 * and how it's spelled. Since D-NEW-S-1 it steers the suggestions but no
 * longer limits them. Edited on the Tags page.
 *
 * Stored by name, like category suggestions (D-91) and hashtag rules (D-62):
 * an entry needs no tag until an item first uses it. Saving one that matches
 * an existing tag stores that tag's spelling; a tag in the trash is refused
 * (restore it first), and its entry is hidden while it's there. Tag renames
 * and combines update entries; deleting a tag for good removes its entry
 * (tags.ts, through the helpers below).
 *
 * Admin-only data: no public code reads this table.
 */
import { asc, isNotNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { TAG_GUIDE_GROUPS, TAG_GUIDE_MEANING_MAX, tagGuide, tags } from '../db/schema.ts';
import { nameCase } from '../name-case.ts';
import { slugify } from '../slug.ts';
import { compareTagNames } from '../tag-order.ts';
import { audit, run, type Db, type Op } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { TagName } from './validation.ts';

export { TAG_GUIDE_GROUPS, TAG_GUIDE_MEANING_MAX };
export type TagGuideGroup = (typeof TAG_GUIDE_GROUPS)[number];

/** How each group is shown to the owner and described to the model. */
export const TAG_GUIDE_GROUP_LABEL: Record<TagGuideGroup, string> = {
  kind: 'Kind of object',
  flavour: 'Flavour',
  theme: 'Theme',
  class: 'Class name',
};

/** At most this many entries: the whole guide goes to the model each time. */
export const MAX_TAG_GUIDE_ENTRIES = 200;

export interface TagGuideEntry {
  name: string;
  group: TagGuideGroup;
  meaning: string;
  /** Its tag is in the trash: not offered to the model until it's restored. */
  hidden: boolean;
}

export const TagGuideInput = z.strictObject({
  name: TagName,
  group: z.enum(TAG_GUIDE_GROUPS),
  meaning: z
    .string()
    .transform((s) => s.normalize('NFC').replace(/\s+/g, ' ').trim())
    .pipe(z.string().max(TAG_GUIDE_MEANING_MAX)),
});
export type TagGuideInputValue = z.input<typeof TagGuideInput>;

const groupOrder = (g: string) => TAG_GUIDE_GROUPS.indexOf(g as TagGuideGroup);

/** The whole guide: by group (kinds, flavours, themes, classes), then A–Z (D-92). */
export async function listTagGuide(d1: D1Database): Promise<TagGuideEntry[]> {
  const db = drizzle(d1);
  const [rows, trashed] = await Promise.all([
    db.select().from(tagGuide).orderBy(asc(tagGuide.name)),
    db.select({ slug: tags.slug }).from(tags).where(isNotNull(tags.deletedAt)),
  ]);
  const hidden = new Set(trashed.map((t) => t.slug));
  return rows
    .map((r) => ({
      name: r.name,
      group: r.grp,
      meaning: r.meaning,
      hidden: hidden.has(slugify(r.name, '')),
    }))
    .sort((a, b) => groupOrder(a.group) - groupOrder(b.group) || compareTagNames(a.name, b.name));
}

/**
 * Add or change one entry. An entry for the same tag address (any spelling)
 * is replaced; an existing tag's spelling wins over the typed one, and a
 * name with no tag yet gets the capitals rule (as the tag will when made).
 */
export async function setTagGuideEntry(
  d1: D1Database,
  input: TagGuideInputValue,
  actor: string,
  now: Date = new Date(),
): Promise<TagGuideEntry> {
  const { name: typed, group, meaning } = TagGuideInput.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  const slug = slugify(typed, '');
  const [[tag], rows] = await Promise.all([
    db
      .select()
      .from(tags)
      .where(sql`${tags.slug} = ${slug}`)
      .limit(1),
    db.select({ name: tagGuide.name, createdAt: tagGuide.createdAt }).from(tagGuide),
  ]);
  if (tag && tag.deletedAt !== null) {
    throw new DomainError('conflict', { reasons: ['tag_in_trash'], tag: tag.name });
  }
  // A new name gets the capitals rule, like a new tag (D-143).
  const name = tag?.name ?? nameCase(typed);
  const same = rows.filter((r) => slugify(r.name, '') === slug);
  if (same.length === 0 && rows.length >= MAX_TAG_GUIDE_ENTRIES) {
    throw new DomainError('invalid', { reason: 'tag_guide_full', max: MAX_TAG_GUIDE_ENTRIES });
  }
  await run(db, [
    ...same.map((r) => db.delete(tagGuide).where(sql`${tagGuide.name} = ${r.name}`)),
    db.insert(tagGuide).values({
      name,
      grp: group,
      meaning,
      createdAt: same[0]?.createdAt ?? at,
      updatedAt: at,
    }),
    audit(db, 'tag', actor, 'tag_guide.set', name, { group, meaning }, at),
  ]);
  return { name, group, meaning, hidden: false };
}

/** Remove the entry for `name` (any spelling of the same tag address). */
export async function removeTagGuideEntry(
  d1: D1Database,
  name: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const slug = slugify(z.string().max(100).parse(name), '');
  const rows = await db.select({ name: tagGuide.name }).from(tagGuide);
  const same = rows.filter((r) => slugify(r.name, '') === slug);
  if (same.length === 0) throw new DomainError('not_found');
  await run(db, [
    ...same.map((r) => db.delete(tagGuide).where(sql`${tagGuide.name} = ${r.name}`)),
    audit(db, 'tag', actor, 'tag_guide.remove', same[0]?.name ?? name, {}, now.toISOString()),
  ]);
}

/**
 * For tags.ts: the entry naming `from` (any case) names `to` instead. If `to`
 * already has an entry, that one is kept and `from`'s goes (a combine).
 */
export function guideRenameOps(db: Db, from: string, to: string, at: string): Op[] {
  const g = tagGuide;
  const ops: Op[] = [];
  if (from.toLowerCase() !== to.toLowerCase()) {
    ops.push(
      db
        .delete(g)
        .where(
          sql`lower(${g.name}) = lower(${from}) AND EXISTS (SELECT 1 FROM tag_guide WHERE lower(name) = lower(${to}))`,
        ),
    );
  }
  ops.push(
    db
      .update(g)
      .set({ name: to, updatedAt: at })
      .where(sql`lower(${g.name}) = lower(${from})`),
  );
  return ops;
}

/** For tags.ts: deleting a tag for good removes its guide entry. */
export function guideDropOps(db: Db, name: string): Op[] {
  return [db.delete(tagGuide).where(sql`lower(${tagGuide.name}) = lower(${name})`)];
}
