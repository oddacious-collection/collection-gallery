/** The one tag order (D-92): A–Z ignoring capitals and accents, numbers as numbers. */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createItem, getItem, setItemTags } from '../src/admin/items.ts';
import { compareTagNames, sortTagNames } from '../src/tag-order.ts';
import { ACTOR } from './db-helpers.ts';

describe('tag order (D-92)', () => {
  it('ignores capitals and accents, and compares numbers as numbers', () => {
    expect(
      sortTagNames(['carbonaceous', 'CK', 'achondrite', 'Éucrite', 'C10', 'C2', 'iron', 'H']),
    ).toEqual(['achondrite', 'C2', 'C10', 'carbonaceous', 'CK', 'Éucrite', 'H', 'iron']);
  });

  it('is stable for names equal apart from capitals', () => {
    expect(compareTagNames('Iron', 'iron')).not.toBe(0);
    expect(sortTagNames(['iron', 'Iron'])).toEqual(sortTagNames(['Iron', 'iron']));
  });

  it("an item's tags come back A–Z, capitals or not", async () => {
    const item = await createItem(env.DB, { title: 'Order item' }, ACTOR);
    await setItemTags(
      env.DB,
      item.id,
      ['Zz order', 'carbonaceous order', 'CK order', 'aa order', 'cB order'],
      ACTOR,
    );
    // New tags get the capitals rule; a word typed with a capital stays as typed.
    expect((await getItem(env.DB, item.id)).tagNames).toEqual([
      'Aa Order',
      'Carbonaceous Order',
      'cB Order',
      'CK Order',
      'Zz Order',
    ]);
  });
});
