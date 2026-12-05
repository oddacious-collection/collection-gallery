/**
 * Public filters and sorts, M3 step 9 (PUB-03, D-82, INV-1).
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import {
  createField,
  publicItemsWithField,
  setCategoryFields,
  setFieldVisibility,
  setItemFieldValues,
} from '../src/admin/fields.ts';
import { createItem, setItemCategories, setItemStatus, setItemTags } from '../src/admin/items.ts';
import { listTags, renameTag, trashTag } from '../src/admin/tags.ts';
import {
  contextPosition,
  listContextCards,
  listPublicFilterFields,
  listPublicTags,
  publicTagRedirect,
  type ListContext,
} from '../src/public/catalog.ts';
import { ACTOR, insertMedia } from './db-helpers.ts';

let n = 0;
const uniq = (s: string) => `${s}${++n}`;

async function publicItem(
  title: string,
  categoryIds: string[],
  postedAt: string,
  tags: string[] = [],
) {
  const item = await createItem(env.DB, { title, postedAt }, ACTOR);
  await setItemCategories(env.DB, item.id, categoryIds, ACTOR);
  await insertMedia(item.id);
  if (tags.length) await setItemTags(env.DB, item.id, tags, ACTOR);
  await setItemStatus(env.DB, item.id, 'public', ACTOR);
  return item;
}
const titles = async (ctx: ListContext) =>
  (await listContextCards(env.DB, ctx, 0, 100)).cards.map((c) => c.title);
const slugOfTag = async (name: string) =>
  (await listTags(env.DB)).find((t) => t.name === name)?.slug ?? '';

describe('filters', () => {
  it('categories (any, with subcategories), tags (all), posted months', async () => {
    const top = await createCategory(env.DB, { name: uniq('Ftop') }, ACTOR);
    const sub = await createCategory(env.DB, { name: uniq('Fsub'), parentId: top.id }, ACTOR);
    const other = await createCategory(env.DB, { name: uniq('Fother') }, ACTOR);
    const [ta, tb] = [uniq('Ftaga'), uniq('Ftagb')];
    await publicItem('F one', [sub.id], '2024-01-15T00:00:00.000Z', [ta, tb]);
    await publicItem('F two', [other.id], '2024-02-29T23:59:00.000Z', [ta]);
    await publicItem('F three', [top.id], '2024-03-01T00:00:00.000Z', [tb]);
    const all = { kind: 'all' } as const;

    expect(await titles({ ...all, filters: { categories: [top.slug] }, sort: 'title' })).toEqual([
      'F one',
      'F three',
    ]);
    expect(
      await titles({ ...all, filters: { categories: [sub.slug, other.slug] }, sort: 'title' }),
    ).toEqual(['F one', 'F two']);
    const [sa, sb] = [await slugOfTag(ta), await slugOfTag(tb)];
    expect(await titles({ ...all, filters: { tags: [sa] }, sort: 'title' })).toEqual([
      'F one',
      'F two',
    ]);
    expect(await titles({ ...all, filters: { tags: [sa, sb] } })).toEqual(['F one']);
    expect(
      await titles({ ...all, filters: { tags: [sa], from: '2024-02', to: '2024-02' } }),
    ).toEqual(['F two']);
    // A filter value that isn't a valid name matches nothing (never everything).
    expect(await titles({ ...all, filters: { tags: ['Not A Slug'] } })).toEqual([]);
  });

  it('fields: only public, live, applicable choice and number values (INV-1)', async () => {
    const cat = await createCategory(env.DB, { name: uniq('Fcoins') }, ACTOR);
    const away = await createCategory(env.DB, { name: uniq('Faway') }, ACTOR);
    const metal = await createField(
      env.DB,
      { label: uniq('Metal'), type: 'select', options: ['Gold', 'Silver'] },
      ACTOR,
    );
    const grams = await createField(env.DB, { label: uniq('Grams'), type: 'number' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [metal.id, grams.id], ACTOR);
    const gold = await publicItem('Gold coin', [cat.id], '2024-05-01T00:00:00.000Z');
    const silver = await publicItem('Silver coin', [cat.id, away.id], '2024-05-02T00:00:00.000Z');
    await setItemFieldValues(env.DB, gold.id, { [metal.id]: 'Gold', [grams.id]: '7.98' }, ACTOR);
    await setItemFieldValues(
      env.DB,
      silver.id,
      { [metal.id]: 'Silver', [grams.id]: '31.1' },
      ACTOR,
    );
    const all = { kind: 'all' } as const;
    const byMetal = (value: string) =>
      titles({ ...all, filters: { fields: [{ key: metal.key, value }] } });

    // Still private: no filter can find them, and they aren't offered.
    expect(await byMetal('Gold')).toEqual([]);
    expect((await listPublicFilterFields(env.DB)).some((f) => f.key === metal.key)).toBe(false);

    for (const f of [metal, grams]) {
      await setFieldVisibility(
        env.DB,
        f.id,
        'public',
        await publicItemsWithField(env.DB, f.id),
        ACTOR,
      );
    }
    expect(await byMetal('Gold')).toEqual(['Gold coin']);
    expect(await titles({ ...all, filters: { fields: [{ key: grams.key, min: 10 }] } })).toEqual([
      'Silver coin',
    ]);
    expect(
      await titles({ ...all, filters: { fields: [{ key: grams.key, min: 5, max: 10 }] } }),
    ).toEqual(['Gold coin']);
    const offered = (await listPublicFilterFields(env.DB)).find((f) => f.key === metal.key);
    expect(offered?.options).toEqual(['Gold', 'Silver']);
    const range = (await listPublicFilterFields(env.DB)).find((f) => f.key === grams.key);
    expect([range?.min, range?.max]).toEqual([7.98, 31.1]);

    // The silver coin leaves the category: its value no longer applies, so
    // filtering for it must not find it.
    await setItemCategories(env.DB, silver.id, [away.id], ACTOR);
    expect(await byMetal('Silver')).toEqual([]);
    expect(
      (await listPublicFilterFields(env.DB)).find((f) => f.key === metal.key)?.options,
    ).toEqual(['Gold']);
    // A private item never shows up either.
    await setItemStatus(env.DB, gold.id, 'private', ACTOR);
    expect(await byMetal('Gold')).toEqual([]);
  });
});

describe('sorts and positions', () => {
  it('title both ways, oldest, category tree; position follows the sort', async () => {
    const tag = uniq('Fsort');
    const b = await createCategory(env.DB, { name: uniq('Fb-cat') }, ACTOR);
    const a = await createCategory(env.DB, { name: uniq('Fa-cat') }, ACTOR);
    await publicItem('Sort banana', [a.id], '2024-06-03T00:00:00.000Z', [tag]);
    await publicItem('Sort apple', [b.id], '2024-06-01T00:00:00.000Z', [tag]);
    await publicItem('Sort cherry', [b.id], '2024-06-02T00:00:00.000Z', [tag]);
    const base: ListContext = { kind: 'all', filters: { tags: [await slugOfTag(tag)] } };

    expect(await titles(base)).toEqual(['Sort banana', 'Sort cherry', 'Sort apple']);
    expect(await titles({ ...base, sort: 'oldest' })).toEqual([
      'Sort apple',
      'Sort cherry',
      'Sort banana',
    ]);
    expect(await titles({ ...base, sort: 'title' })).toEqual([
      'Sort apple',
      'Sort banana',
      'Sort cherry',
    ]);
    expect(await titles({ ...base, sort: 'title-desc' })).toEqual([
      'Sort cherry',
      'Sort banana',
      'Sort apple',
    ]);
    // Category b was created first, so it comes first in the tree; newest first inside.
    expect(await titles({ ...base, sort: 'category' })).toEqual([
      'Sort cherry',
      'Sort apple',
      'Sort banana',
    ]);
    expect(await contextPosition(env.DB, { ...base, sort: 'title' }, 'sort-cherry')).toBe(2);
    expect(await contextPosition(env.DB, { ...base, sort: 'category' }, 'sort-banana')).toBe(2);
    expect(await contextPosition(env.DB, base, 'not-in-it')).toBeNull();
  });
});

describe('the public tag list and old tag addresses', () => {
  it('only tags on public items, most used first; never trashed ones', async () => {
    const [often, once, hidden, binned] = [
      uniq('Foften'),
      uniq('Fonce'),
      uniq('Fhidden'),
      uniq('Fbinned'),
    ];
    const cat = await createCategory(env.DB, { name: uniq('Ftags') }, ACTOR);
    await publicItem('Tag one', [cat.id], '2024-07-01T00:00:00.000Z', [often, once, binned]);
    await publicItem('Tag two', [cat.id], '2024-07-02T00:00:00.000Z', [often]);
    const draft = await createItem(env.DB, { title: 'Tag draft' }, ACTOR);
    await setItemTags(env.DB, draft.id, [hidden], ACTOR);
    await trashTag(
      env.DB,
      (await listTags(env.DB)).find((t) => t.name === binned)?.id ?? '',
      ACTOR,
    );

    const list = await listPublicTags(env.DB);
    const names = list.map((t) => t.name);
    expect(names).toContain(often);
    expect(names).toContain(once);
    expect(names).not.toContain(hidden);
    expect(names).not.toContain(binned);
    expect(names.indexOf(often)).toBeLessThan(names.indexOf(once));
    expect(list.find((t) => t.name === often)?.count).toBe(2);
  });

  it("a renamed tag's old address points at the new one", async () => {
    const old = uniq('Fold');
    const cat = await createCategory(env.DB, { name: uniq('Fren') }, ACTOR);
    await publicItem('Renamed tag', [cat.id], '2024-08-01T00:00:00.000Z', [old]);
    const id = (await listTags(env.DB)).find((t) => t.name === old)?.id ?? '';
    const fresh = uniq('Fnew');
    await renameTag(env.DB, id, fresh, ACTOR);
    expect(await publicTagRedirect(env.DB, old.toLowerCase())).toBe(fresh.toLowerCase());
    expect(await publicTagRedirect(env.DB, 'never-a-tag')).toBeNull();
    await trashTag(env.DB, id, ACTOR);
    expect(await publicTagRedirect(env.DB, old.toLowerCase())).toBeNull();
  });
});
