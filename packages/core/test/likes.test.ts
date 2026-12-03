/**
 * Likes (ANL-03; M6 step 4): one per visitor per item per day, only hashes
 * kept, secrets and hashes gone after 48 hours and never exported, hidden
 * items answer like unliked public ones.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import { getSettings, updateSettings } from '../src/admin/settings.ts';
import { exportableTables } from '../src/backup/export.ts';
import { likeCount, likeItem, likedToday, purgeOldLikes } from '../src/public/likes.ts';
import { getPublicSettings } from '../src/public/index.ts';
import { ACTOR, count, insertCategory, insertMedia } from './db-helpers.ts';

const where = { country: 'NZ', region: 'Wellington' };
const DAY = 86_400_000;

async function item(title: string, publish: boolean) {
  const row = await createItem(env.DB, { title }, ACTOR);
  const cat = await insertCategory('Cat', `cat-${row.id.toLowerCase()}`);
  await setItemCategories(env.DB, row.id, [cat], ACTOR);
  await insertMedia(row.id);
  if (publish) await setItemStatus(env.DB, row.id, 'public', ACTOR);
  return row;
}

const likes = (itemId: string) =>
  env.DB.prepare(
    "SELECT coalesce(sum(count), 0) AS n FROM analytics_daily WHERE metric = 'like' AND item_id = ?",
  )
    .bind(itemId)
    .first<{ n: number }>()
    .then((r) => r?.n ?? 0);

describe('likes (ANL-03)', () => {
  it('one like per visitor per item per day; the next day counts again', async () => {
    const shown = await item('Likeable', true);
    const t0 = new Date('2032-03-01T10:00:00Z');
    expect(await likedToday(env.DB, shown.slug, '192.0.2.1', t0)).toBe(false);
    await likeItem(env.DB, shown.slug, '192.0.2.1', where, t0);
    await likeItem(env.DB, shown.slug, '192.0.2.1', where, new Date(t0.getTime() + 60_000));
    expect(await likes(shown.id)).toBe(1);
    expect(await likedToday(env.DB, shown.slug, '192.0.2.1', t0)).toBe(true);
    // Someone else.
    expect(await likedToday(env.DB, shown.slug, '192.0.2.2', t0)).toBe(false);
    await likeItem(env.DB, shown.slug, '192.0.2.2', where, t0);
    expect(await likes(shown.id)).toBe(2);
    // Tomorrow, a new day and a new secret.
    const t1 = new Date(t0.getTime() + DAY);
    expect(await likedToday(env.DB, shown.slug, '192.0.2.1', t1)).toBe(false);
    await likeItem(env.DB, shown.slug, '192.0.2.1', where, t1);
    expect(await likes(shown.id)).toBe(3);
    expect(await likeCount(env.DB, shown.slug)).toBe(3);
  });

  it('keeps only a hash: no address, nothing that names the visitor', async () => {
    const shown = await item('Hashed', true);
    await likeItem(env.DB, shown.slug, '203.0.113.77', where, new Date('2032-03-05T10:00:00Z'));
    const { results } = await env.DB.prepare('SELECT * FROM like_dedupe WHERE item_id = ?')
      .bind(shown.id)
      .all<{ hash: string }>();
    expect(results).toHaveLength(1);
    expect(results[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(results)).not.toContain('203.0.113.77');
  });

  it('hidden, unknown and malformed items count nothing and answer "not liked"', async () => {
    const hidden = await item('Secret like', false);
    const t = new Date('2032-03-07T10:00:00Z');
    for (const slug of [hidden.slug, 'no-such-thing', '../x', ''])
      await likeItem(env.DB, slug, '192.0.2.9', where, t);
    expect(await likes(hidden.id)).toBe(0);
    expect(await count('like_dedupe', 'item_id = ?', hidden.id)).toBe(0);
    expect(await likedToday(env.DB, hidden.slug, '192.0.2.9', t)).toBe(false);
    expect(await likeCount(env.DB, hidden.slug)).toBe(0);
  });

  it('destroys secrets and hashes after 48 hours, and never exports them', async () => {
    const shown = await item('Old like', true);
    const old = new Date('2032-04-01T10:00:00Z');
    await likeItem(env.DB, shown.slug, '192.0.2.20', where, old);
    expect(await count('like_secrets', "date = '2032-04-01'")).toBe(1);
    // Two days later the day's first like clears out the old ones by itself.
    await likeItem(env.DB, shown.slug, '192.0.2.20', where, new Date(old.getTime() + 2 * DAY));
    expect(await count('like_secrets', "date = '2032-04-01'")).toBe(0);
    expect(await count('like_dedupe', "date = '2032-04-01'")).toBe(0);
    // The count itself stays.
    expect(await likes(shown.id)).toBe(2);
    // The daily job does the same.
    await likeItem(env.DB, shown.slug, '192.0.2.21', where, new Date('2032-05-01T10:00:00Z'));
    expect(await purgeOldLikes(env.DB, new Date('2032-05-03T00:00:01Z'))).toBeGreaterThanOrEqual(2);
    const tables = await exportableTables(env.DB);
    expect(tables).not.toContain('like_dedupe');
    expect(tables).not.toContain('like_secrets');
  });

  it('like counts are admin-only until the owner turns on like_count_public', async () => {
    const defaults = { siteName: 'S', ownerName: 'O' };
    expect((await getSettings(env.DB, defaults)).likeCountPublic).toBe(false);
    expect((await getPublicSettings(env.DB)).like_count_public).toBeUndefined();
    await updateSettings(env.DB, { likeCountPublic: true }, ACTOR);
    expect((await getPublicSettings(env.DB)).like_count_public).toBe('1');
    await updateSettings(env.DB, { likeCountPublic: false }, ACTOR);
    expect((await getPublicSettings(env.DB)).like_count_public).toBe('0');
  });
});
