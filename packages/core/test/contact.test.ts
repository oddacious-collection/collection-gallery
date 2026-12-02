/**
 * The contact form (§5.7, CON-01–06, D-101): spam controls, content safety,
 * storage, the owner's notification, never mail to the visitor, and the
 * 180-day deletion. Turnstile's network check is replaced by a stub.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import { deleteMessage, listMessages, purgeOldMessages } from '../src/admin/messages.ts';
import {
  DAILY_NOTIFY,
  defang,
  formTimeOk,
  formTimeToken,
  handleContact,
  headerSafe,
  verifyTurnstile,
  type ContactEnv,
} from '../src/public/contact.ts';
import { ACTOR, count, insertCategory, insertMedia } from './db-helpers.ts';

const SECRET = 'test-turnstile-secret';
const pass = async () => new Response(JSON.stringify({ success: true }));
const fail = async () => new Response(JSON.stringify({ success: false }));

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
  });
  it('strips line breaks from anything going into a header', () => {
    expect(headerSafe('Jane\r\nBcc: victim@example.com')).toBe('Jane Bcc: victim@example.com');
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
  it('stores it and emails the owner, with Reply-To; nothing goes to the visitor', async () => {
    const { e, sent } = fakeEnv();
    const now = new Date();
    const out = await handleContact(e, await form({}, now), {
      now,
      fetcher: pass,
      siteName: 'Site',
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
      await handleContact(e, await form({ website: 'spam.example' }, now), { now, fetcher: pass }),
    ).toEqual({ ok: false, reason: 'bot' });
    expect(
      await handleContact(e, await form({ t: await formTimeToken(SECRET, now) }, now), {
        now,
        fetcher: pass,
      }),
    ).toEqual({ ok: false, reason: 'too_fast' });
    expect(
      await handleContact(
        e,
        await form({ t: await formTimeToken(SECRET, new Date(now.getTime() - 3 * 3600_000)) }, now),
        { now, fetcher: pass },
      ),
    ).toEqual({ ok: false, reason: 'expired' });
    expect(await handleContact(e, await form({}, now), { now, fetcher: fail })).toEqual({
      ok: false,
      reason: 'bot',
    });
    expect(
      await handleContact(e, await form({ 'cf-turnstile-response': '' }, now), {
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
      now,
      fetcher: pass,
    });
    expect(out.ok).toBe(false);
    expect(out.ok === false && out.reason).toBe('invalid');
  });

  it('names a public item only; a private one is left out', async () => {
    const { e } = fakeEnv();
    const now = new Date();
    const pub = await createItem(env.DB, { title: 'Contact public item' }, ACTOR);
    const cat = await insertCategory('Contact cat', `contact-cat-${Date.now()}`);
    await setItemCategories(env.DB, pub.id, [cat], ACTOR);
    await insertMedia(pub.id);
    await setItemStatus(env.DB, pub.id, 'public', ACTOR);
    const priv = await createItem(env.DB, { title: 'Contact private item' }, ACTOR);
    await handleContact(e, await form({ item: pub.slug, email: 'pub@example.net' }, now), {
      now,
      fetcher: pass,
    });
    await handleContact(e, await form({ item: priv.slug, email: 'priv@example.net' }, now), {
      now,
      fetcher: pass,
    });
    const all = await listMessages(env.DB);
    expect(all.find((m) => m.email === 'pub@example.net')?.itemId).toBe(pub.id);
    expect(all.find((m) => m.email === 'priv@example.net')?.itemId).toBeNull();
  });

  it('stops emailing the owner past the daily limit, but keeps the messages', async () => {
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
      now: day,
      fetcher: pass,
    });
    expect(out).toEqual({ ok: true, stored: true, notified: false });
    expect(sent).toHaveLength(0);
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
    await handleContact(e, await form({ email: 'gone@example.net' }, now), { now, fetcher: pass });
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
      now,
      fetcher: answer('other.example'),
      hostname: 'gallery.example',
    });
    expect(out).toEqual({ ok: false, reason: 'bot' });
    expect(sent).toHaveLength(0);
  });
});
