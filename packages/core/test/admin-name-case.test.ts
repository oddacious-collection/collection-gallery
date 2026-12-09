/**
 * Train 1 lane A: the capitals rule where categories and tags are named,
 * drafts' hashtag offers (D-42) following renames and combines (D-84), and
 * using a trashed tag's name restoring it (owner, 2026-12-08, amending D-84).
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory, updateCategory } from '../src/admin/categories.ts';
import { createItem, getItem, restoredNote, setItemTags } from '../src/admin/items.ts';
import { processSheetRows } from '../src/admin/sheet.ts';
import { listTags, renameOrCombineTag, renameTag, trashTag } from '../src/admin/tags.ts';
import { sortTagNames } from '../src/tag-order.ts';
import { ACTOR } from './db-helpers.ts';

let n = 0;
/** A lower-case word no other test uses. */
const word = (s: string) => `${s}${Date.now().toString(36)}${++n}`;

/** The word with a capital first letter, as the capitals rule makes it. */
const cap = (w: string) => `${w.charAt(0).toUpperCase()}${w.slice(1)}`;

const tagNamed = async (name: string) => {
  const t = (await listTags(env.DB)).find((x) => x.name === name);
  if (!t) throw new Error(`no tag ${name}`);
  return t;
};

const offersOf = async (itemId: string) =>
  JSON.parse((await getItem(env.DB, itemId)).suggestedTags ?? 'null') as string[] | null;

describe('categories get the capitals rule', () => {
  it('when created, with the same web address', async () => {
    const c = await createCategory(env.DB, { name: 'rocks of   the moon' }, ACTOR);
    expect(c.name).toBe('Rocks of the Moon');
    expect(c.slug).toBe('rocks-of-the-moon');
    const kept = await createCategory(env.DB, { name: 'NASA finds', parentId: c.id }, ACTOR);
    expect(kept.name).toBe('NASA Finds');
    expect(kept.slug).toBe('nasa-finds');
  });

  it('when renamed; the address changes only if asked', async () => {
    const c = await createCategory(env.DB, { name: 'Tektites' }, ACTOR);
    const renamed = await updateCategory(env.DB, c.id, { name: 'tektites of the world' }, ACTOR);
    expect(renamed.name).toBe('Tektites of the World');
    expect(renamed.slug).toBe(c.slug);
    const typed = await updateCategory(env.DB, c.id, { name: 'McDonald tektites' }, ACTOR);
    expect(typed.name).toBe('McDonald Tektites');
  });
});

describe('tags get the capitals rule', () => {
  it('a new tag is capitalized; an existing tag keeps its own spelling', async () => {
    const a = await createItem(env.DB, { title: 'Caps A' }, ACTOR);
    const w = word('stone');
    await setItemTags(env.DB, a.id, [`${w} of the moon`, 'NASA'], ACTOR);
    expect((await getItem(env.DB, a.id)).tagNames).toEqual(
      expect.arrayContaining([`${cap(w)} of the Moon`, 'NASA']),
    );
    // Typed lower-case again on another item: the same tag, spelled as it is.
    const b = await createItem(env.DB, { title: 'Caps B' }, ACTOR);
    await setItemTags(env.DB, b.id, [`${w} OF THE MOON`], ACTOR);
    expect((await getItem(env.DB, b.id)).tagNames).toEqual([`${cap(w)} of the Moon`]);
  });

  it('rename and combine apply it to the typed name', async () => {
    const item = await createItem(env.DB, { title: 'Caps rename' }, ACTOR);
    const w = word('qzr');
    await setItemTags(env.DB, item.id, [w], ACTOR);
    const tag = await tagNamed(`${cap(w)}`);
    const row = await renameTag(env.DB, tag.id, `${w} glass`, ACTOR);
    expect(row.name).toBe(`${cap(w)} Glass`);
    expect(row.slug).toBe(`${w}-glass`);
    const r = await renameOrCombineTag(env.DB, tag.id, `the ${w} glass`, ACTOR);
    expect(r.name).toBe(`The ${cap(w)} Glass`);
    // Capitals are never taken away.
    const again = await renameOrCombineTag(env.DB, tag.id, `the ${w} glass`.toUpperCase(), ACTOR);
    expect(again.name).toBe(`THE ${w.toUpperCase()} GLASS`);
  });
});

