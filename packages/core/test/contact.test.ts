/**
 * The contact form (§5.7, CON-01–06, D-101, D-102): spam controls, content
 * safety, storage, the owner's notification, never mail to the visitor, the
 * 180-day deletion, and naming the exact photos a request is about.
 * Turnstile's network check is replaced by a stub.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import { deleteMessage, listMessages, purgeOldMessages } from '../src/admin/messages.ts';
import { liftLimit, limitedNow, purgeOldSecurityEvents } from '../src/admin/security.ts';
import { exportableTables } from '../src/backup/export.ts';
import {
  DAILY_NOTIFY,
  defang,
  formTimeOk,
  formTimeToken,
  handleContact,
  headerSafe,
  parsePhotoLink,
  recordBurst,
  verifyTurnstile,
  type ContactEnv,
  type Visitor,
} from '../src/public/contact.ts';
import { SECURITY_RETENTION_DAYS, visitorOf, waitAfter } from '../src/contact-backoff.ts';
import { randomKey } from '../src/ids.ts';
import { ACTOR, count, insertCategory, insertMedia } from './db-helpers.ts';

const SECRET = 'test-turnstile-secret';
/** A new visitor each time (D-103's back-off counts per visitor), unless a test reuses one. */
let visitors = 0;
function someone(ip?: string): Visitor {
  const k = ++visitors;
  const addr = ip ?? `10.${(k >> 16) & 255}.${(k >> 8) & 255}.${k & 255}`;
  return {
    ip: addr,
    visitor: visitorOf(addr),
    country: 'NZ',
    asn: 64500,
    asOrg: 'Example Net',
    userAgent: 'test',
    rayId: 'ray',
  };
}
const pass = async () => new Response(JSON.stringify({ success: true }));
const fail = async () => new Response(JSON.stringify({ success: false }));
/** A pass earned on gallery.example (for tests that give the site's hostname). */
const passHere = async () =>
  new Response(JSON.stringify({ success: true, hostname: 'gallery.example' }));

function fakeEnv() {
  const sent: Array<Record<string, unknown>> = [];
  const e: ContactEnv = {
    DB: env.DB,
    EMAIL: {
      send: async (m: unknown) => {
        sent.push(m as Record<string, unknown>);
        return {};
      },
    },
    TURNSTILE_SECRET: SECRET,
    CONTACT_TO: 'owner@example.org',
    CONTACT_FROM: 'oddacious@example.org',
  };
  return { e, sent };
}

/** A public item with `photos` photos, each with one public size. */
async function publicItemWithPhotos(title: string, photos: number) {
  const item = await createItem(env.DB, { title }, ACTOR);
  const cat = await insertCategory(`${title} cat`, `cat-${randomKey().slice(0, 10)}`);
  await setItemCategories(env.DB, item.id, [cat], ACTOR);
  const ids: string[] = [];
  for (let i = 0; i < photos; i++) {
    const id = await insertMedia(item.id, i);
    await env.DB.prepare(
      "INSERT INTO media_variants (key, media_id, role, width, height, format, bytes) VALUES (?, ?, 'image', 400, 300, 'image/webp', 10)",
    )
      .bind(randomKey(), id)
      .run();
    ids.push(id);
  }
  await setItemStatus(env.DB, item.id, 'public', ACTOR);
  return { ...item, mediaIds: ids };
}

const asked = async (requestEmail: string) =>
  (
    await env.DB.prepare(
      'SELECT r.about AS about, r.item_id AS itemId, r.intended_use AS use, m.media_id AS mediaId, m.photo_no AS n FROM permission_requests r LEFT JOIN permission_request_media m ON m.request_id = r.id WHERE r.email = ? ORDER BY m.photo_no',
    )
      .bind(requestEmail)
      .all<{
        about: string;
        itemId: string | null;
        use: string;
        mediaId: string | null;
        n: number | null;
      }>()
  ).results;

/** A form opened 10 s before `now`. */
async function form(fields: Record<string, string>, now: Date) {
  return {
    name: 'Jane Visitor',
    email: 'jane@example.net',
    message: 'Hello, may I use the photo? See https://blog.example.net/post',
    t: await formTimeToken(SECRET, new Date(now.getTime() - 10_000)),
    'cf-turnstile-response': 'token',
    ...fields,
  };
}

