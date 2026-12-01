/**
 * M3 step 2: the custom-field data model (D-78, D-79) and private notes
 * (D-87). The field editor arrives in step 3, so field rows are written
 * directly here; the rules under test live in the database and in the
 * item/revision code.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  createItem,
  getItem,
  listRevisions,
  restoreRevision,
  updateItem,
} from '../src/admin/items.ts';
import { exportSheet, processSheetRows } from '../src/admin/sheet.ts';
import { ulid } from '../src/ids.ts';
import { ACTOR, count, insertCategory } from './db-helpers.ts';

const AT = '2026-12-01T00:00:00.000Z';

async function insertField(
  type: string,
  opts: { multiple?: boolean; visibility?: 'public' | 'admin' } = {},
): Promise<string> {
  const id = ulid();
  await env.DB.prepare(
    `INSERT INTO field_definitions (id, key, label, type, visibility, multiple, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      `f-${id.toLowerCase()}`,
      `Field ${id}`,
      type,
      opts.visibility ?? 'admin',
      opts.multiple ? 1 : 0,
      AT,
      AT,
    )
    .run();
  return id;
}

async function setValues(itemId: string, fieldId: string, values: string[]): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM item_field_values WHERE item_id = ? AND field_id = ?').bind(
      itemId,
      fieldId,
    ),
    ...values.map((v, i) =>
      env.DB.prepare(
        'INSERT INTO item_field_values (item_id, field_id, position, value) VALUES (?, ?, ?, ?)',
      ).bind(itemId, fieldId, i, v),
    ),
  ]);
}

describe('private notes (D-87)', () => {
  it('are saved, kept in revisions and restored with a revision', async () => {
    const item = await createItem(env.DB, { title: 'Noted', notes: 'first note' }, ACTOR);
    expect((await getItem(env.DB, item.id)).notes).toBe('first note');
    await updateItem(env.DB, item.id, { notes: 'second note' }, ACTOR);

    const revs = await listRevisions(env.DB, item.id);
    expect(revs[0]?.snapshot.item.notes).toBe('second note');
    const first = revs.at(-1);
    expect(first?.snapshot.item.notes).toBe('first note');

    await restoreRevision(env.DB, first?.id ?? '', ACTOR);
    expect((await getItem(env.DB, item.id)).notes).toBe('first note');
  });

  it('round-trip through the spreadsheet', async () => {
    const item = await createItem(env.DB, { title: 'Sheet notes', notes: 'in the sheet' }, ACTOR);
    const row = (await exportSheet(env.DB)).find((r) => r.id === item.id);
    expect(row?.notes).toBe('in the sheet');
    const [r] = await processSheetRows(
      env.DB,
      {
        mode: 'apply',
        columns: ['id', 'notes'],
        rows: [{ line: 2, cells: { id: item.id, notes: 'changed' } }],
      },
      ACTOR,
    );
    expect(r?.errors).toEqual([]);
    expect((await getItem(env.DB, item.id)).notes).toBe('changed');
  });
});

describe('custom field data (D-78, D-79)', () => {
  it('a field that holds values cannot be deleted, only retired', async () => {
    const item = await createItem(env.DB, { title: 'Has a value' }, ACTOR);
    const used = await insertField('text');
    const unused = await insertField('text');
    const cat = await insertCategory('Fields cat', 'fields-cat');
    await env.DB.batch([
      env.DB.prepare('INSERT INTO category_fields (category_id, field_id) VALUES (?, ?)').bind(
        cat,
        used,
      ),
      env.DB.prepare('INSERT INTO category_fields (category_id, field_id) VALUES (?, ?)').bind(
        cat,
        unused,
      ),
    ]);
    await setValues(item.id, used, ['kept']);

    await expect(
      env.DB.prepare('DELETE FROM field_definitions WHERE id = ?').bind(used).run(),
    ).rejects.toThrow(/FOREIGN KEY/i);
    expect(await count('item_field_values', 'field_id = ?', used)).toBe(1);

    // A field without values can go; its category picks go with it.
    await env.DB.prepare('DELETE FROM field_definitions WHERE id = ?').bind(unused).run();
    expect(await count('category_fields', 'field_id = ?', unused)).toBe(0);
  });

  it('only text fields can hold several values', async () => {
    await expect(insertField('number', { multiple: true })).rejects.toThrow(/CHECK/i);
    await expect(insertField('text', { multiple: true })).resolves.toMatch(/^[0-9A-Z]{26}$/);
  });

  it('field keys are unique across all categories', async () => {
    const id = await insertField('text');
    const [row] = (
      await env.DB.prepare('SELECT key FROM field_definitions WHERE id = ?')
        .bind(id)
        .all<{ key: string }>()
    ).results;
    await expect(
      env.DB.prepare(
        `INSERT INTO field_definitions (id, key, label, type, created_at, updated_at) VALUES (?, ?, 'x', 'text', ?, ?)`,
      )
        .bind(ulid(), row?.key, AT, AT)
        .run(),
    ).rejects.toThrow(/UNIQUE/i);
  });

  it('values are in revisions, in order, and a revision restores them', async () => {
    const item = await createItem(env.DB, { title: 'Authors' }, ACTOR);
    const authors = await insertField('text', { multiple: true });
    await setValues(item.id, authors, ['Austen', 'Brontë']);
    await updateItem(env.DB, item.id, { title: 'Authors v2' }, ACTOR);
    const withTwo = (await listRevisions(env.DB, item.id))[0];
    expect(withTwo?.snapshot.fieldValues).toEqual({ [authors]: ['Austen', 'Brontë'] });

    await setValues(item.id, authors, ['Eliot']);
    await updateItem(env.DB, item.id, { title: 'Authors v3' }, ACTOR);
    expect((await listRevisions(env.DB, item.id))[0]?.snapshot.fieldValues).toEqual({
      [authors]: ['Eliot'],
    });

    await restoreRevision(env.DB, withTwo?.id ?? '', ACTOR);
    const rows = (
      await env.DB.prepare(
        'SELECT value FROM item_field_values WHERE item_id = ? ORDER BY position',
      )
        .bind(item.id)
        .all<{ value: string }>()
    ).results.map((r) => r.value);
    expect(rows).toEqual(['Austen', 'Brontë']);
    // The restore itself is a new revision that includes the values.
    expect((await listRevisions(env.DB, item.id))[0]?.snapshot.fieldValues).toEqual({
      [authors]: ['Austen', 'Brontë'],
    });
  });

  it('restoring a revision from before M3 leaves notes and values as they are', async () => {
    const item = await createItem(env.DB, { title: 'Old revision', notes: 'today' }, ACTOR);
    const field = await insertField('text');
    await setValues(item.id, field, ['today value']);
    // A version-1 snapshot as written before M3: no notes, no fieldValues.
    const oldId = ulid();
    await env.DB.prepare(
      'INSERT INTO item_revisions (id, item_id, snapshot, created_at) VALUES (?, ?, ?, ?)',
    )
      .bind(
        oldId,
        item.id,
        JSON.stringify({
          v: 1,
          item: {
            slug: item.slug,
            kind: 'owned',
            status: 'draft',
            title: 'Old title',
            description: '',
            postedAt: null,
            licenseOverride: null,
            watermarkOverride: 'inherit',
            purchasePriceCents: null,
            purchaseCurrency: null,
            purchaseDate: null,
            openToParting: false,
            sourceCaption: null,
            suggestedTags: null,
            deletedAt: null,
          },
          categoryIds: [],
          tagIds: [],
          mediaIds: [],
        }),
        '2026-01-01T00:00:00.000Z',
      )
      .run();
    await restoreRevision(env.DB, oldId, ACTOR);
    const now = await getItem(env.DB, item.id);
    expect(now.title).toBe('Old title');
    expect(now.notes).toBe('today');
    expect(
      await count('item_field_values', 'item_id = ? AND value = ?', item.id, 'today value'),
    ).toBe(1);
  });
});
