/**
 * Custom fields, M3 step 3 (ADM-08, CNT-04/05, D-78, D-79).
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import { DomainError } from '../src/admin/domain-error.ts';
import {
  applicableFields,
  createField,
  deleteField,
  getField,
  itemFieldsView,
  parseFieldValue,
  publicItemsWithField,
  setCategoryFields,
  setFieldRetired,
  setFieldVisibility,
  setItemFieldValues,
  updateField,
} from '../src/admin/fields.ts';
import {
  createItem,
  listRevisions,
  setItemCategories,
  setItemStatus,
  trashItem,
} from '../src/admin/items.ts';
import { exportSheet, processSheetRows, sheetFieldColumns } from '../src/admin/sheet.ts';
import { LIST_SEPARATOR, SHEET_COLUMNS, readSheetCsv, writeCsv } from '../src/import/index.ts';
import { ACTOR, count, insertMedia } from './db-helpers.ts';

let n = 0;
const uniq = (s: string) => `${s} ${++n}`;

async function rejectsWith(
  p: Promise<unknown>,
  code: string,
  reason?: string,
): Promise<DomainError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(DomainError);
    const e = err as DomainError;
    expect(e.code).toBe(code);
    if (reason) expect(JSON.stringify(e.details)).toContain(reason);
    return e;
  }
  throw new Error('expected a rejection');
}

describe('values in canonical form (D-79)', () => {
  const f = (type: string, options: string | null = null) =>
    ({ type, options }) as Parameters<typeof parseFieldValue>[0];
  const ok = (field: Parameters<typeof parseFieldValue>[0], raw: string) => {
    const p = parseFieldValue(field, raw);
    if (!p.ok) throw new Error(p.message);
    return p.value;
  };

  it('numbers: decimals, signs, thousands commas; no exponents', () => {
    expect(ok(f('number'), ' 1,234.50 ')).toBe('1234.5');
    expect(ok(f('number'), '007')).toBe('7');
    expect(ok(f('number'), '-0.0')).toBe('0');
    expect(ok(f('number'), '-3.25')).toBe('-3.25');
    expect(ok(f('number'), '5.0000000000')).toBe('5');
    expect(ok(f('number'), '0.1000000000')).toBe('0.1');
    expect(ok(f('number'), '10.05')).toBe('10.05');
    expect(parseFieldValue(f('number'), '1e5').ok).toBe(false);
    expect(parseFieldValue(f('number'), 'twelve').ok).toBe(false);
  });

  it('dates: a year, a year and month, or a full date', () => {
    expect(ok(f('date'), '1923')).toBe('1923');
    expect(ok(f('date'), '1923-05')).toBe('1923-05');
    expect(ok(f('date'), '2024-02-29')).toBe('2024-02-29');
    for (const bad of ['2023-02-29', '1923-13', 'c. 1850', '336 BC', '0000']) {
      expect(parseFieldValue(f('date'), bad).ok, bad).toBe(false);
    }
  });

  it('yes/no, choices, links and text', () => {
    expect(ok(f('bool'), 'Yes')).toBe('1');
    expect(ok(f('bool'), 'no')).toBe('0');
    expect(ok(f('select', '["Fall","Find"]'), 'Find')).toBe('Find');
    expect(parseFieldValue(f('select', '["Fall","Find"]'), 'find').ok).toBe(false);
    expect(ok(f('url'), 'https://example.org/a b')).toBe('https://example.org/a%20b');
    expect(parseFieldValue(f('url'), 'javascript:alert(1)').ok).toBe(false);
    expect(ok(f('text'), '  Jane   Austen ')).toBe('Jane Austen');
    expect(parseFieldValue(f('text'), 'two\nlines').ok).toBe(false);
    expect(parseFieldValue(f('text'), 'zero​width').ok).toBe(false);
  });
});

describe('field definitions (D-78, D-79)', () => {
  it('get a unique key from the name, and validate their shape', async () => {
    const a = await createField(env.DB, { label: 'Weight (g)', type: 'number' }, ACTOR);
    const b = await createField(env.DB, { label: 'Weight (g)', type: 'number' }, ACTOR);
    expect(a.key).toBe('weight-g');
    expect(b.key).toBe('weight-g-2');
    await expect(createField(env.DB, { label: 'Kind', type: 'select' }, ACTOR)).rejects.toThrow();
    await expect(
      createField(env.DB, { label: 'N', type: 'number', multiple: true }, ACTOR),
    ).rejects.toThrow();
  });

  it('a type change is refused unless every value converts, and converts them', async () => {
    const cat = await createCategory(env.DB, { name: uniq('Type change') }, ACTOR);
    const field = await createField(env.DB, { label: uniq('Year'), type: 'text' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [field.id], ACTOR);
    const good = await createItem(env.DB, { title: 'Good year' }, ACTOR);
    const bad = await createItem(env.DB, { title: 'Circa year' }, ACTOR);
    for (const it of [good, bad]) await setItemCategories(env.DB, it.id, [cat.id], ACTOR);
    await setItemFieldValues(env.DB, good.id, { [field.id]: '01923' }, ACTOR);
    await setItemFieldValues(env.DB, bad.id, { [field.id]: 'c. 1850' }, ACTOR);

    const e = await rejectsWith(
      updateField(env.DB, field.id, { type: 'number' }, ACTOR),
      'conflict',
      'values_dont_convert',
    );
    expect(e.details['examples']).toEqual(['c. 1850']);

    await setItemFieldValues(env.DB, bad.id, { [field.id]: '' }, ACTOR);
    await updateField(env.DB, field.id, { type: 'number' }, ACTOR);
    const view = await itemFieldsView(env.DB, good.id);
    expect(view.fields[0]?.values).toEqual(['1923']);
  });

  it('a choice in use cannot be removed; "several values" off needs single values', async () => {
    const cat = await createCategory(env.DB, { name: uniq('Choices') }, ACTOR);
    const kind = await createField(
      env.DB,
      { label: uniq('Find or fall'), type: 'select', options: ['Find', 'Fall'] },
      ACTOR,
    );
    const authors = await createField(
      env.DB,
      { label: uniq('Authors'), type: 'text', multiple: true },
      ACTOR,
    );
    await setCategoryFields(env.DB, cat.id, [kind.id, authors.id], ACTOR);
    const item = await createItem(env.DB, { title: 'Chosen' }, ACTOR);
    await setItemCategories(env.DB, item.id, [cat.id], ACTOR);
    await setItemFieldValues(
      env.DB,
      item.id,
      { [kind.id]: 'Fall', [authors.id]: ['A', 'B'] },
      ACTOR,
    );

    await rejectsWith(updateField(env.DB, kind.id, { options: ['Find'] }, ACTOR), 'conflict');
    await updateField(env.DB, kind.id, { options: ['Find', 'Fall', 'Unknown'] }, ACTOR);
    await rejectsWith(
      updateField(env.DB, authors.id, { multiple: false }, ACTOR),
      'conflict',
      'several_values_in_use',
    );
  });

  it('retired fields keep their values, hide from items, and come back intact', async () => {
    const cat = await createCategory(env.DB, { name: uniq('Retire') }, ACTOR);
    const field = await createField(env.DB, { label: uniq('Mint'), type: 'text' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [field.id], ACTOR);
    const item = await createItem(env.DB, { title: 'Coin' }, ACTOR);
    await setItemCategories(env.DB, item.id, [cat.id], ACTOR);
    await setItemFieldValues(env.DB, item.id, { [field.id]: 'Royal Mint' }, ACTOR);

    await rejectsWith(deleteField(env.DB, field.id, ACTOR), 'conflict', 'has_values');
    await setFieldRetired(env.DB, field.id, true, ACTOR);
    let view = await itemFieldsView(env.DB, item.id);
    expect(view.fields).toEqual([]);
    expect(view.hiddenValueCount).toBe(1);
    // A retired field can't be newly picked, and the existing pick stays.
    await rejectsWith(setCategoryFields(env.DB, cat.id, [field.id], ACTOR), 'invalid');
    await setCategoryFields(env.DB, cat.id, [], ACTOR);

    await setFieldRetired(env.DB, field.id, false, ACTOR);
    view = await itemFieldsView(env.DB, item.id);
    expect(view.fields.map((f) => f.values)).toEqual([['Royal Mint']]);

    const unused = await createField(env.DB, { label: uniq('Unused'), type: 'text' }, ACTOR);
    await deleteField(env.DB, unused.id, ACTOR);
    expect(await count('field_definitions', 'id = ?', unused.id)).toBe(0);
  });

  it('making a field public needs the count of public items that will show it', async () => {
    const cat = await createCategory(env.DB, { name: uniq('Visibility') }, ACTOR);
    const field = await createField(env.DB, { label: uniq('Grade'), type: 'text' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [field.id], ACTOR);
    const item = await createItem(env.DB, { title: 'Graded' }, ACTOR);
    await setItemCategories(env.DB, item.id, [cat.id], ACTOR);
    await insertMedia(item.id);
    await setItemFieldValues(env.DB, item.id, { [field.id]: 'MS-63' }, ACTOR);
    await setItemStatus(env.DB, item.id, 'public', ACTOR);
    const draft = await createItem(env.DB, { title: 'Draft graded' }, ACTOR);
    await setItemCategories(env.DB, draft.id, [cat.id], ACTOR);
    await setItemFieldValues(env.DB, draft.id, { [field.id]: 'VF-20' }, ACTOR);

    expect(await publicItemsWithField(env.DB, field.id)).toBe(1);
    const e = await rejectsWith(
      setFieldVisibility(env.DB, field.id, 'public', 0, ACTOR),
      'conflict',
      'confirm_count',
    );
    expect(e.details['count']).toBe(1);
    expect((await getField(env.DB, field.id)).visibility).toBe('admin');
    await setFieldVisibility(env.DB, field.id, 'public', 1, ACTOR);
    expect((await getField(env.DB, field.id)).visibility).toBe('public');
    // Back to admin-only needs no count.
    await setFieldVisibility(env.DB, field.id, 'admin', null, ACTOR);
    expect((await getField(env.DB, field.id)).visibility).toBe('admin');
  });
});

describe('which fields apply to an item (CNT-04, D-79)', () => {
  it('inherited from ancestors, each field once, in tree and pick order', async () => {
    const books = await createCategory(env.DB, { name: uniq('Books') }, ACTOR);
    const poetry = await createCategory(
      env.DB,
      { name: uniq('Poetry'), parentId: books.id },
      ACTOR,
    );
    const signed = await createCategory(env.DB, { name: uniq('Signed') }, ACTOR);
    const author = await createField(
      env.DB,
      { label: uniq('Author'), type: 'text', multiple: true },
      ACTOR,
    );
    const year = await createField(env.DB, { label: uniq('Year'), type: 'date' }, ACTOR);
    const metre = await createField(env.DB, { label: uniq('Metre'), type: 'text' }, ACTOR);
    await setCategoryFields(env.DB, books.id, [author.id, year.id], ACTOR);
    await setCategoryFields(env.DB, poetry.id, [metre.id, year.id], ACTOR);
    await setCategoryFields(env.DB, signed.id, [year.id], ACTOR);

    const item = await createItem(env.DB, { title: 'Poems' }, ACTOR);
    await setItemCategories(env.DB, item.id, [poetry.id, signed.id], ACTOR);
    expect((await applicableFields(env.DB, item.id)).map((f) => f.id)).toEqual([
      author.id,
      year.id,
      metre.id,
    ]);
  });

  it('values for fields that no longer apply are kept and hidden', async () => {
    const a = await createCategory(env.DB, { name: uniq('Cat A') }, ACTOR);
    const b = await createCategory(env.DB, { name: uniq('Cat B') }, ACTOR);
    const field = await createField(env.DB, { label: uniq('Only A'), type: 'text' }, ACTOR);
    await setCategoryFields(env.DB, a.id, [field.id], ACTOR);
    const item = await createItem(env.DB, { title: 'Mover' }, ACTOR);
    await setItemCategories(env.DB, item.id, [a.id], ACTOR);
    await setItemFieldValues(env.DB, item.id, { [field.id]: 'kept' }, ACTOR);

    await setItemCategories(env.DB, item.id, [b.id], ACTOR);
    const view = await itemFieldsView(env.DB, item.id);
    expect(view.fields).toEqual([]);
    expect(view.hiddenValueCount).toBe(1);
    await rejectsWith(setItemFieldValues(env.DB, item.id, { [field.id]: 'x' }, ACTOR), 'invalid');
    expect(await count('item_field_values', 'item_id = ? AND value = ?', item.id, 'kept')).toBe(1);
  });
});

describe('saving item values (D-78)', () => {
  it('several values in order, empty removes, each save is a revision', async () => {
    const cat = await createCategory(env.DB, { name: uniq('Library') }, ACTOR);
    const authors = await createField(
      env.DB,
      { label: uniq('Authors'), type: 'text', multiple: true },
      ACTOR,
    );
    const pages = await createField(env.DB, { label: uniq('Pages'), type: 'number' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [authors.id, pages.id], ACTOR);
    const item = await createItem(env.DB, { title: 'Anthology' }, ACTOR);
    await setItemCategories(env.DB, item.id, [cat.id], ACTOR);
    const before = (await listRevisions(env.DB, item.id)).length;

    await setItemFieldValues(
      env.DB,
      item.id,
      { [authors.id]: ['Austen', ' ', 'Brontë'], [pages.id]: '320' },
      ACTOR,
    );
    let view = await itemFieldsView(env.DB, item.id);
    expect(view.fields.map((f) => f.values)).toEqual([['Austen', 'Brontë'], ['320']]);
    const revs = await listRevisions(env.DB, item.id);
    expect(revs.length).toBe(before + 1);
    expect(revs[0]?.snapshot.fieldValues?.[authors.id]).toEqual(['Austen', 'Brontë']);

    // Saving the same values again writes nothing.
    await setItemFieldValues(env.DB, item.id, { [pages.id]: '320.0' }, ACTOR);
    expect((await listRevisions(env.DB, item.id)).length).toBe(before + 1);

    await setItemFieldValues(env.DB, item.id, { [pages.id]: '' }, ACTOR);
    view = await itemFieldsView(env.DB, item.id);
    expect(view.fields.map((f) => f.values)).toEqual([['Austen', 'Brontë'], []]);

    const e = await rejectsWith(
      setItemFieldValues(env.DB, item.id, { [pages.id]: ['1', '2'] }, ACTOR),
      'invalid',
    );
    expect(JSON.stringify(e.details)).toContain('takes one value');
    // The path is the field's id (its box's name in the item editor), so the
    // admin can show the issue under that box; the label names it (D-NEW-F-1).
    expect(e.details).toMatchObject({ issues: [{ path: pages.id, label: pages.label }] });
    await rejectsWith(
      setItemFieldValues(env.DB, item.id, { [pages.id]: 'many' }, ACTOR),
      'invalid',
    );
  });

  it('an item in the trash is not edited', async () => {
    const item = await createItem(env.DB, { title: 'Binned' }, ACTOR);
    await trashItem(env.DB, item.id, ACTOR);
    await rejectsWith(setItemFieldValues(env.DB, item.id, {}, ACTOR), 'conflict', 'in_trash');
  });
});

describe('custom fields in the spreadsheet (IMP-06, D-79)', () => {
  const csvRoundTrip = async () => {
    const [records, fieldCols] = await Promise.all([
      exportSheet(env.DB),
      sheetFieldColumns(env.DB),
    ]);
    const columns = [...SHEET_COLUMNS, ...fieldCols];
    const rows = [
      columns,
      ...records.map((r) =>
        columns.map((c) => {
          const v = r[c];
          return Array.isArray(v) ? v.join(LIST_SEPARATOR) : (v ?? '');
        }),
      ),
    ];
    return readSheetCsv(writeCsv(rows));
  };

  it('exports one column per live field, and a round trip changes nothing', async () => {
    const cat = await createCategory(env.DB, { name: uniq('Sheet books') }, ACTOR);
    const authors = await createField(
      env.DB,
      { label: uniq('Sheet authors'), type: 'text', multiple: true },
      ACTOR,
    );
    const signed = await createField(env.DB, { label: uniq('Signed'), type: 'bool' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [authors.id, signed.id], ACTOR);
    const item = await createItem(env.DB, { title: 'Sheet book' }, ACTOR);
    await setItemCategories(env.DB, item.id, [cat.id], ACTOR);
    await setItemFieldValues(
      env.DB,
      item.id,
      { [authors.id]: ['Austen', 'Brontë'], [signed.id]: 'yes' },
      ACTOR,
    );

    const record = (await exportSheet(env.DB)).find((r) => r.id === item.id);
    expect(record?.[`field:${authors.key}`]).toEqual(['Austen', 'Brontë']);
    expect(record?.[`field:${signed.key}`]).toBe('yes');

    const file = await csvRoundTrip();
    expect(file.errors).toEqual([]);
    expect(file.columns).toContain(`field:${authors.key}`);
    const row = file.rows.find((r) => r.cells.id === item.id);
    const [r] = await processSheetRows(
      env.DB,
      { mode: 'preview', columns: file.columns, rows: row ? [row] : [] },
      ACTOR,
    );
    expect(r?.errors).toEqual([]);
    expect(r?.action).toBe('unchanged');
  });

  it("applies field edits with history; checks types and the row's new categories", async () => {
    const cat = await createCategory(env.DB, { name: uniq('Sheet coins') }, ACTOR);
    const weight = await createField(env.DB, { label: uniq('Weight (g)'), type: 'number' }, ACTOR);
    await setCategoryFields(env.DB, cat.id, [weight.id], ACTOR);
    const item = await createItem(env.DB, { title: 'Sheet coin' }, ACTOR);
    const col = `field:${weight.key}` as const;
    const send = (mode: 'preview' | 'apply', cells: Record<string, string>) =>
      processSheetRows(
        env.DB,
        { mode, columns: Object.keys(cells), rows: [{ line: 2, cells }] },
        ACTOR,
      ).then(([res]) => res);

    // Not in the category yet: refused. With the category in the same row: fine.
    let res = await send('preview', { id: item.id, [col]: '17.5' });
    expect(res?.errors.join()).toContain("doesn't apply");
    res = await send('preview', { id: item.id, categories: cat.slug, [col]: 'heavy' });
    expect(res?.errors.join()).toContain('is not a number');
    res = await send('apply', { id: item.id, categories: cat.slug, [col]: '17.50' });
    expect(res?.errors).toEqual([]);
    expect(res?.changes.map((c) => c.field)).toEqual(['categories', col]);
    expect((await itemFieldsView(env.DB, item.id)).fields[0]?.values).toEqual(['17.5']);
    expect((await listRevisions(env.DB, item.id))[0]?.snapshot.fieldValues?.[weight.id]).toEqual([
      '17.5',
    ]);

    res = await send('preview', { id: item.id, 'field:no-such-field': 'x' });
    expect(res?.errors.join()).toContain('no field "no-such-field"');
  });

  it('a new row reusing a URL name another row gives up is not matched to that item', async () => {
    const a = await createItem(env.DB, { title: 'Renamed away', slug: 'sheet-renamed-x' }, ACTOR);
    const results = await processSheetRows(
      env.DB,
      {
        mode: 'preview',
        columns: ['id', 'slug', 'title'],
        rows: [
          { line: 2, cells: { id: a.id, slug: 'sheet-renamed-y', title: 'Renamed away' } },
          { line: 3, cells: { id: '', slug: 'sheet-renamed-x', title: 'Brand new' } },
        ],
      },
      ACTOR,
    );
    expect(results[0]?.action).toBe('update');
    expect(results[1]?.action).toBe('error');
    expect(results[1]?.itemId).toBeUndefined();
    expect(results[1]?.errors.join()).toContain('renamed in row 2');

    // Once renamed, the old name redirects, so a new item can't take it either.
    await processSheetRows(
      env.DB,
      {
        mode: 'apply',
        columns: ['id', 'slug'],
        rows: [{ line: 2, cells: { id: a.id, slug: 'sheet-renamed-y' } }],
      },
      ACTOR,
    );
    const [later] = await processSheetRows(
      env.DB,
      {
        mode: 'preview',
        columns: ['slug', 'title'],
        rows: [{ line: 2, cells: { slug: 'sheet-renamed-x', title: 'Brand new' } }],
      },
      ACTOR,
    );
    expect(later?.action).toBe('error');
    expect(later?.errors.join()).toContain('old URL name of another item');
  });
});