describe('content safety (CON-04)', () => {
  it('defangs links and keeps everything else', () => {
    expect(defang('see https://evil.example.com/x?y and www.site.org or http://a.b')).toBe(
      'see hxxps://evil[.]example[.]com/x?y and www[.]site[.]org or hxxp://a[.]b',
    );
    // Bare domains (mail apps link them too); addresses, numbers and "e.g." stay.
    expect(defang('go to paypal-verify.com/login, mail me@site.org, v2.5, e.g. this')).toBe(
      'go to paypal-verify[.]com/login, mail me@site.org, v2.5, e.g. this',
    );
    expect(defang('a.b.evil.net')).toContain('evil[.]net');
  });
  it('strips line breaks from anything going into a header', () => {
    expect(headerSafe('Jane\r\nBcc: victim@example.com')).toBe('Jane Bcc: victim@example.com');
  });
});

describe('pasted links (D-102)', () => {
  it("recognises links to this site's items and photos only", () => {
    const host = 'gallery.example';
    expect(parsePhotoLink('https://gallery.example/item/nwa-6254/photo/2', host)).toEqual({
      slug: 'nwa-6254',
      photo: 2,
    });
    expect(parsePhotoLink('gallery.example/item/nwa-6254/', host)).toEqual({
      slug: 'nwa-6254',
      photo: null,
    });
    expect(parsePhotoLink('/item/nwa-6254/photo/1', host)).toEqual({ slug: 'nwa-6254', photo: 1 });
    expect(parsePhotoLink('https://GALLERY.example/item/nwa-6254', host)?.slug).toBe('nwa-6254');
    expect(parsePhotoLink('https://evil.example/item/nwa-6254', host)).toBeNull();
    expect(parsePhotoLink('https://gallery.example/category/meteorites', host)).toBeNull();
    expect(parsePhotoLink('javascript:alert(1)', host)).toBeNull();
    expect(parsePhotoLink('https://gallery.example/item/Not A Slug', host)).toBeNull();
    expect(parsePhotoLink('', host)).toBeNull();
    // Local development: any host.
    expect(parsePhotoLink('http://localhost:4321/item/a-b/photo/3', null)).toEqual({
      slug: 'a-b',
      photo: 3,
    });
  });
});

describe('the time token (CON-03)', () => {
  it('must be genuine, at least 3 s old and at most 2 h', async () => {
    const now = new Date();
    const at = (s: number) => formTimeToken(SECRET, new Date(now.getTime() - s * 1000));
    expect(await formTimeOk(await at(10), SECRET, now)).toBe(true);
    expect(await formTimeOk(await at(1), SECRET, now)).toBe(false);
    expect(await formTimeOk(await at(3 * 3600), SECRET, now)).toBe(false);
    expect(await formTimeOk(await formTimeToken('other-key', now), SECRET, now)).toBe(false);
    const [t] = (await at(10)).split('.');
    expect(await formTimeOk(`${t}.${'0'.repeat(64)}`, SECRET, now)).toBe(false);
  });
});

