/**
 * Replies from the site (D-96, M6 step 8): the owner's reply goes from the
 * site's address with a one-off reply address whose token is stored only as
 * a hash; the mail Worker files an answer only from the visitor, to an open
 * conversation, as plain text, and tells the owner; everything else is
 * refused with the same words. Conversations stay while they're active.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../src/admin/domain-error.ts';
import {
  countNewMessages,
  deleteMessage,
  getMessage,
  listMessages,
  openMessages,
  purgeOldMessages,
} from '../src/admin/messages.ts';
import {
  closeConversation,
  getConversation,
  hashReplyToken,
  reopenConversation,
  safeMessageId,
  sendReply,
  type Mailer,
  type ReplyConfig,
} from '../src/admin/replies.ts';
import { ulid } from '../src/ids.ts';
import {
  INBOUND_PER_CONVERSATION,
  INBOUND_PER_DAY,
  REFUSAL,
  REPLY_TOKEN_MAX_AGE_DAYS,
  UNVERIFIED_NOTE,
  authVerdicts,
  cleanText,
  notifyLoops,
  refusedShape,
  htmlToText,
  receiveReply,
  senderVerified,
  type IncomingEmail,
  type MailConfig,
} from '../src/mail/inbound.ts';
import { ACTOR, count } from './db-helpers.ts';

const CONFIG: ReplyConfig = {
  from: 'site@example.org',
  replyAddress: 'reply@example.org',
  siteName: 'Test Gallery',
};
const MAIL: MailConfig = {
  REPLY_ADDRESS: 'reply@example.org',
  NOTIFY_FROM: 'site@example.org',
  NOTIFY_TO: 'owner@example.net',
  ADMIN_ORIGIN: 'https://admin.example.org',
  SITE_NAME: 'Test Gallery',
};

type Sent = Parameters<Mailer['send']>[0];
function fakeMailer(fail = false) {
  const sent: Sent[] = [];
  const mailer: Mailer = {
    send: (m) => {
      if (fail) return Promise.reject(new Error('down'));
      sent.push(m);
      return Promise.resolve({ messageId: 'x' });
    },
  };
  return { sent, mailer };
}

async function failure(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    if (err instanceof DomainError) return { code: err.code, ...err.details };
    throw err;
  }
  return 'no error';
}

async function message(email = 'pat@example.com', receivedAt = new Date().toISOString()) {
  const id = ulid();
  await env.DB.prepare(
    `INSERT INTO permission_requests (id, received_at, last_activity_at, name, email, about, message)
     VALUES (?, ?, ?, 'Pat Visitor', ?, 'message', 'Where did you find it?')`,
  )
    .bind(id, receivedAt, receivedAt, email)
    .run();
  return id;
}

/** Sends a reply and returns the token from its Reply-To. */
async function replied(requestId: string, body = 'In a field in Kansas.') {
  const { sent, mailer } = fakeMailer();
  await sendReply(env.DB, mailer, CONFIG, requestId, { body }, ACTOR);
  const replyTo = sent[0]?.replyTo ?? '';
  return { sent, token: /^reply\+([0-9a-f]{32})@example\.org$/.exec(replyTo)?.[1] ?? '' };
}

const CF_PASS =
  'mx.cloudflare.net; dkim=pass header.d=example.com header.s=s1 header.b=abc; spf=none; dmarc=pass header.from=example.com';
const CF_FAIL =
  'mx.cloudflare.net; dkim=pass header.d=forger.example header.s=s1; spf=fail smtp.mailfrom=example.com; dmarc=fail header.from=example.com';