describe("drafts' hashtag offers follow the tag manager", () => {
  it('a renamed or combined tag is offered by its current name', async () => {
    const old = word('stonetools');
    const other = await createItem(env.DB, { title: 'Has the tag' }, ACTOR);
    await setItemTags(env.DB, other.id, [old], ACTOR);
    const tag = await tagNamed(`${cap(old)}`);
    await renameTag(env.DB, tag.id, `Stone Tools ${old}`, ACTOR);

    const draft = await createItem(env.DB, { title: 'Draft', suggestedTags: [old] }, ACTOR);
    expect(await offersOf(draft.id)).toEqual([`Stone Tools ${cap(old)}`]);

    // Combined into another tag: offered as that one.
    const into = word('lithics');
    const third = await createItem(env.DB, { title: 'Into' }, ACTOR);
    await setItemTags(env.DB, third.id, [into], ACTOR);
    await renameOrCombineTag(env.DB, tag.id, into, ACTOR, { combine: true });
    expect(await offersOf(draft.id)).toEqual([`${cap(into)}`]);

    // The list as stored is unchanged (the spreadsheet reads that).
    expect((await getItem(env.DB, draft.id, { storedOffers: true })).suggestedTags).toBe(
      JSON.stringify([old]),
    );
    // Re-importing the stored list from a spreadsheet changes nothing.
    const [row] = await processSheetRows(
      env.DB,
      {
        mode: 'preview',
        columns: ['id', 'suggested_tags'],
        rows: [{ line: 2, cells: { id: draft.id, suggested_tags: [old] } }],
      },
      ACTOR,
    );
    expect(row?.action).toBe('unchanged');
  });

  it('a tag in the trash is offered (directly or through a redirect), and adding it restores it', async () => {
    const gone = word('gone');
    const moved = word('moved');
    const keep = word('keep');
    const holder = await createItem(env.DB, { title: 'Holder' }, ACTOR);
    await setItemTags(env.DB, holder.id, [gone, moved], ACTOR);
    const goneTag = await tagNamed(cap(gone));
    const movedTag = await tagNamed(cap(moved));
    await renameTag(env.DB, movedTag.id, `${moved} renamed`, ACTOR);
    await trashTag(env.DB, goneTag.id, ACTOR);
    await trashTag(env.DB, movedTag.id, ACTOR);
    expect((await getItem(env.DB, holder.id)).tagNames).toEqual([]);

    const draft = await createItem(
      env.DB,
      { title: 'Draft trash', suggestedTags: [gone, moved, keep] },
      ACTOR,
    );
    // The old redirected name is offered as the tag's current name.
    const offers = await offersOf(draft.id);
    expect(offers).toEqual([cap(gone), `${cap(moved)} Renamed`, cap(keep)]);

    // Clicking the offers (as the editor does): both come back from the
    // trash, with their old links (the holder has them again), and are added.
    const { restored } = await setItemTags(env.DB, draft.id, offers ?? [], ACTOR);
    expect(restored).toEqual([
      { name: cap(gone), others: 1 },
      { name: `${cap(moved)} Renamed`, others: 1 },
    ]);
    expect(restoredNote(restored)).toBe(
      `Restored “${cap(gone)}” from the trash (it's back on 1 other item too). Restored “${cap(moved)} Renamed” from the trash (it's back on 1 other item too).`,
    );
    expect((await getItem(env.DB, draft.id)).tagNames).toEqual(
      sortTagNames([cap(gone), `${cap(moved)} Renamed`, cap(keep)]),
    );
    expect((await getItem(env.DB, holder.id)).tagNames).toEqual(
      sortTagNames([cap(gone), `${cap(moved)} Renamed`]),
    );
    const live = await listTags(env.DB);
    for (const t of [goneTag, movedTag]) {
      expect(live.find((x) => x.id === t.id)?.deletedAt).toBeNull();
    }
    // The renamed tag's old address still leads to it.
    expect(await offersOf(draft.id)).toEqual(offers);
  });

  it('typing a trashed tag’s name restores it; nothing else is restored', async () => {
    const back = word('back');
    const stays = word('stays');
    const holder = await createItem(env.DB, { title: 'Typed holder' }, ACTOR);
    await setItemTags(env.DB, holder.id, [back, stays], ACTOR);
    const backTag = await tagNamed(cap(back));
    const staysTag = await tagNamed(cap(stays));
    await trashTag(env.DB, backTag.id, ACTOR);
    await trashTag(env.DB, staysTag.id, ACTOR);

    const { restored } = await setItemTags(env.DB, holder.id, [back.toUpperCase()], ACTOR);
    expect(restored).toEqual([{ name: cap(back), others: 0 }]);
    expect(restoredNote(restored)).toBe(`Restored “${cap(back)}” from the trash.`);
    expect((await getItem(env.DB, holder.id)).tagNames).toEqual([cap(back)]);
    // The other trashed tag keeps its link, still in the trash.
    expect((await listTags(env.DB)).find((t) => t.id === staysTag.id)?.deletedAt).not.toBeNull();
    const { restored: again } = await setItemTags(env.DB, holder.id, [cap(back)], ACTOR);
    expect(again).toEqual([]);
    expect(restoredNote(again)).toBeUndefined();
  });

  it('an existing tag is offered by its spelling, and repeats are shown once', async () => {
    const w = word('meteorite');
    const holder = await createItem(env.DB, { title: 'Spelling' }, ACTOR);
    await setItemTags(env.DB, holder.id, [`${w.toUpperCase()}`], ACTOR);
    const draft = await createItem(
      env.DB,
      { title: 'Draft spelling', suggestedTags: [w, w.toUpperCase(), `${w}!`, '🙂'] },
      ACTOR,
    );
    // An offer with no letters or digits is left as it was.
    expect(await offersOf(draft.id)).toEqual([w.toUpperCase(), '🙂']);
  });

  it('typing an old name still makes a new tag that owns it (D-84)', async () => {
    const old = word('qzowned');
    const holder = await createItem(env.DB, { title: 'Owner' }, ACTOR);
    await setItemTags(env.DB, holder.id, [old], ACTOR);
    const tag = await tagNamed(`${cap(old)}`);
    await renameTag(env.DB, tag.id, `${old} new`, ACTOR);
    const draft = await createItem(env.DB, { title: 'Typed', suggestedTags: [old] }, ACTOR);
    expect(await offersOf(draft.id)).toEqual([`${cap(old)} New`]);

    await setItemTags(env.DB, draft.id, [old], ACTOR);
    const item = await getItem(env.DB, draft.id);
    const fresh = `${cap(old)}`;
    expect(item.tagNames).toEqual([fresh]);
    // The old address now belongs to the new tag, so that's what is offered.
    expect(await offersOf(draft.id)).toEqual([fresh]);
  });

  it('an item without hashtags has none', async () => {
    const item = await createItem(env.DB, { title: 'No hashtags' }, ACTOR);
    expect((await getItem(env.DB, item.id)).suggestedTags).toBeNull();
  });

  it('works past the database limit on listed values (over 90 hashtags)', async () => {
    const words = Array.from({ length: 150 }, (_, i) => `many${i}x`);
    const draft = await createItem(env.DB, { title: 'Many', suggestedTags: words }, ACTOR);
    expect(await offersOf(draft.id)).toHaveLength(150);
  });
});