describe('handling a submission', () => {
  it('production: no Reply-To, so replying always goes through the site (D-113 (10))', async () => {
    const { e, sent } = fakeEnv();
    const now = new Date();
    const out = await handleContact(e, await form({}, now), {
      visitor: someone(),
      now,
      fetcher: pass,
      siteName: 'Site',
    });
    expect(out).toEqual({ ok: true, stored: true, notified: true });
    const mail = sent[0] ?? {};
    expect(mail['to']).toBe('owner@example.org');
    expect('replyTo' in mail).toBe(false);
    expect(JSON.stringify(mail)).not.toContain('jane@example.net"');
    expect(String(mail['text'])).toContain('reply from Messages in the admin');
  });

  it('stores it and emails the owner, with Reply-To; nothing goes to the visitor', async () => {
    const { e, sent } = fakeEnv();
    const now = new Date();
    const out = await handleContact(e, await form({}, now), {
      visitor: someone(),
      now,
      fetcher: pass,
      siteName: 'Site',
      replyToSender: true,
    });
    expect(out).toEqual({ ok: true, stored: true, notified: true });
    expect(sent).toHaveLength(1);
    const mail = sent[0] ?? {};
    expect(mail['to']).toBe('owner@example.org');
    expect(mail['replyTo']).toBe('jane@example.net');
    expect(JSON.stringify(mail)).not.toContain('"to":"jane@example.net"');
    expect(String(mail['text'])).toContain('hxxps://blog[.]example[.]net/post');
    expect((await listMessages(env.DB)).some((m) => m.email === 'jane@example.net')).toBe(true);
  });

  it('refuses the honeypot, a too-quick form, an old form, and a failed Turnstile check', async () => {
    const { e, sent } = fakeEnv();
    const now = new Date();
    expect(
      await handleContact(e, await form({ website: 'spam.example' }, now), {
        visitor: someone(),
        now,
        fetcher: pass,
      }),
    ).toEqual({ ok: false, reason: 'bot' });
    expect(
      await handleContact(e, await form({ t: await formTimeToken(SECRET, now) }, now), {
        visitor: someone(),
        now,
        fetcher: pass,
      }),
    ).toEqual({ ok: false, reason: 'too_fast' });
    expect(
      await handleContact(
        e,
        await form({ t: await formTimeToken(SECRET, new Date(now.getTime() - 3 * 3600_000)) }, now),
        { visitor: someone(), now, fetcher: pass },
      ),
    ).toEqual({ ok: false, reason: 'expired' });
    expect(
      await handleContact(e, await form({}, now), { visitor: someone(), now, fetcher: fail }),
    ).toEqual({
      ok: false,
      reason: 'bot',
    });
    expect(
      await handleContact(e, await form({ 'cf-turnstile-response': '' }, now), {
        visitor: someone(),
        now,
        fetcher: pass,
      }),
    ).toEqual({ ok: false, reason: 'bot' });
    expect(sent).toHaveLength(0);
  });

  it('refuses bad input with the reasons', async () => {
    const { e } = fakeEnv();
    const now = new Date();
    const out = await handleContact(e, await form({ email: 'not-an-address', message: '' }, now), {
      visitor: someone(),
      now,
      fetcher: pass,
    });
    expect(out.ok).toBe(false);
    expect(out.ok === false && out.reason).toBe('invalid');
  });

  it('a plain message keeps no photo details, even if some were typed', async () => {
    const { e, sent } = fakeEnv();
    const now = new Date();
    const pub = await publicItemWithPhotos('Plain message item', 2);
    const out = await handleContact(
      e,
      await form(
        { about: 'message', item: pub.slug, intendedUse: 'a book', email: 'plain@example.net' },
        now,
      ),
      { visitor: someone(), now, fetcher: pass },
    );
    expect(out.ok).toBe(true);
    expect(await asked('plain@example.net')).toEqual([
      { about: 'message', itemId: null, use: '', mediaId: null, n: null },
    ]);
    expect(String(sent[0]?.['text'])).toContain('About: a message');
    expect(String(sent[0]?.['text'])).not.toContain('a book');
    // A message needs its text.
    const empty = await handleContact(e, await form({ about: 'message', message: '' }, now), {
      visitor: someone(),
      now,
      fetcher: pass,
    });
    expect(empty).toEqual({ ok: false, reason: 'invalid', issues: ['Please write a message.'] });
  });

  it('a photo request records the ticked photos of a public item (D-102)', async () => {
    const { e, sent } = fakeEnv();
    const now = new Date();
    const pub = await publicItemWithPhotos('Three photo item', 3);
    const out = await handleContact(
      e,
      {
        ...(await form({ about: 'photo', item: pub.slug, intendedUse: 'A school talk' }, now)),
        email: 'photos@example.net',
        photos: ['3', '1', 'x', '99', '1'],
      },
      { visitor: someone(), now, fetcher: pass, origin: 'https://gallery.example' },
    );
    expect(out.ok).toBe(true);
    const rows = await asked('photos@example.net');
    expect(rows.map((r) => [r.n, r.mediaId])).toEqual([
      [1, pub.mediaIds[0]],
      [3, pub.mediaIds[2]],
    ]);
    expect(rows[0]?.about).toBe('photo');
    expect(rows[0]?.itemId).toBe(pub.id);
    const text = String(sent[0]?.['text']);
    expect(String(sent[0]?.['subject'])).toBe(
      'Permission request: Three photo item (from Jane Visitor)',
    );
    expect(text).toContain('Photos: 1, 3 of 3');
    // The site's own links stay clickable; the visitor's are defanged.
    expect(text).toContain(`https://gallery.example/item/${pub.slug}/photo/3`);
    expect(text).toContain('hxxps://blog[.]example[.]net/post');
    // The admin sees which photos, with a picture of each.
    const m = (await listMessages(env.DB)).find((x) => x.email === 'photos@example.net');
    expect(m?.about).toBe('photo');
    expect(m?.photos.map((p) => p.n)).toEqual([1, 3]);
    expect(m?.photos.every((p) => p.thumbKey !== null)).toBe(true);
  });

  it('a photo request needs the photo and the use; a private item is never named', async () => {
    const { e } = fakeEnv();
    const now = new Date();
    const many = await publicItemWithPhotos('Two photo item', 2);
    const one = await publicItemWithPhotos('One photo item', 1);
    const priv = await createItem(env.DB, { title: 'Contact private item' }, ACTOR);
    const ask = (fields: Record<string, unknown>) =>
      handleContact(
        e,
        { ...fields },
        { visitor: someone(), now, fetcher: passHere, hostname: 'gallery.example' },
      );

    const none = await ask(await form({ about: 'photo', intendedUse: 'x' }, now));
    expect(none.ok === false && none.reason === 'invalid' && none.issues[0]).toMatch(
      /Please say which photo/,
    );
    const unticked = await ask(
      await form({ about: 'photo', item: many.slug, intendedUse: 'x' }, now),
    );
    expect(unticked.ok === false && unticked.reason === 'invalid' && unticked.issues).toEqual([
      "Please tick the photo or photos you'd like to use.",
    ]);
    const noUse = await ask({
      ...(await form({ about: 'photo', item: many.slug }, now)),
      photos: ['2'],
    });
    expect(noUse.ok === false && noUse.reason === 'invalid' && noUse.issues).toEqual([
      "Please say what you'd like to use it for.",
    ]);
    // A private item reads exactly like an unknown one (no existence leak).
    const hidden = await ask({
      ...(await form({ about: 'photo', item: priv.slug, intendedUse: 'x' }, now)),
      photos: ['1'],
    });
    expect(hidden).toEqual(none);

    // An item with a single photo needs no ticking.
    const single = await ask(
      await form(
        { about: 'photo', item: one.slug, intendedUse: 'x', email: 'one@example.net' },
        now,
      ),
    );
    expect(single.ok).toBe(true);
    expect((await asked('one@example.net')).map((r) => r.mediaId)).toEqual([one.mediaIds[0]]);
  });

  it('a pasted link to a photo on this site names it; other links are refused', async () => {
    const { e } = fakeEnv();
    const now = new Date();
    const many = await publicItemWithPhotos('Linked photo item', 3);
    const ask = async (photoLink: string, email: string) =>
      handleContact(e, await form({ about: 'photo', photoLink, intendedUse: 'x', email }, now), {
        visitor: someone(),
        now,
        fetcher: passHere,
        hostname: 'gallery.example',
      });
    const ok = await ask(`gallery.example/item/${many.slug}/photo/2`, 'link@example.net');
    expect(ok.ok).toBe(true);
    expect((await asked('link@example.net')).map((r) => r.mediaId)).toEqual([many.mediaIds[1]]);
    const elsewhere = await ask(`https://other.example/item/${many.slug}/photo/2`, 'x@example.net');
    expect(elsewhere.ok === false && elsewhere.reason === 'invalid' && elsewhere.issues[0]).toMatch(
      /isn't to a photo on this site/,
    );
    // A link to the item page, not one photo: they still have to tick.
    const itemOnly = await ask(`https://gallery.example/item/${many.slug}`, 'y@example.net');
    expect(itemOnly.ok === false && itemOnly.reason === 'invalid' && itemOnly.issues).toEqual([
      "Please tick the photo or photos you'd like to use.",
    ]);
  });

  it('past the daily limit only the emails pause: one notice, and nobody is refused (D-103)', async () => {
    const { e, sent } = fakeEnv();
    const day = new Date('2030-03-03T12:00:00.000Z');
    for (let i = 0; i < DAILY_NOTIFY; i++) {
      await env.DB.prepare(
        "INSERT INTO permission_requests (id, received_at, name, email) VALUES (?, ?, 'x', 'x@example.net')",
      )
        .bind(`01KZZZZZZZZZZZZZZZZZZZZ${String(i).padStart(3, '0')}`, day.toISOString())
        .run();
    }
    const out = await handleContact(e, await form({ email: 'late@example.net' }, day), {
      visitor: someone(),
      now: day,
      fetcher: pass,
    });
    expect(out).toEqual({ ok: true, stored: true, notified: false });
    // One notice that the emails have paused, not the message itself.
    expect(sent).toHaveLength(1);
    expect(String(sent[0]?.['subject'])).toBe(
      `Contact form: more than ${DAILY_NOTIFY} messages today`,
    );
    // The next message from someone else is still accepted, quietly.
    const next = await handleContact(e, await form({ email: 'later@example.net' }, day), {
      visitor: someone(),
      now: day,
      fetcher: pass,
    });
    expect(next).toEqual({ ok: true, stored: true, notified: false });
    expect(sent).toHaveLength(1);
    const events = await env.DB.prepare(
      "SELECT reason FROM security_events WHERE result = 'sent' AND email LIKE 'late%@example.net'",
    ).all<{ reason: string }>();
    expect(events.results.map((r) => r.reason)).toEqual(['email_paused', 'email_paused']);
  });
});