function email(opts: {
  to: string;
  from?: string;
  envelope?: string;
  body?: string;
  html?: string;
  attachment?: boolean;
  size?: number;
  /** Authentication-Results fields, top first; default: Cloudflare's, all passing. */
  auth?: string[];
}): IncomingEmail & { rejected: string | null } {
  const from = opts.from ?? 'Pat Visitor <pat@example.com>';
  const head = [
    ...(opts.auth ?? [CF_PASS]).map((a) => `Authentication-Results: ${a}`),
    `From: ${from}`,
    `To: ${opts.to}`,
    'Subject: Re: your message to Test Gallery',
    'Message-ID: <answer-1@mail.example.com>',
    'Date: Wed, 02 Dec 2026 10:00:00 +0000',
    'MIME-Version: 1.0',
  ];
  let raw: string;
  if (opts.attachment) {
    raw = [
      ...head,
      'Content-Type: multipart/mixed; boundary="b1"',
      '',
      '--b1',
      'Content-Type: text/plain; charset=utf-8',
      '',
      opts.body ?? 'See attached.',
      '--b1',
      'Content-Type: application/pdf; name="x.pdf"',
      'Content-Disposition: attachment; filename="x.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      'JVBERi0xLjQK',
      '--b1--',
      '',
    ].join('\r\n');
  } else if (opts.html !== undefined) {
    raw = [...head, 'Content-Type: text/html; charset=utf-8', '', opts.html, ''].join('\r\n');
  } else {
    raw = [...head, 'Content-Type: text/plain; charset=utf-8', '', opts.body ?? 'Thanks!', ''].join(
      '\r\n',
    );
  }
  const msg = {
    from: opts.envelope ?? 'pat@example.com',
    to: opts.to,
    raw: new Response(raw).body as ReadableStream<Uint8Array>,
    rawSize: opts.size ?? raw.length,
    rejected: null as string | null,
    setReject(reason: string) {
      msg.rejected = reason;
    },
  };
  return msg;
}

