/**
 * Suggest tags (Train 1 lane E; D-160): the model's answer is untrusted.
 * Tags are checked like typed ones (new names allowed, marked; existing and
 * guide spellings reused; trashed ones offered as a restore); only existing
 * categories survive; nothing is created; the item's Notes are never sent;
 * the photo comes from R2, never from the request; the caps hold; any failure
 * is just "unavailable". The AI is a fake.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import { createItem, setItemCategories, setItemTags } from '../src/admin/items.ts';
import {
  SUGGEST_DAILY_CAP,
  SUGGEST_MAX_TAGS,
  SUGGEST_MODEL,
  SuggestRequest,
  buildInputs,
  checkAnswer,
  parseAnswer,
  suggestForItem,
  suggestionsToday,
  type SuggestDeps,
} from '../src/admin/suggest.ts';
import { setTagGuideEntry } from '../src/admin/tag-guide.ts';
import { listTags, restoreTag, trashTag } from '../src/admin/tags.ts';
import { TAG_NAME_MAX } from '../src/admin/validation.ts';
import { randomKey } from '../src/ids.ts';
import { ACTOR, count, insertMedia } from './db-helpers.ts';
import { answer, fakeAi, fakeLimiter, type FakeAi } from './fake-ai.ts';

let n = 0;
const uniq = (s: string) => `${s}${++n}`;
/** A different day per test, so the daily counter starts at 0. */
let day = 0;
const freshDay = () => new Date(Date.UTC(2031, 0, 1 + 3 * ++day, 12));

const TEXT = { title: 'A thing', description: 'Some words.', includePhoto: false };
const NO_TAGS = { guide: [], live: [], trashed: [] };

function deps(ai: FakeAi | undefined, extra: Partial<SuggestDeps> = {}): SuggestDeps {
  return { db: env.DB, ai, limiter: fakeLimiter(), media: env.MEDIA_PUBLIC, ...extra };
}

/** The text the model was given (all messages). */
const sent = (ai: FakeAi) => JSON.stringify(ai.calls.map((c) => c.inputs));

async function guide(name: string, group: 'kind' | 'flavour' | 'theme' | 'class' = 'kind') {
  await setTagGuideEntry(env.DB, { name, group, meaning: `means ${name}` }, ACTOR);
  return name;
}

/** Parent › child › grandchild categories and an item. */
async function setup() {
  const top = await createCategory(env.DB, { name: uniq('Sg Rocks ') }, ACTOR);
  const mid = await createCategory(
    env.DB,
    { name: uniq('Sg Meteorites '), parentId: top.id },
    ACTOR,
  );
  const leaf = await createCategory(
    env.DB,
    { name: uniq('Sg Chondrites '), parentId: mid.id },
    ACTOR,
  );
  const item = await createItem(env.DB, { title: uniq('Sg item ') }, ACTOR);
  return { top, mid, leaf, item };
}

/** A live tag named `name` (on a holder item, so it exists). */
async function liveTag(name: string) {
  const holder = await createItem(env.DB, { title: uniq('Sg holder ') }, ACTOR);
  await setItemTags(env.DB, holder.id, [name], ACTOR);
  const tag = (await listTags(env.DB)).find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (!tag) throw new Error(`no tag ${name}`);
  return tag;
}