describe('the inbox (CON-06)', () => {
  it('deletes on request, and after 180 days unless linked to a grant', async () => {
    const old = new Date(Date.now() - 200 * 24 * 3600 * 1000).toISOString();
    await env.DB.prepare(
      "INSERT INTO permission_requests (id, received_at, name, email) VALUES ('01KOLDOLDOLDOLDOLDOLDOLD01', ?, 'old', 'old@example.net')",
    )
      .bind(old)
      .run();
    expect(await purgeOldMessages(env.DB)).toBeGreaterThanOrEqual(1);
    expect(await count('permission_requests', "email = 'old@example.net'")).toBe(0);

    const { e } = fakeEnv();
    const now = new Date();
    await handleContact(e, await form({ email: 'gone@example.net' }, now), {
      visitor: someone(),
      now,
      fetcher: pass,
    });
    const m = (await listMessages(env.DB)).find((x) => x.email === 'gone@example.net');
    await deleteMessage(env.DB, m?.id ?? '', ACTOR);
    expect(await count('permission_requests', "email = 'gone@example.net'")).toBe(0);
  });

  it('Turnstile: an empty token never reaches the network', async () => {
    let called = false;
    expect(
      await verifyTurnstile('', SECRET, 'gallery.example', async () => {
        called = true;
        return pass();
      }),
    ).toBe(false);
    expect(called).toBe(false);
  });

  it('Turnstile: a pass earned on another site is refused', async () => {
    const answer = (hostname: string) => async () =>
      new Response(JSON.stringify({ success: true, hostname }));
    expect(await verifyTurnstile('t', SECRET, 'gallery.example', answer('gallery.example'))).toBe(
      true,
    );
    expect(await verifyTurnstile('t', SECRET, 'Gallery.Example', answer('gallery.example'))).toBe(
      true,
    );
    expect(
      await verifyTurnstile('t', SECRET, 'gallery.example', answer('staging.gallery.example')),
    ).toBe(false);
    // No hostname in the answer at all: refused too.
    expect(await verifyTurnstile('t', SECRET, 'gallery.example', pass)).toBe(false);
    // Null (local development only) skips the hostname check.
    expect(await verifyTurnstile('t', SECRET, null, answer('example.com'))).toBe(true);

    const { e, sent } = fakeEnv();
    const now = new Date();
    const out = await handleContact(e, await form({ email: 'elsewhere@example.net' }, now), {
      visitor: someone(),
      now,
      fetcher: answer('other.example'),
      hostname: 'gallery.example',
    });
    expect(out).toEqual({ ok: false, reason: 'bot' });
    expect(sent).toHaveLength(0);
  });
});