describe('replies from the site (D-96)', () => {
  it('sends from the site with a one-off reply address, keeps a copy, stores only a hash', async () => {
    const id = await message();
    const { sent, token } = await replied(id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      from: { email: 'site@example.org', name: 'Test Gallery' },
      to: 'pat@example.com',
      subject: 'Re: your message to Test Gallery',
    });
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(sent[0]?.text).toContain('In a field in Kansas.');
    expect(sent[0]?.text).toContain('> Where did you find it?');
    // The owner's own address appears nowhere.
    expect(JSON.stringify(sent[0])).not.toContain('owner@');

    const stored = await env.DB.prepare(
      'SELECT token_hash AS h FROM message_replies WHERE request_id = ?',
    )
      .bind(id)
      .first<{ h: string }>();
    expect(stored?.h).toBe(await hashReplyToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    const conv = await getConversation(env.DB, id);
    expect(conv.entries.map((e) => [e.direction, e.body])).toEqual([
      ['out', 'In a field in Kansas.'],
    ]);
    expect(await count('audit_log', "target_id = ? AND action = 'message.reply'", id)).toBe(1);
  });

  it('keeps nothing when sending fails; refuses an empty reply', async () => {
    const id = await message();
    const { mailer } = fakeMailer(true);
    expect(await failure(sendReply(env.DB, mailer, CONFIG, id, { body: 'Hi' }, ACTOR))).toEqual({
      code: 'conflict',
      reasons: ['send_failed'],
    });
    expect(await count('message_replies', 'request_id = ?', id)).toBe(0);
    await expect(
      sendReply(env.DB, fakeMailer().mailer, CONFIG, id, { body: '   ' }, ACTOR),
    ).rejects.toThrow();
  });

  it('files the visitor’s answer as text, threads the next reply, and tells the owner', async () => {
    const id = await message();
    const { token } = await replied(id);
    const notify = fakeMailer();
    const msg = email({
      to: `reply+${token}@example.org`,
      body: 'Wonderful, see https://evil.example/x',
    });
    const outcome = await receiveReply(msg, env.DB, notify.mailer, MAIL);
    expect(outcome).toMatchObject({ filed: true, requestId: id, notified: true });
    expect(msg.rejected).toBeNull();
    const conv = await getConversation(env.DB, id);
    expect(conv.entries.map((e) => e.direction)).toEqual(['out', 'in']);
    expect(conv.entries[1]?.body).toBe('Wonderful, see https://evil.example/x');

    // The owner's notification: to the owner, links defanged, a link to the admin.
    expect(notify.sent[0]).toMatchObject({
      to: 'owner@example.net',
      subject: 'Reply from Pat Visitor',
    });
    expect(notify.sent[0]?.text).toContain('hxxps://evil[.]example/x');
    expect(notify.sent[0]?.text).toContain(`https://admin.example.org/messages/${id}`);
    expect(notify.sent[0]?.replyTo).toBeUndefined();

    // The next reply quotes the answer and threads under its Message-ID.
    const next = await replied(id, 'Glad you like it.');
    expect(next.sent[0]?.headers).toEqual({
      'In-Reply-To': '<answer-1@mail.example.com>',
      References: '<answer-1@mail.example.com>',
    });
    expect(next.sent[0]?.text).toContain('> Wonderful');
    const view = await getMessage(env.DB, id);
    expect(view).toMatchObject({ replies: 3, lastIsTheirs: false });
  });

  it('counts what the visitor wrote since Messages was last opened', async () => {
    await openMessages(env.DB); // earlier tests' messages count as seen
    const later = (sec: number) => new Date(Date.now() + sec * 1000).toISOString();
    const a = await message('pat@example.com', later(1));
    const b = await message('sam@example.com', later(2));
    expect(await countNewMessages(env.DB)).toBe(2);
    const first = await openMessages(env.DB);
    expect(
      first
        .filter((m) => m.isNew)
        .map((m) => m.id)
        .sort(),
    ).toEqual([a, b].sort());
    expect(await countNewMessages(env.DB)).toBe(0);
    expect((await openMessages(env.DB)).some((m) => m.isNew)).toBe(false);

    // The owner's own reply isn't new; the visitor's answer is.
    const { token } = await replied(a);
    await replied(b);
    expect(await countNewMessages(env.DB)).toBe(0);
    await receiveReply(
      email({ to: `reply+${token}@example.org`, body: 'Thanks!' }),
      env.DB,
      fakeMailer().mailer,
      MAIL,
      new Date(Date.now() + 5000),
    );
    expect(await countNewMessages(env.DB)).toBe(1);
    const second = await openMessages(env.DB);
    expect(second.filter((m) => m.isNew).map((m) => m.id)).toEqual([a]);
    expect(await countNewMessages(env.DB)).toBe(0);
    // Leave nothing dated in the future for the tests after this one.
    await deleteMessage(env.DB, a, ACTOR);
    await deleteMessage(env.DB, b, ACTOR);
  });

  it('files the answer but sends no notification to the site’s own domain', async () => {
    const id = await message();
    const { token } = await replied(id);
    const notify = fakeMailer();
    const looping = { ...MAIL, NOTIFY_TO: 'reply@example.org' };
    expect(notifyLoops(looping)).toBe(true);
    expect(notifyLoops(MAIL)).toBe(false);
    const outcome = await receiveReply(
      email({ to: `reply+${token}@example.org`, body: 'Hello again' }),
      env.DB,
      notify.mailer,
      looping,
    );
    expect(outcome).toMatchObject({ filed: true, notified: false });
    expect(notify.sent).toEqual([]);
  });

  it('keeps only text: HTML becomes text, attachments are dropped and counted', async () => {
    const id = await message();
    const { token } = await replied(id);
    const to = `reply+${token}@example.org`;
    await receiveReply(
      email({
        to,
        html: '<p>Hello <b>there</b> &amp; welcome</p><script>alert(1)</script><p>Line two</p>',
      }),
      env.DB,
      fakeMailer().mailer,
      MAIL,
    );
    await receiveReply(email({ to, attachment: true }), env.DB, fakeMailer().mailer, MAIL);
    const conv = await getConversation(env.DB, id);
    expect(conv.entries[1]?.body).toBe('Hello there & welcome\nLine two');
    expect(conv.entries[2]).toMatchObject({ body: 'See attached.', droppedAttachments: 1 });
    expect(htmlToText('a<br>b&#x41;&#66;&nbsp;c')).toBe('a\nbAB c');
    // A tag hidden inside another is removed too (CodeQL multi-character).
    expect(htmlToText('x<scr<b>ipt>y</scr</b>ipt>z')).toBe('xyz');
  });

  it('refuses everything else with the same words', async () => {
    const id = await message();
    const { token } = await replied(id);
    const to = `reply+${token}@example.org`;
    const cases: Array<IncomingEmail & { rejected: string | null }> = [
      email({ to: 'reply@example.org' }),
      email({ to: `reply+${'0'.repeat(32)}@example.org` }),
      email({ to: `reply+${token}@other.example` }),
      email({ to, from: 'Someone <someone@example.com>' }),
      email({ to, envelope: 'bounce@spammer.example' }),
      email({ to, size: 11 * 1024 * 1024 }),
    ];
    for (const c of cases) {
      const outcome = await receiveReply(c, env.DB, fakeMailer().mailer, MAIL);
      expect(outcome.filed).toBe(false);
      expect(c.rejected).toBe(REFUSAL);
    }
    // A bounce address at a subdomain of the visitor's domain is fine.
    const ok = await receiveReply(
      email({ to, envelope: 'bounces+x@mail.example.com' }),
      env.DB,
      fakeMailer().mailer,
      MAIL,
    );
    expect(ok.filed).toBe(true);

    // Closing stops every address; sending again (or reopening) restarts them.
    await closeConversation(env.DB, id, ACTOR);
    const closed = email({ to });
    expect((await receiveReply(closed, env.DB, fakeMailer().mailer, MAIL)).filed).toBe(false);
    await reopenConversation(env.DB, id, ACTOR);
    expect((await receiveReply(email({ to }), env.DB, fakeMailer().mailer, MAIL)).filed).toBe(true);
    await closeConversation(env.DB, id, ACTOR);
    const again = await replied(id, 'One more thing.');
    expect((await getConversation(env.DB, id)).closedAt).toBeNull();
    expect(
      (
        await receiveReply(
          email({ to: `reply+${again.token}@example.org` }),
          env.DB,
          fakeMailer().mailer,
          MAIL,
        )
      ).filed,
    ).toBe(true);
  });

  it('takes at most a day’s worth of answers per conversation', async () => {
    const id = await message();
    const { token } = await replied(id);
    const now = new Date().toISOString();
    for (let i = 0; i < INBOUND_PER_DAY; i++) {
      await env.DB.prepare(
        "INSERT INTO message_replies (id, request_id, direction, at, body) VALUES (?, ?, 'in', ?, 'x')",
      )
        .bind(ulid(), id, now)
        .run();
    }
    const msg = email({ to: `reply+${token}@example.org` });
    expect((await receiveReply(msg, env.DB, fakeMailer().mailer, MAIL)).filed).toBe(false);
    expect(msg.rejected).toBe(REFUSAL);
  });

  it('a conversation takes at most INBOUND_PER_CONVERSATION answers in all', async () => {
    const id = await message();
    const { token } = await replied(id);
    const stmt = env.DB.prepare(
      "INSERT INTO message_replies (id, request_id, direction, at, body) VALUES (?, ?, 'in', '2026-01-01T00:00:00.000Z', 'x')",
    );
    await env.DB.batch(
      Array.from({ length: INBOUND_PER_CONVERSATION }, () => stmt.bind(ulid(), id)),
    );
    const msg = email({ to: `reply+${token}@example.org` });
    expect((await receiveReply(msg, env.DB, fakeMailer().mailer, MAIL)).filed).toBe(false);
    expect(msg.rejected).toBe(REFUSAL);
  });

  it('a reply address stops working REPLY_TOKEN_MAX_AGE_DAYS after that reply', async () => {
    const id = await message();
    const { token } = await replied(id);
    const later = new Date(Date.now() + (REPLY_TOKEN_MAX_AGE_DAYS + 1) * 86_400_000);
    const msg = email({ to: `reply+${token}@example.org` });
    expect((await receiveReply(msg, env.DB, fakeMailer().mailer, MAIL, later)).filed).toBe(false);
    expect(msg.rejected).toBe(REFUSAL);
    // A new reply gives a new address that works.
    const again = await replied(id, 'Still interested?');
    const ok = email({ to: `reply+${again.token}@example.org` });
    expect((await receiveReply(ok, env.DB, fakeMailer().mailer, MAIL)).filed).toBe(true);
  });

  it('cleans hostile text in time proportional to its length', () => {
    // Each of these took ~15 s with the first patterns (M6 review).
    const t0 = Date.now();
    expect(cleanText(' '.repeat(200_000))).toBe('');
    expect(htmlToText('<'.repeat(200_000))).toBe('<'.repeat(200_000));
    expect(htmlToText('<script>'.repeat(25_000))).toBe('');
    expect(htmlToText(`${'<li'.repeat(60_000)}`)).toBe('<li'.repeat(60_000));
    expect(Date.now() - t0).toBeLessThan(2_000);
    // Blocks are still dropped, unclosed ones to the end.
    expect(htmlToText('a<style>x{}</style>b<head><title>t</title></head>c<script>z')).toBe('abc');
  });

  it('never keeps a Message-ID with an address literal; defangs the name for the owner', async () => {
    expect(safeMessageId('<x@[203.0.113.5]>')).toBe('');
    expect(safeMessageId('<x@203.0.113.5>')).toBe('');
    expect(safeMessageId('<x@mail.example.com>')).toBe('<x@mail.example.com>');
    const id = ulid();
    await env.DB.prepare(
      `INSERT INTO permission_requests (id, received_at, last_activity_at, name, email, about, message)
       VALUES (?, ?, ?, 'paypal-verify.com', 'pat@example.com', 'message', 'Hi')`,
    )
      .bind(id, new Date().toISOString(), new Date().toISOString())
      .run();
    const { token } = await replied(id);
    const { sent, mailer } = fakeMailer();
    await receiveReply(email({ to: `reply+${token}@example.org` }), env.DB, mailer, MAIL);
    expect(String(sent[0]?.text)).toContain('paypal-verify[.]com answered');
    expect(String(sent[0]?.subject)).toContain('paypal-verify[.]com');
  });

  it('deleting a message deletes its conversation', async () => {
    const id = await message();
    const { token } = await replied(id);
    await receiveReply(
      email({ to: `reply+${token}@example.org` }),
      env.DB,
      fakeMailer().mailer,
      MAIL,
    );
    expect(await count('message_replies', 'request_id = ?', id)).toBe(2);
    await deleteMessage(env.DB, id, ACTOR);
    expect(await count('message_replies', 'request_id = ?', id)).toBe(0);
  });

  it('cleans up 180 days after the last message either way; active ones come first', async () => {
    const old = '2020-01-01T00:00:00.000Z';
    const quiet = await message('quiet@example.com', old);
    const active = await message('active@example.com', old);
    await replied(active, 'Still here.');
    await purgeOldMessages(env.DB, new Date('2020-12-01T00:00:00Z'));
    expect(await count('permission_requests', 'id = ?', quiet)).toBe(0);
    expect(await count('permission_requests', 'id = ?', active)).toBe(1);
    const list = await listMessages(env.DB);
    expect(list[0]?.id).toBe(active);
  });
});

