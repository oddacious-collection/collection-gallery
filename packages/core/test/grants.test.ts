/**
 * The grants log (ADM-17, D-99, D-106; M6 step 7): a grant made from a
 * message keeps the requester's details and the exact photos, keeps the
 * message (from the clean-up and from deletion), can be withdrawn and
 * reinstated, searched, and still reads after its item and photos are gone.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../src/admin/domain-error.ts';
import {
  createGrant,
  getGrant,
  grantDraftFromMessage,
  listGrants,
  reinstateGrant,
  updateGrant,
  withdrawGrant,
} from '../src/admin/grants.ts';
import { createItem } from '../src/admin/items.ts';
import { deleteMessage, purgeOldMessages } from '../src/admin/messages.ts';
import { ulid } from '../src/ids.ts';
import { ACTOR, count, insertMedia } from './db-helpers.ts';

async function failure(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    if (err instanceof DomainError) return { code: err.code, ...err.details };
    if (err instanceof Error && err.name === 'ZodError') return 'invalid';
    throw err;
  }
  return 'no error';
}

async function itemWithPhotos(title: string, n: number) {
  const item = await createItem(env.DB, { title }, ACTOR);
  const photos: string[] = [];
  for (let i = 0; i < n; i++) photos.push(await insertMedia(item.id, i));
  return { item, photos };
}

async function message(itemId: string, mediaIds: string[], receivedAt: string) {
  const id = ulid();
  await env.DB.prepare(
    `INSERT INTO permission_requests (id, received_at, name, email, about, item_id, intended_use,
       where_used, credit_line, message) VALUES (?, ?, 'Pat Asker', 'Pat@Example.org', 'photo', ?,
       'A school talk', 'slides', 'Photo: Oddacious', 'May I use these?')`,
  )
    .bind(id, receivedAt, itemId)
    .run();
  for (const [i, m] of mediaIds.entries()) {
    await env.DB.prepare(
      'INSERT INTO permission_request_media (request_id, media_id, photo_no) VALUES (?, ?, ?)',
    )
      .bind(id, m, i + 2)
      .run();
  }
  return id;
}

describe('grants log (ADM-17)', () => {
  it('a grant made from a message keeps its details, photos and the message itself', async () => {
    const { item, photos } = await itemWithPhotos('Granted thing', 3);
    const msg = await message(item.id, [photos[1] ?? '', photos[2] ?? ''], '2020-01-01T00:00:00Z');
    const draft = await grantDraftFromMessage(env.DB, msg);
    expect(draft).toMatchObject({
      requesterName: 'Pat Asker',
      requesterEmail: 'Pat@Example.org',
      itemId: item.id,
      requestId: msg,
      intendedUse: 'A school talk',
      whereUsed: 'slides',
    });
    expect(draft.mediaIds).toEqual([photos[1], photos[2]]);
    const { alreadyGrantedId, ...input } = draft;
    expect(alreadyGrantedId).toBeNull();
    const grant = await createGrant(
      env.DB,
      { ...input, terms: 'Non-commercial, credit as given' },
      ACTOR,
    );
    expect(grant).toMatchObject({ requesterEmail: 'pat@example.org', itemTitle: 'Granted thing' });

    const view = await getGrant(env.DB, grant.id);
    expect(view.photos.map((p) => p.n)).toEqual([2, 3]);
    expect(view.messages.map((m) => m.id)).toEqual([msg]);

    // The message is now kept: not by the 180-day clean-up, not by hand.
    await purgeOldMessages(env.DB, new Date('2030-01-01T00:00:00Z'));
    expect(await count('permission_requests', 'id = ?', msg)).toBe(1);
    expect(await failure(deleteMessage(env.DB, msg, ACTOR))).toEqual({
      code: 'conflict',
      reasons: ['linked_to_grant'],
    });
    // One grant per message.
    expect(await failure(createGrant(env.DB, input, ACTOR))).toEqual({
      code: 'conflict',
      reasons: ['already_granted'],
    });
    expect(await count('audit_log', "target_id = ? AND action = 'grant.create'", grant.id)).toBe(1);
  });

  it('can be withdrawn with a date and a note, and reinstated; it is never deleted', async () => {
    const { item, photos } = await itemWithPhotos('Withdrawn thing', 1);
    const grant = await createGrant(
      env.DB,
      {
        requesterName: 'Sam',
        requesterEmail: 'sam@example.org',
        itemId: item.id,
        mediaIds: [photos[0] ?? ''],
        grantedOn: '2026-01-01',
      },
      ACTOR,
    );
    await withdrawGrant(
      env.DB,
      grant.id,
      { withdrawnOn: '2026-06-01', note: 'Used commercially' },
      ACTOR,
    );
    let view = await getGrant(env.DB, grant.id);
    expect(view).toMatchObject({ withdrawnOn: '2026-06-01', withdrawnNote: 'Used commercially' });
    // Contact details stay with a withdrawn grant (D-106).
    expect(view.requesterEmail).toBe('sam@example.org');
    await reinstateGrant(env.DB, grant.id, ACTOR);
    view = await getGrant(env.DB, grant.id);
    expect(view.withdrawnOn).toBeNull();
    expect(
      await count(
        'audit_log',
        "target_id = ? AND action IN ('grant.withdraw','grant.reinstate')",
        grant.id,
      ),
    ).toBe(2);
  });

  it('edits change only what is given; photos must be the item’s own', async () => {
    const { item, photos } = await itemWithPhotos('Edited grant', 2);
    const other = await itemWithPhotos('Someone else', 1);
    const grant = await createGrant(
      env.DB,
      {
        requesterName: 'Lee',
        requesterEmail: 'lee@example.org',
        itemId: item.id,
        mediaIds: [photos[0] ?? ''],
        grantedOn: '2026-02-01',
        creditLine: 'Photo: O',
      },
      ACTOR,
    );
    await updateGrant(
      env.DB,
      grant.id,
      { whereUsed: 'A blog', mediaIds: [photos[1] ?? ''] },
      ACTOR,
    );
    const view = await getGrant(env.DB, grant.id);
    expect(view).toMatchObject({ whereUsed: 'A blog', creditLine: 'Photo: O' });
    expect(view.photos.map((p) => p.n)).toEqual([2]);
    expect(
      await failure(updateGrant(env.DB, grant.id, { mediaIds: [other.photos[0] ?? ''] }, ACTOR)),
    ).toEqual({ code: 'invalid', reason: 'not_items_photo' });
    expect(
      await failure(
        createGrant(
          env.DB,
          {
            requesterName: 'X',
            requesterEmail: 'not an email',
            grantedOn: '2026-01-01',
          },
          ACTOR,
        ),
      ),
    ).toBe('invalid');
  });

  it('an edit keeps trashed photos, keeps photo numbers, and logs what it replaced', async () => {
    const { item, photos } = await itemWithPhotos('Kept record', 3);
    const grant = await createGrant(
      env.DB,
      {
        requesterName: 'Kim',
        requesterEmail: 'kim@example.org',
        itemId: item.id,
        mediaIds: [photos[0] ?? '', photos[1] ?? ''],
        grantedOn: '2026-03-01',
        terms: 'Credit me, no edits',
      },
      ACTOR,
    );
    // Photo 1 goes to the trash; photo 2 moves to the front.
    await env.DB.prepare('UPDATE media SET deleted_at = ? WHERE id = ?')
      .bind('2026-03-02T00:00:00.000Z', photos[0])
      .run();
    await env.DB.prepare('UPDATE media SET position = 0 WHERE id = ?').bind(photos[1]).run();
    // The edit form shows only live photos and sends them all back.
    await updateGrant(env.DB, grant.id, { terms: 'Credit me', mediaIds: [photos[1] ?? ''] }, ACTOR);
    const view = await getGrant(env.DB, grant.id);
    expect(view.photos.map((p) => [p.n, p.mediaId])).toEqual([
      [1, photos[0]],
      [2, photos[1]],
    ]);
    const log = await env.DB.prepare(
      "SELECT details FROM audit_log WHERE target_id = ? AND action = 'grant.update'",
    )
      .bind(grant.id)
      .first<{ details: string }>();
    expect(JSON.parse(log?.details ?? '{}')).toEqual({
      changed: { terms: { from: 'Credit me, no edits', to: 'Credit me' } },
    });
    // Saving with nothing changed writes nothing.
    await updateGrant(env.DB, grant.id, { terms: 'Credit me', mediaIds: [photos[1] ?? ''] }, ACTOR);
    expect(await count('audit_log', "target_id = ? AND action = 'grant.update'", grant.id)).toBe(1);
    // A withdrawal isn't overwritten by a second one.
    await withdrawGrant(env.DB, grant.id, { withdrawnOn: '2026-04-01', note: 'first' }, ACTOR);
    expect(
      await failure(
        withdrawGrant(env.DB, grant.id, { withdrawnOn: '2026-05-01', note: 'second' }, ACTOR),
      ),
    ).toEqual({ code: 'conflict', reasons: ['already_withdrawn'] });
  });

  it('is searchable and still reads after its item and photos are deleted for good', async () => {
    const tag = `zq${Math.random().toString(36).slice(2, 8)}`;
    const { item, photos } = await itemWithPhotos(`Gone ${tag}`, 2);
    const grant = await createGrant(
      env.DB,
      {
        requesterName: 'Kim',
        requesterEmail: 'kim@example.org',
        itemId: item.id,
        mediaIds: photos,
        grantedOn: '2026-03-01',
        intendedUse: `poster ${tag}`,
      },
      ACTOR,
    );
    expect((await listGrants(env.DB, { q: tag })).map((g) => g.id)).toEqual([grant.id]);
    expect((await listGrants(env.DB, { q: tag.toUpperCase() })).map((g) => g.id)).toEqual([
      grant.id,
    ]);
    expect((await listGrants(env.DB, { itemId: item.id })).map((g) => g.photoNos)).toEqual([
      [1, 2],
    ]);
    await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(item.id).run();
    const view = await getGrant(env.DB, grant.id);
    expect(view).toMatchObject({ itemId: null, itemTitle: `Gone ${tag}`, currentItemTitle: null });
    expect(view.photos.map((p) => [p.n, p.mediaId])).toEqual([
      [1, null],
      [2, null],
    ]);
  });
});
