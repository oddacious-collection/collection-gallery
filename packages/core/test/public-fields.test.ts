/**
 * Public custom fields, M3 step 4 (PUB-04, PUB-08, D-78, D-79, INV-1).
 *
 * The item page and the public search show a field only when it is public,
 * live (not retired) and applies to the item; every change that can affect
 * that (visibility, retiring, a category's picks, the item's categories,
 * values) updates search in the same transaction.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import {
  createField,
  publicItemsWithField,
  setCategoryFields,
  setFieldRetired,
  setFieldVisibility,
  setItemFieldValues,
  updateField,
} from '../src/admin/fields.ts';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import { REBUILD_SEARCH_INDEX } from '../src/backup/restore.ts';
import { getPublicItemDetail, listContextCards } from '../src/public/catalog.ts';
import { ACTOR, insertMedia } from './db-helpers.ts';

let n = 0;
const uniq = (s: string) => `${s} ${++n}`;

async function publicItem(title: string, categoryIds: string[]) {
  const item = await createItem(env.DB, { title }, ACTOR);
  await setItemCategories(env.DB, item.id, categoryIds, ACTOR);
  await insertMedia(item.id);
  await setItemStatus(env.DB, item.id, 'public', ACTOR);
  return item;
}

async function makePublic(fieldId: string) {
  await setFieldVisibility(
    env.DB,
    fieldId,
    'public',
    await publicItemsWithField(env.DB, fieldId),
    ACTOR,
  );
}

const fieldsOn = async (slug: string) =>
  (await getPublicItemDetail(env.DB, slug))?.fields.map((f) => [f.label, f.values]) ?? null;
const found = async (q: string) =>
  (await listContextCards(env.DB, { kind: 'search', q }, 0, 50)).cards.map((c) => c.slug);

describe('public fields on the item page and in search', () => {
  it('only public, live, applicable fields, in the editor order', async () => {
    const books = await createCategory(env.DB, { name: uniq('Pub books') }, ACTOR);
    const other = await createCategory(env.DB, { name: uniq('Pub other') }, ACTOR);
    const authors = await createField(
      env.DB,
      { label: uniq('Authors'), type: 'text', multiple: true },
      ACTOR,
    );
    const year = await createField(env.DB, { label: uniq('Year'), type: 'date' }, ACTOR);
    const shelf = await createField(env.DB, { label: uniq('Shelf'), type: 'text' }, ACTOR);
    const signed = await createField(env.DB, { label: uniq('Signed'), type: 'bool' }, ACTOR);
    const elsewhere = await createField(env.DB, { label: uniq('Elsewhere'), type: 'text' }, ACTOR);
    await setCategoryFields(env.DB, books.id, [year.id, authors.id, shelf.id, signed.id], ACTOR);
    await setCategoryFields(env.DB, other.id, [elsewhere.id], ACTOR);
    const item = await publicItem('Pub novel', [books.id]);
    await setCategoryFields(env.DB, other.id, [elsewhere.id], ACTOR);
    await setItemFieldValues(
      env.DB,
      item.id,
      {
        [authors.id]: ['Zyxwauthor', 'Brontë'],
        [year.id]: '1847',
        [shelf.id]: 'Qwvshelfmark',
        [signed.id]: 'yes',
      },
      ACTOR,
    );
    // `elsewhere` holds a value but doesn't apply to this item (its category
    // isn't one of the item's): written directly, as an old value would be.
    await env.DB.prepare(
      'INSERT INTO item_field_values (item_id, field_id, position, value) VALUES (?, ?, 0, ?)',
    )
      .bind(item.id, elsewhere.id, 'Kjhgunpicked')
      .run();

    // Everything starts private.
    expect(await fieldsOn(item.slug)).toEqual([]);
    expect(await found('Zyxwauthor')).toEqual([]);

    for (const f of [authors, year, signed, elsewhere]) await makePublic(f.id);
    expect(await fieldsOn(item.slug)).toEqual([
      [year.label, ['1847']],
      [authors.label, ['Zyxwauthor', 'Brontë']],
      [signed.label, ['1']],
    ]);
    expect(await found('Zyxwauthor')).toEqual([item.slug]);
    // Private (shelf) and non-applying (elsewhere) values: not on the page, not found.
    expect(await found('Qwvshelfmark')).toEqual([]);
    expect(await found('Kjhgunpicked')).toEqual([]);
  });

  it('each change that hides a field also removes it from search at once', async () => {
    const cat = await createCategory(env.DB, { name: uniq('Pub coins') }, ACTOR);
    const away = await createCategory(env.DB, { name: uniq('Pub away') }, ACTOR);
    const mint = await createField(env.DB, { label: uniq('Mint'), type: 'text' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [mint.id], ACTOR);
    const item = await publicItem('Pub coin', [cat.id, away.id]);
    await setItemFieldValues(env.DB, item.id, { [mint.id]: 'Plokmint' }, ACTOR);
    await makePublic(mint.id);
    expect(await found('Plokmint')).toEqual([item.slug]);

    // Private again.
    await setFieldVisibility(env.DB, mint.id, 'admin', null, ACTOR);
    expect(await found('Plokmint')).toEqual([]);
    expect(await fieldsOn(item.slug)).toEqual([]);
    await makePublic(mint.id);
    expect(await found('Plokmint')).toEqual([item.slug]);

    // Retired.
    await setFieldRetired(env.DB, mint.id, true, ACTOR);
    expect(await found('Plokmint')).toEqual([]);
    expect(await fieldsOn(item.slug)).toEqual([]);
    await setFieldRetired(env.DB, mint.id, false, ACTOR);
    expect(await found('Plokmint')).toEqual([item.slug]);

    // The category stops picking it.
    await setCategoryFields(env.DB, cat.id, [], ACTOR);
    expect(await found('Plokmint')).toEqual([]);
    expect(await fieldsOn(item.slug)).toEqual([]);
    await setCategoryFields(env.DB, cat.id, [mint.id], ACTOR);
    expect(await found('Plokmint')).toEqual([item.slug]);

    // The item leaves the category.
    await setItemCategories(env.DB, item.id, [away.id], ACTOR);
    expect(await found('Plokmint')).toEqual([]);
    expect(await fieldsOn(item.slug)).toEqual([]);
    await setItemCategories(env.DB, item.id, [cat.id, away.id], ACTOR);

    // A value change, and the item going private.
    await setItemFieldValues(env.DB, item.id, { [mint.id]: 'Zaqmint' }, ACTOR);
    expect(await found('Plokmint')).toEqual([]);
    expect(await found('Zaqmint')).toEqual([item.slug]);
    await setItemStatus(env.DB, item.id, 'private', ACTOR);
    expect(await found('Zaqmint')).toEqual([]);
    expect(await getPublicItemDetail(env.DB, item.slug)).toBeNull();
  });

  it('a type change that rewrites values updates search', async () => {
    const cat = await createCategory(env.DB, { name: uniq('Pub weights') }, ACTOR);
    const weight = await createField(env.DB, { label: uniq('Weight'), type: 'text' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [weight.id], ACTOR);
    const item = await publicItem('Pub weight', [cat.id]);
    await setItemFieldValues(env.DB, item.id, { [weight.id]: '0071234' }, ACTOR);
    await makePublic(weight.id);
    expect(await found('0071234')).toEqual([item.slug]);
    await updateField(env.DB, weight.id, { type: 'number' }, ACTOR);
    expect(await fieldsOn(item.slug)).toEqual([[weight.label, ['71234']]]);
    expect(await found('71234')).toEqual([item.slug]);
    expect(await found('0071234')).toEqual([]);
  });
});

describe('the restore rebuilds search exactly as the live updates do', () => {
  it('same rows after REBUILD_SEARCH_INDEX (tags, categories, public fields)', async () => {
    const cat = await createCategory(env.DB, { name: uniq('Pub rebuild') }, ACTOR);
    const maker = await createField(env.DB, { label: uniq('Maker'), type: 'text' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [maker.id], ACTOR);
    const item = await publicItem('Rebuilt item', [cat.id]);
    await setItemFieldValues(env.DB, item.id, { [maker.id]: 'Vbnmaker' }, ACTOR);
    await makePublic(maker.id);

    const rows = async () =>
      (
        await env.DB.prepare(
          'SELECT item_id, title, body, tags, categories, fields FROM search_index ORDER BY item_id',
        ).all()
      ).results;
    const live = await rows();
    expect(JSON.stringify(live)).toContain('Vbnmaker');
    // D1's exec runs one statement per line: split the rebuild into its two.
    const [del, ...ins] = REBUILD_SEARCH_INDEX.split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    await env.DB.batch([env.DB.prepare(del ?? ''), env.DB.prepare(ins.join(';'))]);
    expect(await rows()).toEqual(live);
  });
});
