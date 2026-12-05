/**
 * The admin item list (ADM-10/11/12, D-80, D-85): filters, sorts, admin
 * search and "I got it".
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import { DomainError } from '../src/admin/domain-error.ts';
import {
  createField,
  itemFieldsView,
  setCategoryFields,
  setItemFieldValues,
} from '../src/admin/fields.ts';
import {
  adminListHref,
  parseAdminListQuery,
  searchAdminItems,
  type AdminListQuery,
} from '../src/admin/item-list.ts';
import {
  createItem,
  getItem,
  setItemCategories,
  setItemStatus,
  setItemTags,
  trashItem,
} from '../src/admin/items.ts';
import { listTags } from '../src/admin/tags.ts';
import { acquireWishlistItem } from '../src/admin/wishlist.ts';
import { ACTOR, insertMedia } from './db-helpers.ts';

let n = 0;
const uniq = (s: string) => `${s}${++n}`;
const query = (s: string) => parseAdminListQuery(new URLSearchParams(s));
const titles = async (q: AdminListQuery) =>
  (await searchAdminItems(env.DB, q, 500)).rows.map((r) => r.title);

describe('the list address', () => {
  it('parses what makes sense, drops the rest, and round-trips', () => {
    const q = query(
      'view=draft&q=%20olivine%20&price_min=10&bought_from=2024-01-01&sort=price&dir=asc&page=2',
    );
    expect(q).toMatchObject({
      view: 'draft',
      q: 'olivine',
      priceMin: 10,
      sort: 'price',
      dir: 'asc',
      page: 2,
    });
    expect(adminListHref(q)).toBe(
      '/items?view=draft&q=olivine&price_min=10&bought_from=2024-01-01&sort=price&dir=asc&page=2',
    );
    const bad = query('view=nope&price_min=cheap&cat=x&sort=weird&page=-3&missing=everything');
    expect(bad).toEqual({ view: 'all', sort: 'updated', dir: 'desc', page: 1 });
    expect(adminListHref(bad)).toBe('/items');
  });
});

describe('filters, search and sorts', () => {
  it('admin search finds private text: notes, caption, field values, tags', async () => {
    const tag = uniq('Zqtag');
    const cat = await createCategory(env.DB, { name: uniq('List cat ') }, ACTOR);
    const field = await createField(env.DB, { label: uniq('List field '), type: 'text' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [field.id], ACTOR);
    const a = await createItem(
      env.DB,
      { title: uniq('Noted item '), notes: 'paid xqwnote cash' },
      ACTOR,
    );
    const b = await createItem(
      env.DB,
      { title: uniq('Captioned '), sourceCaption: 'old xqwcaption' },
      ACTOR,
    );
    const c = await createItem(env.DB, { title: uniq('Fielded ') }, ACTOR);
    await setItemCategories(env.DB, c.id, [cat.id], ACTOR);
    await setItemFieldValues(env.DB, c.id, { [field.id]: 'Xqwvalue' }, ACTOR);
    const d = await createItem(env.DB, { title: uniq('Tagged ') }, ACTOR);
    await setItemTags(env.DB, d.id, [tag], ACTOR);

    expect(await titles(query('q=XQWNOTE'))).toEqual([a.title]);
    expect(await titles(query('q=xqwcaption'))).toEqual([b.title]);
    expect(await titles(query('q=xqwvalue'))).toEqual([c.title]);
    expect(await titles(query(`q=${tag.toLowerCase()}`))).toEqual([d.title]);
    // Characters that would be wildcards elsewhere are plain text here.
    expect(await titles(query('q=%25'))).toEqual([]);
    // The field filter.
    expect(await titles(query(`field=${field.id}&field_value=XQW`))).toEqual([c.title]);
    expect(await titles(query(`field=${field.id}`))).toEqual([c.title]);
  });

  it('category (with subcategories), tag, parting, missing photo/alt/category', async () => {
    const top = await createCategory(env.DB, { name: uniq('Top ') }, ACTOR);
    const sub = await createCategory(env.DB, { name: uniq('Sub '), parentId: top.id }, ACTOR);
    const inSub = await createItem(env.DB, { title: uniq('In sub '), openToParting: true }, ACTOR);
    await setItemCategories(env.DB, inSub.id, [sub.id], ACTOR);
    await insertMedia(inSub.id); // alt text is empty
    const tag = uniq('Zqfilter');
    await setItemTags(env.DB, inSub.id, [tag], ACTOR);
    const tagId = (await listTags(env.DB)).find((t) => t.name === tag)?.id ?? '';

    expect(await titles(query(`cat=${top.id}`))).toEqual([inSub.title]);
    expect(await titles(query(`tag=${tagId}`))).toEqual([inSub.title]);
    expect(await titles(query(`cat=${top.id}&parting=1`))).toEqual([inSub.title]);
    expect(await titles(query(`cat=${top.id}&missing=alt`))).toEqual([inSub.title]);
    expect(await titles(query(`cat=${top.id}&missing=photo`))).toEqual([]);
    const bare = await createItem(env.DB, { title: uniq('Bare ') }, ACTOR);
    const missingBoth = await titles(query('missing=category'));
    expect(missingBoth).toContain(bare.title);
    expect(missingBoth).not.toContain(inSub.title);
    expect(await titles(query('missing=photo'))).toContain(bare.title);
  });

  it('price and date ranges, views, sorts with empty values last', async () => {
    const tag = uniq('Zqprice');
    const mk = async (title: string, cents: number | null, date: string | null) => {
      const it = await createItem(
        env.DB,
        { title, purchasePriceCents: cents, purchaseDate: date },
        ACTOR,
      );
      await setItemTags(env.DB, it.id, [tag], ACTOR);
      return it;
    };
    const cheap = await mk(uniq('Cheap '), 500, '2024-03-01');
    const dear = await mk(uniq('Dear '), 25_000, '2025-07-10');
    const unknown = await mk(uniq('Unpriced '), null, null);
    const tagId = (await listTags(env.DB)).find((t) => t.name === tag)?.id ?? '';
    const base = `tag=${tagId}`;

    expect(await titles(query(`${base}&price_min=10`))).toEqual([dear.title]);
    expect(await titles(query(`${base}&price_max=10`))).toEqual([cheap.title]);
    expect(await titles(query(`${base}&bought_from=2025-01-01`))).toEqual([dear.title]);
    expect(await titles(query(`${base}&sort=price&dir=asc`))).toEqual([
      cheap.title,
      dear.title,
      unknown.title,
    ]);
    expect(await titles(query(`${base}&sort=price`))).toEqual([
      dear.title,
      cheap.title,
      unknown.title,
    ]);

    await trashItem(env.DB, cheap.id, ACTOR);
    expect(await titles(query(base))).not.toContain(cheap.title);
    expect(await titles(query(`${base}&view=trash`))).toEqual([cheap.title]);
    const wish = await createItem(env.DB, { title: uniq('Wanted '), kind: 'wishlist' }, ACTOR);
    await setItemTags(env.DB, wish.id, [tag], ACTOR);
    expect(await titles(query(`${base}&view=wishlist`))).toEqual([wish.title]);
    expect(await titles(query(`${base}&view=draft`))).not.toContain(wish.title);
  });

  it('posted-date range by month includes the whole last month', async () => {
    const tag = uniq('Zqposted');
    const it = await createItem(
      env.DB,
      { title: uniq('Posted '), postedAt: '2024-02-29T12:00:00.000Z' },
      ACTOR,
    );
    await setItemTags(env.DB, it.id, [tag], ACTOR);
    const tagId = (await listTags(env.DB)).find((t) => t.name === tag)?.id ?? '';
    expect(await titles(query(`tag=${tagId}&posted_from=2024-02&posted_to=2024-02`))).toEqual([
      it.title,
    ]);
    expect(await titles(query(`tag=${tagId}&posted_to=2024-01`))).toEqual([]);
    expect(await titles(query(`tag=${tagId}&posted_from=2024&posted_to=2024`))).toEqual([it.title]);
  });

  it('pages and counts', async () => {
    const tag = uniq('Zqpage');
    for (let i = 0; i < 5; i++) {
      const it = await createItem(env.DB, { title: `Paged ${i}` }, ACTOR);
      await setItemTags(env.DB, it.id, [tag], ACTOR);
    }
    const tagId = (await listTags(env.DB)).find((t) => t.name === tag)?.id ?? '';
    const page2 = await searchAdminItems(
      env.DB,
      query(`tag=${tagId}&sort=title&dir=asc&page=2`),
      2,
    );
    expect(page2.total).toBe(5);
    expect(page2.rows.map((r) => r.title)).toEqual(['Paged 2', 'Paged 3']);
  });
});

describe('"I got it" (D-80)', () => {
  it('makes a draft with text, categories, tags and fields but no photos; trashes the wish', async () => {
    const cat = await createCategory(env.DB, { name: uniq('Wish cat ') }, ACTOR);
    const field = await createField(env.DB, { label: uniq('Edition '), type: 'text' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [field.id], ACTOR);
    const wish = await createItem(
      env.DB,
      { title: 'First edition', description: 'Wanted', notes: 'max 300', kind: 'wishlist' },
      ACTOR,
    );
    await setItemCategories(env.DB, wish.id, [cat.id], ACTOR);
    await setItemTags(env.DB, wish.id, [uniq('Zqwish')], ACTOR);
    await setItemFieldValues(env.DB, wish.id, { [field.id]: '1st' }, ACTOR);
    await insertMedia(wish.id); // a dealer's photo

    const newId = await acquireWishlistItem(env.DB, wish.id, ACTOR);
    const owned = await getItem(env.DB, newId);
    expect(owned).toMatchObject({
      kind: 'owned',
      status: 'draft',
      title: 'First edition',
      description: 'Wanted',
      notes: 'max 300',
      categoryIds: [cat.id],
      mediaCount: 0,
    });
    expect(owned.tagNames).toHaveLength(1);
    expect((await itemFieldsView(env.DB, newId)).fields[0]?.values).toEqual(['1st']);
    expect((await getItem(env.DB, wish.id)).deletedAt).not.toBeNull();

    // Only a wishlist entry, and not twice.
    await expect(acquireWishlistItem(env.DB, newId, ACTOR)).rejects.toBeInstanceOf(DomainError);
    await expect(acquireWishlistItem(env.DB, wish.id, ACTOR)).rejects.toBeInstanceOf(DomainError);
    // A draft made this way can be published once it has a photo of its own.
    await insertMedia(newId);
    await setItemStatus(env.DB, newId, 'public', ACTOR);
  });
});
