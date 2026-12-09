/**
 * The tag guide (Suggest tags): saved by name, one entry per tag address,
 * an existing tag's spelling wins, a trashed tag is refused and hidden, and
 * meanings survive tag renames and combines; deleting a tag for good removes
 * its entry.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../src/admin/domain-error.ts';
import { createItem, setItemTags } from '../src/admin/items.ts';
import {
  listTagGuide,
  removeTagGuideEntry,
  setTagGuideEntry,
  type TagGuideEntry,
} from '../src/admin/tag-guide.ts';
import {
  listTags,
  purgeTagNow,
  renameOrCombineTag,
  restoreTag,
  trashTag,
} from '../src/admin/tags.ts';
import { ACTOR } from './db-helpers.ts';

let n = 0;
const uniq = (s: string) => `${s}${++n}`;

const entry = async (name: string): Promise<TagGuideEntry | undefined> =>
  (await listTagGuide(env.DB)).find((e) => e.name.toLowerCase() === name.toLowerCase());

const tagId = async (name: string) => {
  // Any case: a new tag gets the capitals rule (D-NEW-A-1).
  const t = (await listTags(env.DB)).find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!t) throw new Error(`no tag ${name}`);
  return t.id;
};

/** A tag on one item. */
async function tagged(name: string) {
  const item = await createItem(env.DB, { title: uniq('Tg item ') }, ACTOR);
  await setItemTags(env.DB, item.id, [name], ACTOR);
  return tagId(name);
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

describe('the tag guide', () => {
  it('saves an entry with no tag yet, and changes it in place', async () => {
    const name = uniq('Tg Bottles ');
    await setTagGuideEntry(env.DB, { name, group: 'kind', meaning: '  a   bottle ' }, ACTOR);
    expect(await entry(name)).toEqual({ name, group: 'kind', meaning: 'a bottle', hidden: false });
    // Same address, other spelling: one entry, updated.
    await setTagGuideEntry(
      env.DB,
      { name: name.toUpperCase(), group: 'flavour', meaning: 'changed' },
      ACTOR,
    );
    const all = (await listTagGuide(env.DB)).filter(
      (e) => e.name.toLowerCase() === name.toLowerCase(),
    );
    expect(all).toEqual([
      { name: name.toUpperCase(), group: 'flavour', meaning: 'changed', hidden: false },
    ]);
  });

  it('gives a name with no tag yet the capitals rule, the address unchanged', async () => {
    const n1 = ++n;
    const saved = await setTagGuideEntry(
      env.DB,
      { name: `tg rocks of the moon ${n1}`, group: 'theme', meaning: '' },
      ACTOR,
    );
    expect(saved.name).toBe(`Tg Rocks of the Moon ${n1}`);
    expect((await entry(`tg rocks of the moon ${n1}`))?.name).toBe(`Tg Rocks of the Moon ${n1}`);
    // Capitals are only added: a word typed with a capital stays as typed.
    const kept = await setTagGuideEntry(
      env.DB,
      { name: `NASA tg ${n1}`, group: 'theme', meaning: '' },
      ACTOR,
    );
    expect(kept.name).toBe(`NASA Tg ${n1}`);
  });

  it('uses an existing tag’s spelling', async () => {
    const name = uniq('Tg Cold War ');
    await tagged(name);
    const saved = await setTagGuideEntry(
      env.DB,
      { name: name.toLowerCase(), group: 'theme', meaning: '' },
      ACTOR,
    );
    expect(saved.name).toBe(name);
  });

  it('refuses bad input: a long meaning, an unknown group, a bad name', async () => {
    const name = uniq('Tg Bad ');
    await expect(
      setTagGuideEntry(env.DB, { name, group: 'kind', meaning: 'x'.repeat(201) }, ACTOR),
    ).rejects.toThrow();
    await expect(
      setTagGuideEntry(env.DB, { name, group: 'colour' as 'kind', meaning: '' }, ACTOR),
    ).rejects.toThrow();
    await expect(
      setTagGuideEntry(env.DB, { name: '<script>', group: 'kind', meaning: '' }, ACTOR),
    ).rejects.toThrow();
  });

  it('refuses a tag in the trash, and hides an entry while its tag is there', async () => {
    const name = uniq('Tg Macabre ');
    const id = await tagged(name);
    await setTagGuideEntry(env.DB, { name, group: 'flavour', meaning: 'death' }, ACTOR);
    await trashTag(env.DB, id, ACTOR);
    expect((await entry(name))?.hidden).toBe(true);
    const err = await rejects(
      setTagGuideEntry(env.DB, { name, group: 'flavour', meaning: '' }, ACTOR),
    );
    expect(err.details['reasons']).toEqual(['tag_in_trash']);
    await restoreTag(env.DB, id, ACTOR);
    expect(await entry(name)).toMatchObject({ meaning: 'death', hidden: false });
  });

  it('follows a rename, meaning kept', async () => {
    const from = uniq('tg atomic ');
    const to = uniq('Tg Atomic Age ');
    const id = await tagged(from);
    await setTagGuideEntry(env.DB, { name: from, group: 'theme', meaning: 'nuclear era' }, ACTOR);
    await renameOrCombineTag(env.DB, id, to, ACTOR);
    expect(await entry(from)).toBeUndefined();
    expect(await entry(to)).toMatchObject({ name: to, meaning: 'nuclear era' });
  });

  it('follows a capitals-only rename', async () => {
    // New tags already start with capitals (D-NEW-A-1), so add more of them.
    const from = uniq('Tg Weird ');
    const id = await tagged(from);
    await setTagGuideEntry(env.DB, { name: from, group: 'flavour', meaning: 'odd' }, ACTOR);
    const to = from.toUpperCase();
    await renameOrCombineTag(env.DB, id, to, ACTOR);
    expect(await entry(to)).toMatchObject({ name: to, meaning: 'odd' });
  });

  it('on a combine, the surviving tag keeps its own entry', async () => {
    const a = uniq('tg knapping ');
    const b = uniq('Tg Flintknapping ');
    const idA = await tagged(a);
    await tagged(b);
    await setTagGuideEntry(env.DB, { name: a, group: 'theme', meaning: 'old meaning' }, ACTOR);
    await setTagGuideEntry(env.DB, { name: b, group: 'theme', meaning: 'kept meaning' }, ACTOR);
    await renameOrCombineTag(env.DB, idA, b, ACTOR, { combine: true });
    expect(await entry(a)).toBeUndefined();
    expect(await entry(b)).toMatchObject({ name: b, meaning: 'kept meaning' });
  });

  it('on a combine into a tag with no entry, the entry moves to it', async () => {
    const a = uniq('tg vaseline ');
    const b = uniq('Tg Glowing ');
    const idA = await tagged(a);
    await tagged(b);
    await setTagGuideEntry(env.DB, { name: a, group: 'flavour', meaning: 'glows' }, ACTOR);
    await renameOrCombineTag(env.DB, idA, b, ACTOR, { combine: true });
    expect(await entry(b)).toMatchObject({ name: b, meaning: 'glows' });
  });

  it('deleting a tag for good removes its entry', async () => {
    const used = uniq('Tg Purged ');
    const id = await tagged(used);
    await setTagGuideEntry(env.DB, { name: used, group: 'kind', meaning: '' }, ACTOR);
    await trashTag(env.DB, id, ACTOR);
    await purgeTagNow(env.DB, id, ACTOR);
    expect(await entry(used)).toBeUndefined();

    // An unused tag is removed outright, with its entry.
    const item = await createItem(env.DB, { title: uniq('Tg tmp ') }, ACTOR);
    const unused = uniq('Tg Unused ');
    await setItemTags(env.DB, item.id, [unused], ACTOR);
    await setItemTags(env.DB, item.id, [], ACTOR);
    await setTagGuideEntry(env.DB, { name: unused, group: 'kind', meaning: '' }, ACTOR);
    await trashTag(env.DB, await tagId(unused), ACTOR);
    expect(await entry(unused)).toBeUndefined();
  });

  it('removes an entry by name, leaving the tag alone', async () => {
    const name = uniq('Tg Removed ');
    const id = await tagged(name);
    await setTagGuideEntry(env.DB, { name, group: 'kind', meaning: '' }, ACTOR);
    await removeTagGuideEntry(env.DB, name.toLowerCase(), ACTOR);
    expect(await entry(name)).toBeUndefined();
    expect((await listTags(env.DB)).some((t) => t.id === id)).toBe(true);
    expect((await rejects(removeTagGuideEntry(env.DB, name, ACTOR))).code).toBe('not_found');
  });
});