describe('is the sender verified? (D-124)', () => {
  const h = (...values: string[]) =>
    values.map((value) => ({ key: 'authentication-results', value }));

  it("trusts Cloudflare's DMARC pass, or a DKIM pass by the visitor's own domain", () => {
    expect(senderVerified(h(CF_PASS), 'example.com')).toBe(true);
    expect(
      senderVerified(h('mx.cloudflare.net; dmarc=pass header.from=example.com'), 'example.com'),
    ).toBe(true);
    // A quoted value (RFC 8601) still reads.
    expect(
      senderVerified(h('mx.cloudflare.net; dkim=pass header.d="example.com"'), 'example.com'),
    ).toBe(true);
    expect(
      senderVerified(
        h('mx.cloudflare.net; dkim=pass header.d=example.com; dmarc=none'),
        'example.com',
      ),
    ).toBe(true);
    // A subdomain of the visitor's domain signing (a provider's mail host) counts.
    expect(
      senderVerified(h('mx.cloudflare.net 1; dkim=pass header.i=@mail.example.com'), 'example.com'),
    ).toBe(true);
    // Case doesn't matter; comments (with ; and =) don't confuse it.
    expect(
      senderVerified(
        h('MX.Cloudflare.NET (x; dmarc=fail); DKIM=Pass (good; d=x) header.d=EXAMPLE.com'),
        'example.com',
      ),
    ).toBe(true);
  });

  it('refuses to vouch for anything else', () => {
    expect(senderVerified([], 'example.com')).toBe(false);
    expect(senderVerified(h(CF_FAIL), 'example.com')).toBe(false);
    // Someone else's signature, or a parent like "com", isn't the visitor's.
    for (const d of ['forger.example', 'com', 'notexample.com', 'example.com.evil.example']) {
      expect(senderVerified(h(`mx.cloudflare.net; dkim=pass header.d=${d}`), 'example.com')).toBe(
        false,
      );
    }
    expect(senderVerified(h('mx.cloudflare.net; dkim=pass'), 'example.com')).toBe(false);
    // A DMARC pass must name the From domain (M7 review).
    expect(senderVerified(h('mx.cloudflare.net; dmarc=pass'), 'example.com')).toBe(false);
    // A visitor-chosen quoted value can't start a result of its own (M7 review).
    for (const forged of [
      'mx.cloudflare.net; dkim=pass header.d=forger.example; spf=pass smtp.mailfrom="x;dmarc=pass"@example.com; dmarc=fail header.from=example.com',
      'mx.cloudflare.net; spf=pass smtp.mailfrom="x; dkim=pass header.d=example.com"@example.com; dmarc=none header.from=example.com',
      'mx.cloudflare.net; spf=pass smtp.mailfrom="a\\";dmarc=pass header.from=example.com;"@x.example',
    ]) {
      expect(senderVerified(h(forged), 'example.com')).toBe(false);
    }
    expect(
      senderVerified(h('mx.cloudflare.net; dmarc=pass header.from=forger.example'), 'example.com'),
    ).toBe(false);
    // Not Cloudflare's header.
    expect(senderVerified(h('mx.forger.example; dmarc=pass'), 'example.com')).toBe(false);
    expect(senderVerified(h('mx.cloudflare.net.evil; dmarc=pass'), 'example.com')).toBe(false);
  });

  it("reads only the first field: a forged pass below Cloudflare's fail doesn't count", () => {
    expect(senderVerified(h(CF_FAIL, CF_PASS), 'example.com')).toBe(false);
    expect(
      senderVerified(
        [{ key: 'received', value: 'from x' }, ...h(CF_PASS, 'mx.cloudflare.net; dmarc=fail')],
        'example.com',
      ),
    ).toBe(true);
  });

  it('files an unverified answer, labelled for the owner', async () => {
    const id = await message();
    const { token } = await replied(id);
    const notify = fakeMailer();
    const forged = email({ to: `reply+${token}@example.org`, auth: [CF_FAIL, CF_PASS] });
    const outcome = await receiveReply(forged, env.DB, notify.mailer, MAIL);
    expect(outcome).toMatchObject({ filed: true, verified: false });
    expect(forged.rejected).toBeNull();
    expect(notify.sent[0]?.subject).toBe('Unverified: Reply from Pat Visitor');
    expect(notify.sent[0]?.text).toContain(UNVERIFIED_NOTE);

    const genuine = email({ to: `reply+${token}@example.org` });
    const ok = await receiveReply(genuine, env.DB, notify.mailer, MAIL);
    expect(ok).toMatchObject({ filed: true, verified: true });
    expect(notify.sent[1]?.subject).toBe('Reply from Pat Visitor');
    expect(notify.sent[1]?.text).not.toContain('not verified');

    const conv = await getConversation(env.DB, id);
    expect(conv.entries.map((e) => [e.direction, e.senderVerified])).toEqual([
      ['out', null],
      ['in', false],
      ['in', true],
    ]);
  });
});