describe('Suggest tags: the answer is checked, never trusted', () => {
  it('reuses guide and existing spellings by address, and creates nothing', async () => {
    const { item } = await setup();
    const g1 = await guide(uniq('Sg Fluorescent '));
    const g2 = await guide(uniq('Sg Cold War '), 'theme');
    const live = (await liveTag(uniq('Sg Widmanstätten '))).name;
    const tagsBefore = await count('tags');
    // Other capitals, no accent, a hyphen for a space: the same tag addresses.
    const ai = fakeAi(
      answer([g1.toUpperCase(), g2.replace(' ', '-'), live.replace('ä', 'a').toLowerCase(), g2]),
    );
    const out = await suggestForItem(deps(ai), item.id, TEXT, freshDay());
    expect(out).toEqual({
      available: true,
      tags: [
        { name: g1, state: 'new' }, // a guide entry with no tag yet: saving makes it
        { name: g2, state: 'new' },
        { name: live, state: 'existing' },
      ],
      categories: [],
      photo: false,
    });
    expect(await count('tags')).toBe(tagsBefore);
    expect(await count('item_tags', 'item_id = ?', item.id)).toBe(0);
    expect(ai.calls[0]?.model).toBe(SUGGEST_MODEL);
    // The guide went to the model with its meanings, and the live tags by name.
    expect(sent(ai)).toContain(`${g1}: means ${g1}`);
    expect(sent(ai)).toContain(live);
  });

  it('offers new names, checked like typed tags and capitalized', async () => {
    const { item } = await setup();
    const tagsBefore = await count('tags');
    const ai = fakeAi(
      answer([
        '  seymchan  ',
        'iron   meteorite of the north',
        'NASA',
        'IIIAB',
        'Pallasite',
        'x'.repeat(TAG_NAME_MAX + 1), // too long
        '<b>x</b>', // characters a tag can't have
        'Olivine 🌟', // emoji
        'Взрыв', // another script
        '   ', // empty
        '---', // no letter or digit
        'Line\u2028break', // a line separator squeezes to a space
      ]),
    );
    const out = await suggestForItem(deps(ai), item.id, TEXT, freshDay());
    expect(out.available && out.tags).toEqual([
      { name: 'Seymchan', state: 'new' },
      { name: 'Iron Meteorite of the North', state: 'new' },
      { name: 'NASA', state: 'new' },
      { name: 'IIIAB', state: 'new' },
      { name: 'Pallasite', state: 'new' },
      { name: 'Line Break', state: 'new' },
    ]);
    expect(await count('tags')).toBe(tagsBefore);
  });

  it('one odd name doesn’t spoil the rest of the answer', async () => {
    const { item } = await setup();
    const ai = fakeAi(answer(['y'.repeat(300), 'Peridot']));
    const out = await suggestForItem(deps(ai), item.id, TEXT, freshDay());
    expect(out.available && out.tags).toEqual([{ name: 'Peridot', state: 'new' }]);
  });

  it('drops a tag that only repeats a category, unless the guide lists it', async () => {
    const { mid, item } = await setup();
    const listed = await createCategory(env.DB, { name: uniq('Sg Books ') }, ACTOR);
    await guide(listed.name);
    const ai = fakeAi(answer([mid.name, mid.name.toLowerCase(), listed.name, 'Olivine']));
    const out = await suggestForItem(deps(ai), item.id, TEXT, freshDay());
    expect(out.available && out.tags.map((t) => t.name)).toEqual([listed.name, 'Olivine']);
  });

  it('allows class names with no mention in the text', async () => {
    const { item } = await setup();
    const cls = await guide(uniq('Sg Pallasite '), 'class');
    const ai = fakeAi(answer([cls]));
    const out = await suggestForItem(
      deps(ai),
      item.id,
      { title: 'A slice', description: 'Green crystals in metal.', includePhoto: false },
      freshDay(),
    );
    expect(out.available && out.tags).toEqual([{ name: cls, state: 'new' }]);
    expect(sent(ai)).not.toMatch(/only when the (title|text)/i);
  });

  it('caps the tags at eight', async () => {
    const { item } = await setup();
    expect(SUGGEST_MAX_TAGS).toBe(8);
    const names = Array.from({ length: 12 }, () => uniq('Sg Many '));
    const out = await suggestForItem(deps(fakeAi(answer(names))), item.id, TEXT, freshDay());
    expect(out.available && out.tags.map((t) => t.name)).toEqual(names.slice(0, 8));
  });

  it('maps categories to existing paths, the most specific only', async () => {
    const { top, mid, leaf, item } = await setup();
    const path = `${top.name} › ${mid.name} › ${leaf.name}`;
    const ai = fakeAi(
      answer([], [`${top.name} > ${mid.name}`, path.toLowerCase(), 'Made Up › Category']),
    );
    const out = await suggestForItem(deps(ai), item.id, TEXT, freshDay());
    expect(out).toMatchObject({ available: true, categories: [{ id: leaf.id, path }] });
    // The tree went to the model as paths.
    expect(sent(ai)).toContain(path);
  });

  it('accepts a category named alone when only one has that name', async () => {
    const { mid, item } = await setup();
    const out = await suggestForItem(
      deps(fakeAi(answer([], [mid.name]))),
      item.id,
      TEXT,
      freshDay(),
    );
    expect(out).toMatchObject({ categories: [{ id: mid.id }] });
  });

  it('leaves out chips the item already has, and parents of its categories', async () => {
    const { top, mid, leaf, item } = await setup();
    const g = await guide(uniq('Sg Have '));
    const other = await guide(uniq('Sg New '));
    await setItemTags(env.DB, item.id, [g], ACTOR);
    await setItemCategories(env.DB, item.id, [mid.id], ACTOR);
    const ai = fakeAi(answer([g, other], [top.name, mid.name, leaf.name]));
    const out = await suggestForItem(deps(ai), item.id, TEXT, freshDay());
    expect(out).toMatchObject({
      tags: [{ name: other, state: 'new' }],
      categories: [{ id: leaf.id }],
    });
  });

  it('a tag in the trash isn’t sent, but if proposed it’s offered marked as a restore', async () => {
    const { item } = await setup();
    const { id, name: g } = await liveTag(await guide(uniq('Sg Trashy ')));
    await trashTag(env.DB, id, ACTOR);
    // In other capitals: the trashed tag's own spelling is offered (D-146 restores it).
    const ai = fakeAi(answer([g.toUpperCase()]));
    const out = await suggestForItem(deps(ai), item.id, TEXT, freshDay());
    expect(out).toMatchObject({ available: true, tags: [{ name: g, state: 'restore' }] });
    expect(sent(ai)).not.toContain(g);
    await restoreTag(env.DB, id, ACTOR);
    const ai2 = fakeAi(answer([g]));
    const again = await suggestForItem(deps(ai2), item.id, TEXT, freshDay());
    expect(again).toMatchObject({ tags: [{ name: g, state: 'existing' }] });
    expect(sent(ai2)).toContain(g);
  });

  it('a malformed, oversized, throwing or slow answer is just "unavailable"', async () => {
    const { item } = await setup();
    await guide(uniq('Sg Any '));
    const replies: unknown[] = [
      { response: 'not json at all' },
      { response: '{"tags": "a string"}' },
      { response: JSON.stringify({ tags: ['x'.repeat(9000)] }) },
      { nothing: true },
      null,
    ];
    for (const reply of replies) {
      const out = await suggestForItem(deps(fakeAi(reply)), item.id, TEXT, freshDay());
      expect(out, JSON.stringify(reply)).toEqual({ available: false });
    }
    const throws = fakeAi(() => {
      throw new Error('3040: capacity');
    });
    expect(await suggestForItem(deps(throws), item.id, TEXT, freshDay())).toEqual({
      available: false,
    });
    const slow = fakeAi(() => new Promise((r) => setTimeout(() => r(answer([])), 500)));
    expect(await suggestForItem(deps(slow, { timeoutMs: 20 }), item.id, TEXT, freshDay())).toEqual({
      available: false,
    });
  });

  it('long runs of spaces take linear time (CodeQL js/polynomial-redos)', () => {
    const tree = [
      { id: 'T', parentId: null, name: 'Top' },
      { id: 'M', parentId: 'T', name: 'Mid' },
    ];
    const spaces = ' '.repeat(200_000);
    const started = Date.now();
    // No separator at all: the slow case for the old pattern.
    const none = checkAnswer({ tags: [], categories: [`x${spaces}y`] }, NO_TAGS, tree, {
      tags: [],
      categoryIds: [],
    });
    // Spaces around the separators still match.
    const found = checkAnswer(
      {
        tags: [`${spaces}a${spaces}b${spaces}`],
        categories: [`${spaces}Top${spaces}›${spaces}Mid${spaces}`],
      },
      NO_TAGS,
      tree,
      { tags: [], categoryIds: [] },
    );
    const fenced = parseAnswer({
      response: `\`\`\`json${' '.repeat(7000)}{"tags":["A"]}${' '.repeat(500)}\`\`\``,
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(none.categories).toEqual([]);
    expect(found.categories).toEqual([{ id: 'M', path: 'Top › Mid' }]);
    // A tag's runs of spaces are squeezed, as in a typed tag.
    expect(found.tags).toEqual([{ name: 'A B', state: 'new' }]);
    expect(fenced).toEqual({ tags: ['A'], categories: [] });
  });

  it('reads a fenced JSON answer, or a JSON object', () => {
    expect(parseAnswer({ response: '```json\n{"tags":["A"],"categories":[]}\n```' })).toEqual({
      tags: ['A'],
      categories: [],
    });
    expect(parseAnswer({ response: { tags: ['B'] } })).toEqual({ tags: ['B'], categories: [] });
  });

  it('without an AI binding (every local config) the answer is "unavailable"', async () => {
    const { item } = await setup();
    expect(await suggestForItem(deps(undefined), item.id, TEXT, freshDay())).toEqual({
      available: false,
    });
  });

  it('an unknown item is not found', async () => {
    await expect(suggestForItem(deps(fakeAi(answer([]))), 'nope', TEXT)).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('Suggest tags: tags the owner adds only by hand', () => {
  it('never sends or offers "Weird", in any spelling, even from the guide', () => {
    const vocab = {
      guide: [
        { name: 'Weird', group: 'flavour' as const, meaning: 'Bizarre in itself.' },
        { name: 'Antique', group: 'flavour' as const, meaning: 'Old.' },
      ],
      live: ['Weird', 'Olivine'],
      trashed: [],
    };
    const inputs = JSON.stringify(buildInputs(vocab, [], { title: 't', description: 'd' }, null));
    expect(inputs).toContain('Antique');
    expect(inputs).toContain('Olivine');
    expect(inputs).not.toMatch(/weird/i);
    const out = checkAnswer({ tags: ['WEIRD', 'weird', 'Olivine'], categories: [] }, vocab, [], {
      tags: [],
      categoryIds: [],
    });
    expect(out.tags).toEqual([{ name: 'Olivine', state: 'existing' }]);
  });
});

describe('Suggest tags: what is sent', () => {
  it('never sends the Notes or any other private field', async () => {
    const item = await createItem(
      env.DB,
      {
        title: uniq('Sg private '),
        notes: 'SECRET-NOTE-sentinel',
        purchasePriceCents: 987654,
        sourceCaption: 'SECRET-CAPTION-sentinel',
      },
      ACTOR,
    );
    await guide(uniq('Sg Notes '));
    const ai = fakeAi(answer([]));
    await suggestForItem(
      deps(ai),
      item.id,
      { title: 'Form title', description: 'Form words', includePhoto: false },
      freshDay(),
    );
    const text = sent(ai);
    expect(text).toContain('Form title');
    expect(text).toContain('Form words');
    expect(text).not.toContain('SECRET-');
    expect(text).not.toContain('987654');
  });

  it('accepts only title, description and the photo choice: no notes, no image', () => {
    for (const extra of [{ notes: 'x' }, { image: 'data:image/png;base64,AAAA' }, { photo: 'x' }]) {
      expect(SuggestRequest.safeParse({ ...TEXT, ...extra }).success, Object.keys(extra)[0]).toBe(
        false,
      );
    }
    expect(SuggestRequest.safeParse({ ...TEXT, description: 'x'.repeat(5001) }).success).toBe(
      false,
    );
  });

  it('reads the cover photo’s smallest copy from R2 when asked, and only then', async () => {
    const item = await createItem(env.DB, { title: uniq('Sg photo ') }, ACTOR);
    await guide(uniq('Sg Photo '));
    const mediaId = await insertMedia(item.id, 0);
    const small = randomKey();
    const large = randomKey();
    const bytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    await env.DB.batch(
      [
        [small, 400, bytes.byteLength],
        [large, 1600, 99],
      ].map(([key, w, size]) =>
        env.DB.prepare(
          `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
           VALUES (?, ?, 'image', ?, ?, 'image/webp', ?)`,
        ).bind(key, mediaId, w, w, size),
      ),
    );
    await env.MEDIA_PUBLIC.put(small, bytes);
    await env.MEDIA_PUBLIC.put(large, new Uint8Array([9, 9, 9]));

    const withPhoto = fakeAi(answer([]));
    const out = await suggestForItem(
      deps(withPhoto),
      item.id,
      { ...TEXT, includePhoto: true },
      freshDay(),
    );
    expect(out).toMatchObject({ available: true, photo: true });
    expect(sent(withPhoto)).toContain(
      `data:image/webp;base64,${btoa(String.fromCharCode(...bytes))}`,
    );

    const without = fakeAi(answer([]));
    const out2 = await suggestForItem(deps(without), item.id, TEXT, freshDay());
    expect(out2).toMatchObject({ photo: false });
    expect(sent(without)).not.toContain('data:image');
  });

  it('with no photo to send, still suggests from the text', async () => {
    const { item } = await setup();
    const g = await guide(uniq('Sg Textonly '));
    const out = await suggestForItem(
      deps(fakeAi(answer([g]))),
      item.id,
      { ...TEXT, includePhoto: true },
      freshDay(),
    );
    expect(out).toEqual({
      available: true,
      tags: [{ name: g, state: 'new' }],
      categories: [],
      photo: false,
    });
  });
});

describe('Suggest tags: caps (INV-6)', () => {
  it('past the minute cap, the model is not called', async () => {
    const { item } = await setup();
    await guide(uniq('Sg Minute '));
    const ai = fakeAi(answer([]));
    const limiter = fakeLimiter(1);
    const now = freshDay();
    expect(await suggestForItem(deps(ai, { limiter }), item.id, TEXT, now)).toMatchObject({
      available: true,
    });
    expect(await suggestForItem(deps(ai, { limiter }), item.id, TEXT, now)).toEqual({
      available: false,
    });
    expect(ai.calls).toHaveLength(1);
    // A refused call isn't counted against the day.
    expect(await suggestionsToday(env.DB, now)).toBe(1);
  });

  it('300 a day, counted per UTC day, before the call', async () => {
    const { item } = await setup();
    await guide(uniq('Sg Daily '));
    const now = freshDay();
    const today = now.toISOString().slice(0, 10);
    await env.DB.prepare('INSERT INTO ai_usage (day, count) VALUES (?, ?)')
      .bind(today, SUGGEST_DAILY_CAP - 1)
      .run();
    const failing = fakeAi(() => {
      throw new Error('down');
    });
    // The last one of the day is used even though the call fails.
    expect(await suggestForItem(deps(failing), item.id, TEXT, now)).toEqual({ available: false });
    expect(await suggestionsToday(env.DB, now)).toBe(SUGGEST_DAILY_CAP);
    const ai = fakeAi(answer([]));
    expect(await suggestForItem(deps(ai), item.id, TEXT, now)).toEqual({ available: false });
    expect(ai.calls).toHaveLength(0);
    expect(await suggestionsToday(env.DB, now)).toBe(SUGGEST_DAILY_CAP);
    // The next day starts again.
    const tomorrow = new Date(now.getTime() + 24 * 3600 * 1000);
    expect(await suggestForItem(deps(ai), item.id, TEXT, tomorrow)).toMatchObject({
      available: true,
    });
  });
});