describe('back-off per visitor and the security log (D-103)', () => {
  const at = (base: Date, ms: number) => new Date(base.getTime() + ms);
  const MIN = 60_000;

  it('counts IPv4 addresses as they are and IPv6 addresses by their /64 network', () => {
    expect(visitorOf('192.0.2.7')).toBe('192.0.2.7');
    expect(visitorOf('2001:db8:1:2::5')).toBe('2001:0db8:0001:0002::/64');
    expect(visitorOf('2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd')).toBe('2001:0db8:0001:0002::/64');
    expect(visitorOf('2001:db8:1:3::5')).not.toBe(visitorOf('2001:db8:1:2::5'));
    expect(visitorOf('::ffff:192.0.2.9')).toBe('192.0.2.9');
    expect(visitorOf('::1')).toBe('0000:0000:0000:0000::/64');
  });

  it('two messages free, then each waits twice as long, up to a day', () => {
    expect([0, 1, 2, 3, 4, 5].map(waitAfter)).toEqual([0, 0, MIN, 2 * MIN, 4 * MIN, 8 * MIN]);
    expect(waitAfter(30)).toBe(24 * 3600_000);
  });

  it('slows one visitor without slowing anyone else, and records who and why', async () => {
    const { e } = fakeEnv();
    const t0 = new Date('2031-05-05T10:00:00.000Z');
    const me = someone('203.0.113.50');
    const send = async (now: Date, who: Visitor = me) =>
      handleContact(e, await form({ email: 'busy@example.net' }, now), {
        visitor: who,
        now,
        fetcher: pass,
      });
    expect((await send(t0)).ok).toBe(true);
    expect((await send(at(t0, 5_000))).ok).toBe(true);
    // The third, straight away: wait a minute after the second.
    const third = await send(at(t0, 10_000));
    expect(third).toEqual({ ok: false, reason: 'wait', until: at(t0, 5_000 + MIN).toISOString() });
    // Trying again during the wait doesn't lengthen it.
    expect(await send(at(t0, 30_000))).toEqual(third);
    // Someone else is not affected.
    expect((await send(at(t0, 30_000), someone('203.0.113.51'))).ok).toBe(true);
    // After the minute: sent; then the wait is two minutes.
    expect((await send(at(t0, 70_000))).ok).toBe(true);
    expect(await send(at(t0, 80_000))).toEqual({
      ok: false,
      reason: 'wait',
      until: at(t0, 70_000 + 2 * MIN).toISOString(),
    });
    // A day of quiet later, they start again with two free.
    expect((await send(at(t0, 25 * 3600_000))).ok).toBe(true);
    expect((await send(at(t0, 25 * 3600_000 + 1_000))).ok).toBe(true);

    const { results } = await env.DB.prepare(
      "SELECT result, reason, ip, country, name, email, request_id FROM security_events WHERE visitor = '203.0.113.50' ORDER BY at, id",
    ).all<Record<string, string | null>>();
    expect(results.map((r) => `${r['result']}:${r['reason']}`)).toEqual([
      'sent:emailed',
      'sent:emailed',
      'refused:wait',
      'refused:wait',
      'sent:emailed',
      'refused:wait',
      'sent:emailed',
      'sent:emailed',
    ]);
    expect(results[2]).toMatchObject({ ip: '203.0.113.50', country: 'NZ', name: 'Jane Visitor' });
    expect(results[2]?.['email']).toBe('busy@example.net');
    expect(results[0]?.['request_id']).toBeTruthy();
  });

  it('records refusals by the trap field and the robot check, not typing mistakes', async () => {
    const { e } = fakeEnv();
    const now = new Date();
    const v = someone('198.51.100.200');
    await handleContact(e, await form({ website: 'x' }, now), { visitor: v, now, fetcher: pass });
    await handleContact(e, await form({}, now), { visitor: v, now, fetcher: fail });
    await handleContact(e, await form({ email: 'nope' }, now), { visitor: v, now, fetcher: pass });
    const { results } = await env.DB.prepare(
      "SELECT reason FROM security_events WHERE visitor = '198.51.100.200' ORDER BY at, id",
    ).all<{ reason: string }>();
    // Same moment, so in no particular order.
    expect(results.map((r) => r.reason).sort()).toEqual(['robot', 'trap']);
  });

  it('records burst refusals at most once a minute per visitor', async () => {
    const now = new Date('2031-06-06T10:00:00.000Z');
    const v = someone('198.51.100.201');
    for (const ms of [0, 1_000, 20_000, 59_000, 61_000]) {
      await recordBurst(env.DB, v, { name: 'Flood', email: 'f@example.net' }, at(now, ms));
    }
    const { results } = await env.DB.prepare(
      "SELECT id FROM security_events WHERE visitor = '198.51.100.201' AND reason = 'burst'",
    ).all();
    expect(results).toHaveLength(2);
  });

  it('shows who is limited, until when and why; Lift limit restarts their count', async () => {
    const { e } = fakeEnv();
    const t0 = new Date();
    const v = someone('203.0.113.60');
    const send = async (now: Date) =>
      handleContact(e, await form({ name: 'Persistent Pat' }, now), {
        visitor: v,
        now,
        fetcher: pass,
      });
    await send(t0);
    await send(at(t0, 1_000));
    expect((await send(at(t0, 2_000))).ok).toBe(false);

    const limited = (await limitedNow(env.DB, at(t0, 3_000))).find(
      (l) => l.visitor === '203.0.113.60',
    );
    expect(limited).toMatchObject({
      limit: 'contact',
      canLift: true,
      until: at(t0, 1_000 + MIN).toISOString(),
      sent: 2,
      name: 'Persistent Pat',
      country: 'NZ',
    });
    expect(limited?.why).toContain('2 messages in 24 hours');

    await liftLimit(env.DB, limited?.eventId ?? '', ACTOR, { now: at(t0, 4_000) });
    expect(
      (await limitedNow(env.DB, at(t0, 5_000))).some((l) => l.visitor === '203.0.113.60'),
    ).toBe(false);
    expect((await send(at(t0, 5_000))).ok).toBe(true);
    const lifted = await env.DB.prepare(
      "SELECT actor FROM security_events WHERE visitor = '203.0.113.60' AND result = 'lifted'",
    ).first<{ actor: string }>();
    expect(lifted?.actor).toBe(ACTOR);
    await expect(liftLimit(env.DB, 'not-an-id', ACTOR)).rejects.toThrow();
  });

  it('lists burst-limited visitors, which end by themselves', async () => {
    const now = new Date();
    const v = someone('203.0.113.61');
    await recordBurst(env.DB, v, { name: 'Quick', email: 'q@example.net' }, now);
    const burst = (await limitedNow(env.DB, at(now, 10_000))).find(
      (l) => l.visitor === '203.0.113.61',
    );
    expect(burst).toMatchObject({ sent: 0, canLift: false, until: at(now, MIN).toISOString() });
    expect(
      (await limitedNow(env.DB, at(now, 61_000))).some((l) => l.visitor === '203.0.113.61'),
    ).toBe(false);
  });

  it('deletes events after 12 months, and never exports them (D-98)', async () => {
    const v = someone('203.0.113.62');
    const old = new Date(Date.now() - (SECURITY_RETENTION_DAYS + 1) * 24 * 3600_000);
    await recordBurst(env.DB, v, {}, old);
    await recordBurst(env.DB, v, {}, new Date());
    expect(await purgeOldSecurityEvents(env.DB)).toBeGreaterThanOrEqual(1);
    const { results } = await env.DB.prepare(
      "SELECT id FROM security_events WHERE visitor = '203.0.113.62'",
    ).all();
    expect(results).toHaveLength(1);
    expect(await exportableTables(env.DB)).not.toContain('security_events');
  });
});
