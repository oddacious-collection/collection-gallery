/**
 * The tag manager, M3 step 5 (ADM-07, D-84): rename, merge, trash.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../src/admin/domain-error.ts';
import {
  createItem,
  getItem,
  listRevisions,
  restoreRevision,
  setItemCategories,
  setItemStatus,
  setItemTags,
} from '../src/admin/items.ts';
import { exportSheet } from '../src/admin/sheet.ts';
import {
  TAG_TRASH_RETENTION_DAYS,
  listTags,
  mergeTags,
  purgeExpiredTagTrash,
  purgeTagNow,
  renameOrCombineTag,
  renameTag,
  restoreTag,
  trashTag,
} from '../src/admin/tags.ts';
import { nameCase } from '../src/name-case.ts';
import { getPublicItemDetail, listContextCards, publicTagRedirect } from '../src/public/catalog.ts';
import { ACTOR, count, insertCategory, insertMedia } from './db-helpers.ts';

const DAY = 24 * 3600 * 1000;
let n = 0;
const uniq = (s: string) => `${s}${++n}`;

const tagId = async (name: string) => {
  const t = (await listTags(env.DB)).find((x) => x.name === name);
  if (!t) throw new Error(`no tag ${name}`);
  return t.id;
};
const found = async (q: string) =>
  (await listContextCards(env.DB, { kind: 'search', q }, 0, 50)).cards.map((c) => c.slug);

async function publicItem(title: string, tagNames: string[]) {
  const item = await createItem(env.DB, { title }, ACTOR);
  const cat = await insertCategory(uniq('Tag cat '), uniq('tag-cat-'));
  await setItemCategories(env.DB, item.id, [cat], ACTOR);
  await insertMedia(item.id);
  await setItemTags(env.DB, item.id, tagNames, ACTOR);
  await setItemStatus(env.DB, item.id, 'public', ACTOR);
  return item;
}

async function rejectsWith(p: Promise<unknown>, code: string, reason?: string) {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe(code);
    if (reason) expect(JSON.stringify((err as DomainError).details)).toContain(reason);
    return;
  }
  throw new Error('expected a rejection');
}

describe('renaming a tag', () => {
  it('keeps its items, redirects the old address, updates rules and search', async () => {
    const old = uniq('Qzolive');
    const item = await publicItem('Renamed tag item', [old]);
    const id = await tagId(old);
    await env.DB.prepare(
      'INSERT INTO hashtag_rules (hashtag, tag_name, created_at, updated_at) VALUES (?, ?, ?, ?)',
    )
      .bind(old.toLowerCase(), old, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')
      .run();
    expect(await found(old)).toEqual([item.slug]);

    const fresh = uniq('Qzperidot');
    const row = await renameTag(env.DB, id, fresh, ACTOR);
    expect((await getItem(env.DB, item.id)).tagNames).toEqual([fresh]);
    expect(await found(fresh)).toEqual([item.slug]);
    expect(await found(old)).toEqual([]);
    expect(await count('tag_redirects', 'old_slug = ? AND tag_id = ?', old.toLowerCase(), id)).toBe(
      1,
    );
    expect(await count('hashtag_rules', 'tag_name = ?', fresh)).toBe(1);
    expect(row.slug).toBe(fresh.toLowerCase());

    // A name that already belongs to another tag is a merge, not a rename.
    const other = uniq('Qzbasalt');
    await publicItem('Other tag item', [other]);
    await rejectsWith(renameTag(env.DB, id, other, ACTOR), 'conflict', 'tag_exists');
    // Taking back its own old name drops that redirect.
    await renameTag(env.DB, id, old, ACTOR);
    expect(await count('tag_redirects', 'old_slug = ?', old.toLowerCase())).toBe(0);
  });
});

describe('merging tags', () => {
  it('moves every item, records it in each item history, redirects and updates rules', async () => {
    const a = uniq('Qzmeteor');
    const b = uniq('Qzmeteorite');
    const one = await publicItem('Merge one', [a]);
    const both = await publicItem('Merge both', [a, b]);
    const [aId, bId] = [await tagId(a), await tagId(b)];
    await env.DB.prepare(
      'INSERT INTO hashtag_rules (hashtag, tag_name, created_at, updated_at) VALUES (?, ?, ?, ?)',
    )
      .bind(a.toLowerCase(), a, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')
      .run();
    const before = (await listRevisions(env.DB, one.id)).length;

    expect(await mergeTags(env.DB, aId, bId, ACTOR)).toBe(2);
    expect((await getItem(env.DB, one.id)).tagNames).toEqual([b]);
    expect((await getItem(env.DB, both.id)).tagNames).toEqual([b]);
    expect(await count('tags', 'id = ?', aId)).toBe(0);
    const revs = await listRevisions(env.DB, one.id);
    expect(revs.length).toBe(before + 1);
    expect(revs[0]?.snapshot.tagIds).toEqual([bId]);
    expect(await count('tag_redirects', 'old_slug = ? AND tag_id = ?', a.toLowerCase(), bId)).toBe(
      1,
    );
    expect(await count('hashtag_rules', 'hashtag = ? AND tag_name = ?', a.toLowerCase(), b)).toBe(
      1,
    );
    expect(await found(b)).toEqual(expect.arrayContaining([one.slug, both.slug]));
    expect(await count('audit_log', "action = 'item.tags_merge' AND target_id = ?", one.id)).toBe(
      1,
    );
  });

  it('handles more items than one chunk', async () => {
    const a = uniq('Qzchunka');
    const b = uniq('Qzchunkb');
    const ids: string[] = [];
    for (let i = 0; i < 55; i++) {
      const it = await createItem(env.DB, { title: `Chunk ${i}` }, ACTOR);
      await setItemTags(env.DB, it.id, [a], ACTOR);
      ids.push(it.id);
    }
    await setItemTags(env.DB, ids[0] ?? '', [a, b], ACTOR);
    expect(await mergeTags(env.DB, await tagId(a), await tagId(b), ACTOR)).toBe(55);
    expect(await count('item_tags', 'tag_id = ?', await tagId(b))).toBe(55);
  });
});

describe('the tag trash', () => {
  it('hides a tag everywhere, keeps its links, and restores them', async () => {
    const t = uniq('Qztrashed');
    const keep = uniq('Qzkept');
    const item = await publicItem('Trash tag item', [t, keep]);
    const id = await tagId(t);
    expect(await trashTag(env.DB, id, ACTOR)).toBe(1);

    expect((await getItem(env.DB, item.id)).tagNames).toEqual([keep]);
    expect((await getPublicItemDetail(env.DB, item.slug))?.tags).toEqual([keep]);
    // The item page links each tag to its list by address (D-165): the
    // trashed one isn't there either.
    expect((await getPublicItemDetail(env.DB, item.slug))?.tagLinks).toEqual([
      { name: keep, slug: keep.toLowerCase() },
    ]);
    expect(await found(t)).toEqual([]);
    const row = (await exportSheet(env.DB)).find((r) => r.id === item.id);
    expect(row?.tags).toEqual([keep]);

    // Editing the item's tags keeps the trashed link. (Using its name restores
    // it: 2026-12-08, amending D-84; see admin-name-case.test.ts.)
    await setItemTags(env.DB, item.id, [keep, uniq('Qznew')], ACTOR);
    expect(await count('item_tags', 'item_id = ? AND tag_id = ?', item.id, id)).toBe(1);

    await restoreTag(env.DB, id, ACTOR);
    expect((await getItem(env.DB, item.id)).tagNames).toContain(t);
    expect(await found(t)).toEqual([item.slug]);
  });

  it('a revision restore keeps trashed tags out', async () => {
    const t = uniq('Qzrevtag');
    const item = await publicItem('Revision tag item', [t]);
    const first = (await listRevisions(env.DB, item.id)).at(-1);
    await trashTag(env.DB, await tagId(t), ACTOR);
    await restoreRevision(env.DB, first?.id ?? '', ACTOR);
    expect((await getItem(env.DB, item.id)).tagNames).toEqual([]);
  });

  it('purged after 30 days, or at once on request; only from the trash', async () => {
    const t = uniq('Qzpurge');
    const u = uniq('Qzpurgenow');
    await publicItem('Purge tag item', [t, u]);
    const [tId, uId] = [await tagId(t), await tagId(u)];
    await rejectsWith(purgeTagNow(env.DB, uId, ACTOR), 'conflict', 'not_in_trash');
    await trashTag(env.DB, uId, ACTOR);
    await purgeTagNow(env.DB, uId, ACTOR);
    expect(await count('tags', 'id = ?', uId)).toBe(0);

    const at = new Date();
    await trashTag(env.DB, tId, ACTOR, at);
    expect(await purgeExpiredTagTrash(env.DB, new Date(at.getTime() + 29 * DAY))).toBe(0);
    await purgeExpiredTagTrash(
      env.DB,
      new Date(at.getTime() + (TAG_TRASH_RETENTION_DAYS + 1) * DAY),
    );
    expect(await count('tags', 'id = ?', tId)).toBe(0);
    expect(await count('item_tags', 'tag_id = ?', tId)).toBe(0);
  });
});

describe("the owner's exit test (2026-12-01): rename, retype, rename back", () => {
  it('a rename takes over the name of an empty tag; a new tag owns its name', async () => {
    const old = uniq('Qzmeteor');
    const item = await publicItem('Exit test item', [old]);
    const id = await tagId(old);
    const plural = `${old}s`;
    await renameTag(env.DB, id, plural, ACTOR);
    // The old name is typed on another item: a new tag that owns that address now.
    const other = await createItem(env.DB, { title: 'Retyped' }, ACTOR);
    await setItemTags(env.DB, other.id, [old], ACTOR);
    expect(await count('tag_redirects', 'old_slug = ?', old.toLowerCase())).toBe(0);
    expect(await publicTagRedirect(env.DB, old.toLowerCase())).toBeNull();
    // ...and then taken off again: an empty tag.
    await setItemTags(env.DB, other.id, [], ACTOR);

    // Renaming back takes the empty tag's name instead of refusing.
    await renameTag(env.DB, id, old, ACTOR);
    expect((await getItem(env.DB, item.id)).tagNames).toEqual([old]);
    expect(
      (await listTags(env.DB)).filter((t) => t.name.toLowerCase() === old.toLowerCase()),
    ).toHaveLength(1);

    // A tag that still has items is not taken over: that's a merge.
    const busy = uniq('Qzbusy');
    await publicItem('Busy tag item', [busy]);
    await rejectsWith(renameTag(env.DB, id, busy, ACTOR), 'conflict', 'tag_exists');
  });
});

describe('one Rename box: rename, or combine with a tag that has the name (D-90)', () => {
  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (err) {
      expect(err).toBeInstanceOf(DomainError);
      return err as DomainError;
    }
    throw new Error('expected a rejection');
  };

  it('a free name renames', async () => {
    const old = uniq('Qzfree');
    const item = await publicItem('Free name item', [old]);
    const renamed = `${old}x`;
    const r = await renameOrCombineTag(env.DB, await tagId(old), renamed, ACTOR);
    expect(r).toEqual({ kind: 'renamed', name: renamed, items: 1 });
    expect((await getItem(env.DB, item.id)).tagNames).toEqual([renamed]);
  });

  it('a taken name asks first, with both counts; combine keeps the typed spelling', async () => {
    const mine = uniq('Qzmine');
    const theirs = uniq('Qztheirs').toLowerCase();
    const a = await publicItem('Combine A', [mine]);
    const b = await publicItem('Combine B', [theirs]);
    const c = await publicItem('Combine C', [mine, theirs]);
    const id = await tagId(mine);
    const typed = theirs.toUpperCase();

    const e = await refusal(renameOrCombineTag(env.DB, id, typed, ACTOR));
    expect(e.code).toBe('conflict');
    // Made from a lower-case name, the tag got the capitals rule.
    expect(e.details).toMatchObject({
      reasons: ['tag_exists'],
      tag: nameCase(theirs),
      items: 2,
      mine: 2,
    });
    expect((await getItem(env.DB, a.id)).tagNames).toEqual([mine]); // nothing changed yet

    const r = await renameOrCombineTag(env.DB, id, typed, ACTOR, { combine: true });
    expect(r).toEqual({ kind: 'combined', name: typed, items: 3 });
    for (const item of [a, b, c]) {
      expect((await getItem(env.DB, item.id)).tagNames).toEqual([typed]);
    }
    expect((await listTags(env.DB)).some((t) => t.name === mine)).toBe(false);
    expect(await publicTagRedirect(env.DB, mine.toLowerCase())).toBe(theirs);
  });

  it('a name held by a tag in the trash is refused, naming it', async () => {
    const mine = uniq('Qzlive');
    const gone = uniq('Qzgone');
    await publicItem('Trash clash A', [mine]);
    await publicItem('Trash clash B', [gone]);
    await trashTag(env.DB, await tagId(gone), ACTOR);
    const e = await refusal(
      renameOrCombineTag(env.DB, await tagId(mine), gone, ACTOR, { combine: true }),
    );
    expect(e.details).toMatchObject({ reasons: ['tag_in_trash'], tag: gone });
  });

  it('an unused tag is removed outright, not trashed; listTags marks it', async () => {
    const used = uniq('Qzused');
    const spare = uniq('Qzspare');
    const item = await publicItem('Unused tag item', [used, spare]);
    await setItemTags(env.DB, item.id, [used], ACTOR);
    const listed = await listTags(env.DB);
    expect(listed.find((t) => t.name === spare)?.unused).toBe(true);
    expect(listed.find((t) => t.name === used)?.unused).toBe(false);

    const id = await tagId(spare);
    expect(await trashTag(env.DB, id, ACTOR)).toBe(0);
    expect(await count('tags', 'id = ?', id)).toBe(0);
    // The name is free again at once.
    await setItemTags(env.DB, item.id, [used, spare], ACTOR);
    expect((await getItem(env.DB, item.id)).tagNames.toSorted()).toEqual([used, spare].toSorted());
  });

  it('a tag only on items in the trash is not unused: it goes to the tag trash', async () => {
    const t = uniq('Qzonlytrashed');
    const item = await publicItem('Trashed item with tag', [t]);
    await env.DB.prepare('UPDATE items SET deleted_at = ? WHERE id = ?')
      .bind(new Date().toISOString(), item.id)
      .run();
    const summary = (await listTags(env.DB)).find((x) => x.name === t);
    expect(summary).toMatchObject({ itemCount: 0, unused: false });
    expect(await trashTag(env.DB, summary?.id ?? '', ACTOR)).toBe(1);
    expect(await count('item_tags', 'tag_id = ?', summary?.id ?? '')).toBe(1);
  });
});
