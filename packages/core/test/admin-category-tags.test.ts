/**
 * Suggested tags per category (D-91): saved by name, inherited by
 * subcategories, never applied on their own, and kept in step with tag
 * renames, combines, the tag trash and deletion.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory, deleteCategory } from '../src/admin/categories.ts';
import {
  categoryTagNames,
  categoryTagSuggestionMap,
  inheritedTagNames,
  setCategoryTagNames,
  suggestedTagsForItem,
} from '../src/admin/category-tags.ts';
import { DomainError } from '../src/admin/domain-error.ts';
import { createItem, getItem, setItemCategories, setItemTags } from '../src/admin/items.ts';
import {
  listTags,
  purgeTagNow,
  renameOrCombineTag,
  restoreTag,
  trashTag,
} from '../src/admin/tags.ts';
import { ACTOR, count } from './db-helpers.ts';

let n = 0;
const uniq = (s: string) => `${s}${++n}`;

const tagId = async (name: string) => {
  const t = (await listTags(env.DB)).find((x) => x.name === name);
  if (!t) throw new Error(`no tag ${name}`);
  return t.id;
};

/** A parent category with a child, and an item filed under the child. */
async function setup() {
  const parent = await createCategory(env.DB, { name: uniq('Qz Meteorites ') }, ACTOR);
  const child = await createCategory(
    env.DB,
    { name: uniq('Qz Chondrites '), parentId: parent.id },
    ACTOR,
  );
  const item = await createItem(env.DB, { title: uniq('Qz rock ') }, ACTOR);
  await setItemCategories(env.DB, item.id, [child.id], ACTOR);
  return { parent, child, item };
}

async function rejects(p: Promise<unknown>): Promise<DomainError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(DomainError);
    return err as DomainError;
  }
  throw new Error('expected a rejection');
}

describe('suggested tags per category (D-91)', () => {
  it('saves in order, once per tag address, using an existing tag’s spelling', async () => {
    const { parent, item } = await setup();
    const existing = uniq('Qz Fusion crust ');
    await setItemTags(env.DB, item.id, [existing], ACTOR);
    const saved = await setCategoryTagNames(
      env.DB,
      parent.id,
      ['Oriented', existing.toUpperCase(), 'oriented', 'Witnessed fall'],
      ACTOR,
    );
    expect(saved).toEqual(['Oriented', existing, 'Witnessed fall']);
    expect(await categoryTagNames(env.DB, parent.id)).toEqual(saved);
    // No tag is created just by suggesting it.
    expect((await listTags(env.DB)).some((t) => t.name === 'Witnessed fall')).toBe(false);
  });

  it('refuses tag names the item form refuses, and unknown categories', async () => {
    const { parent } = await setup();
    await expect(setCategoryTagNames(env.DB, parent.id, ['🙂'], ACTOR)).rejects.toThrow();
    expect((await rejects(setCategoryTagNames(env.DB, 'nope', ['Iron'], ACTOR))).code).toBe(
      'not_found',
    );
  });

  it('items in a subcategory also get the parent’s suggestions, A–Z, and nothing is applied', async () => {
    const { parent, child, item } = await setup();
    const a = uniq('Qzparenttag');
    const b = uniq('Qzchildtag');
    await setCategoryTagNames(env.DB, parent.id, [a], ACTOR);
    await setCategoryTagNames(env.DB, child.id, [b, a], ACTOR);
    expect(await suggestedTagsForItem(env.DB, item.id)).toEqual([b, a]); // A–Z (D-92)
    expect((await getItem(env.DB, item.id)).tagNames).toEqual([]);
    expect(await inheritedTagNames(env.DB, child.id)).toEqual([
      { category: parent.name, tags: [a] },
    ]);
    const map = await categoryTagSuggestionMap(env.DB);
    expect(map[child.id]).toEqual([b, a]);
    expect(map[parent.id]).toEqual([a]);
  });

  it('follows a rename and a combine; a category with both keeps one', async () => {
    const { parent, item } = await setup();
    const old = uniq('Qzold');
    const other = uniq('Qzother');
    await setItemTags(env.DB, item.id, [old], ACTOR);
    await setCategoryTagNames(env.DB, parent.id, [old, other], ACTOR);

    await renameOrCombineTag(env.DB, await tagId(old), `${old}x`, ACTOR);
    expect(await categoryTagNames(env.DB, parent.id)).toEqual([`${old}x`, other]);

    // `other` becomes a real tag, then the first is combined into it, typed in capitals.
    const second = await createItem(env.DB, { title: 'Second' }, ACTOR);
    await setItemTags(env.DB, second.id, [other], ACTOR);
    await renameOrCombineTag(env.DB, await tagId(`${old}x`), other.toUpperCase(), ACTOR, {
      combine: true,
    });
    expect(await categoryTagNames(env.DB, parent.id)).toEqual([other.toUpperCase()]);
  });

  it('hides a tag while it is in the trash; deleting it for good removes it', async () => {
    const { parent, item } = await setup();
    const t = uniq('Qztrashsugg');
    const keep = uniq('Qzkeepsugg');
    const other = await createItem(env.DB, { title: 'Holder' }, ACTOR);
    await setItemTags(env.DB, other.id, [t], ACTOR);
    await setCategoryTagNames(env.DB, parent.id, [t, keep], ACTOR);
    const id = await tagId(t);

    await trashTag(env.DB, id, ACTOR);
    expect(await suggestedTagsForItem(env.DB, item.id)).toEqual([keep]);
    expect((await categoryTagSuggestionMap(env.DB))[parent.id]).toEqual([keep]);
    const e = await rejects(setCategoryTagNames(env.DB, parent.id, [t], ACTOR));
    expect(e.details).toMatchObject({ reasons: ['tag_in_trash'], tag: t });

    await restoreTag(env.DB, id, ACTOR);
    expect(await suggestedTagsForItem(env.DB, item.id)).toEqual([keep, t]);

    await trashTag(env.DB, id, ACTOR);
    await purgeTagNow(env.DB, id, ACTOR);
    expect(await categoryTagNames(env.DB, parent.id)).toEqual([keep]);
  });

  it('removing an unused tag removes its suggestions; deleting a category removes its list', async () => {
    const { parent, child, item } = await setup();
    const t = uniq('Qzunusedsugg');
    await setItemTags(env.DB, item.id, [t], ACTOR);
    await setItemTags(env.DB, item.id, [], ACTOR);
    await setCategoryTagNames(env.DB, child.id, [t], ACTOR);
    await trashTag(env.DB, await tagId(t), ACTOR); // unused: removed outright
    expect(await categoryTagNames(env.DB, child.id)).toEqual([]);

    await setCategoryTagNames(env.DB, child.id, ['Iron'], ACTOR);
    await setItemCategories(env.DB, item.id, [parent.id], ACTOR);
    await deleteCategory(env.DB, child.id, ACTOR);
    expect(await count('category_tag_suggestions', 'category_id = ?', child.id)).toBe(0);
  });
});