describe('sender-check verdicts for the log', () => {
  it('describes a refused email without any outside address', () => {
    const h = new Headers({
      'Auto-Submitted': 'auto-replied',
      'Content-Type': 'text/plain; charset=utf-8',
    });
    expect(refusedShape('Reply-Staging@Example.org', 'reply-staging@example.org', h)).toEqual({
      toLocal: 'reply-staging',
      plusLength: 0,
      autoSubmitted: 'auto-replied',
      contentType: 'text/plain',
    });
    expect(refusedShape('reply+abc@example.org', 'reply@example.org', new Headers())).toMatchObject(
      {
        toLocal: 'reply',
        plusLength: 3,
        autoSubmitted: '-',
      },
    );
    expect(
      refusedShape('pat@elsewhere.example', 'reply@example.org', new Headers())['toLocal'],
    ).toBe('other-domain');
  });

  it('keeps only the verdict words, first of each kind', () => {
    const h =
      'mx.cloudflare.net; dkim=pass header.d=example.net header.s=s1 header.b=abc; ' +
      'spf=softfail (mx.cloudflare.net: 192.0.2.7 is neither permitted nor denied) smtp.mailfrom=a@example.net; ' +
      'dmarc=pass header.from=example.net; dkim=fail header.d=other.example';
    expect(authVerdicts(h)).toEqual({ dkim: 'pass', spf: 'softfail', dmarc: 'pass' });
    expect(JSON.stringify(authVerdicts(h))).not.toMatch(/192|example/);
  });

  it('copes with a missing header, odd words and a huge header', () => {
    expect(authVerdicts(null)).toEqual({});
    expect(authVerdicts('x; dkim=weird; spf=PASS')).toEqual({ dkim: 'other', spf: 'pass' });
    const start = Date.now();
    authVerdicts('dkim='.repeat(200_000));
    expect(Date.now() - start).toBeLessThan(500);
  });
});
