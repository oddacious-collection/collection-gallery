/**
 * The mail Worker's one job (D-96, M6 step 8): file a visitor's answer to
 * one of the owner's replies in its conversation, and tell the owner.
 *
 * Email Routing passes every email for `<local>+<anything>@<domain>` here.
 * An email is filed only if all of these hold, and refused otherwise (the
 * sender's mail server then tells them it didn't arrive; the refusal says
 * nothing about why):
 *  - it is addressed to `<local>+<token>@<domain>` with a token the owner
 *    sent (looked up by its SHA-256), in a conversation that isn't closed;
 *  - its From is the conversation's visitor address, and the envelope
 *    sender is at that address's domain (or a subdomain of it);
 *  - the reply it answers was sent at most REPLY_TOKEN_MAX_AGE_DAYS ago;
 *  - it is at most INBOUND_MAX_BYTES, and the conversation has had fewer
 *    than INBOUND_PER_DAY answers in the last day and INBOUND_PER_CONVERSATION
 *    in all.
 * An answer Cloudflare can't vouch for (DMARC or the visitor's own DKIM,
 * `senderVerified`) is filed but marked "Sender not verified" (D-124).
 * Only plain text is kept (HTML turned into text, attachments dropped and
 * counted, length capped). Nothing is ever forwarded or sent to the visitor.
 *
 * Only the mail Worker imports this module.
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import PostalMime from 'postal-mime';
import { z } from 'zod';
import {
  REPLY_TOKEN_PATTERN,
  hashReplyToken,
  safeMessageId,
  type Mailer,
} from '../admin/replies.ts';
import { messageReplies, permissionRequests } from '../db/schema.ts';
import { ulid } from '../ids.ts';
import { defang, headerSafe } from '../public/contact.ts';

export const INBOUND_MAX_BYTES = 10 * 1024 * 1024;
export const INBOUND_PER_DAY = 20;
/** All answers a conversation can collect (a visitor can't grow one forever). */
export const INBOUND_PER_CONVERSATION = 200;
/** A reply address works this long after that reply was sent (send again for a new one). */
export const REPLY_TOKEN_MAX_AGE_DAYS = 90;
export const KEEP_MAX_CHARS = 20_000;
/** Text or HTML is cut to this before any cleaning, so the work is bounded. */
export const PARSE_MAX_CHARS = 200_000;
/** In the owner's notification of an answer that isn't verified (D-124). */
export const UNVERIFIED_NOTE =
  "Sender not verified: this email didn't pass the checks that show it came from the visitor's email provider. It may be forged. Check with them another way before acting on anything it asks.";
/** The only thing a refused sender is told. */
export const REFUSAL = 'This address does not accept this message.';

export const MailConfigSchema = z.object({
  /** The base reply address, e.g. reply@example.org (no '+': the token goes there). */
  REPLY_ADDRESS: z
    .email()
    .max(254)
    .refine((a) => !a.includes('+')),
  /** The owner's notification: from the site's address to the owner's mailbox (a secret). */
  NOTIFY_FROM: z.email().max(254),
  NOTIFY_TO: z.email().max(254),
  ADMIN_ORIGIN: z.url(),
  SITE_NAME: z.string().max(100).optional(),
});
export type MailConfig = z.infer<typeof MailConfigSchema>;

/** True when the owner's notifications would go to the site's own domain. */
export function notifyLoops(config: MailConfig): boolean {
  return domainOf(config.NOTIFY_TO) === domainOf(config.REPLY_ADDRESS);
}

/** The parts of Cloudflare's ForwardableEmailMessage used here. */
export interface IncomingEmail {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
}

export type InboundOutcome =
  | { filed: true; requestId: string; notified: boolean; verified: boolean }
  | { filed: false; why: string };

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

/** The name Cloudflare's Email Routing gives its own Authentication-Results. */
export const CLOUDFLARE_AUTHSERV_ID = 'mx.cloudflare.net';

/**
 * Whether Cloudflare vouches that an answer came from its From address's
 * domain (D-124): its DMARC check passed, or a DKIM signature by that domain
 * (or a subdomain of it) passed. Answers that fail are still filed, labelled
 * "Sender not verified" for the owner.
 *
 * Only the FIRST Authentication-Results field counts, and only if it is
 * Cloudflare's: Email Routing puts its own on top, and anyone can add more
 * below it (Cloudflare's email-handler docs, read 2026-12-03). The headers
 * must be in document order, as postal-mime gives them; never the Workers
 * `headers.get()`, which joins every copy into one string.
 */
export function senderVerified(
  headers: ReadonlyArray<{ key: string; value: string }>,
  fromDomain: string,
): boolean {
  const field = headers.find((h) => h.key === 'authentication-results')?.value;
  if (!field) return false;
  // Quoted strings (RFC 8601 values, e.g. an envelope sender the visitor
  // chose, `"x;dmarc=pass"@...`) keep their text but lose the characters
  // that separate results, so they can't start a result of their own (M7
  // review). Then comments "(...)", which carry nothing we need.
  let text = field
    .slice(0, 4000)
    .replace(/"(?:[^"\\]|\\.)*"?/g, (q) => q.slice(1).replace(/["\\;=()\s]/g, ''));
  for (let i = 0; i < 5; i++) text = text.replace(/\([^()]*\)/g, ' ');
  const [id = '', ...results] = text.split(';');
  if ((id.trim().split(/\s+/)[0] ?? '').toLowerCase() !== CLOUDFLARE_AUTHSERV_ID) return false;
  const from = fromDomain.toLowerCase();
  const ours = (d: string) => d === from || d.endsWith(`.${from}`);
  for (const r of results) {
    const m = /^\s*(dkim|dmarc)\s*=\s*([a-z]+)\b(.*)$/is.exec(r);
    if (!m || (m[2] ?? '').toLowerCase() !== 'pass') continue;
    const props = m[3] ?? '';
    if ((m[1] ?? '').toLowerCase() === 'dmarc') {
      // DMARC is judged on the From domain itself, which Cloudflare names:
      // it must be named, and be the visitor's (M7 review: a pass naming no
      // domain could come from a crafted value, not Cloudflare's verdict).
      const named = /\bheader\.from\s*=\s*([^\s;]+)/i.exec(props)?.[1];
      if (named?.toLowerCase() === from) return true;
    } else {
      const d = /\bheader\.d\s*=\s*"?([^\s;"]+)/i.exec(props)?.[1];
      const i = /\bheader\.i\s*=\s*"?[^\s;"@]*@([^\s;"]+)/i.exec(props)?.[1];
      const signer = (d ?? i ?? '').toLowerCase();
      if (signer && ours(signer)) return true;
    }
  }
  return false;
}

const VERDICTS = new Set([
  'pass',
  'fail',
  'softfail',
  'neutral',
  'none',
  'temperror',
  'permerror',
  'policy',
]);

/**
 * The DKIM, SPF and DMARC verdicts from an Authentication-Results header,
 * for the log only (open question after O-13: should an answer need a DKIM
 * pass?). Only the verdict words are kept; never addresses, hosts or IPs.
 * The first verdict of each kind wins; unknown words become `other`.
 */
export function authVerdicts(
  header: string | null,
): Partial<Record<'dkim' | 'spf' | 'dmarc', string>> {
  const out: Partial<Record<'dkim' | 'spf' | 'dmarc', string>> = {};
  if (!header) return out;
  for (const m of header.slice(0, 4000).matchAll(/\b(dkim|spf|dmarc)=([a-z]{1,12})\b/gi)) {
    const kind = (m[1] ?? '').toLowerCase() as 'dkim' | 'spf' | 'dmarc';
    const word = (m[2] ?? '').toLowerCase();
    out[kind] ??= VERDICTS.has(word) ? word : 'other';
  }
  return out;
}

/**
 * What a refused email looked like, for the log only, never an outside
 * address: the part of our own address before any `+` (or `other-domain`),
 * how long the part after `+` was, and whether the email says it's automatic
 * (an auto-reply, a read receipt or a delivery report).
 */
export function refusedShape(
  to: string,
  base: string,
  headers: { get(name: string): string | null },
): Record<string, string | number> {
  const addr = to.trim().toLowerCase();
  const domain = base.slice(base.lastIndexOf('@')).toLowerCase();
  let toLocal = 'other-domain';
  let plusLength = 0;
  if (addr.endsWith(domain)) {
    const local = addr.slice(0, addr.length - domain.length);
    const plus = local.indexOf('+');
    toLocal = (plus >= 0 ? local.slice(0, plus) : local).slice(0, 40);
    plusLength = plus >= 0 ? local.length - plus - 1 : 0;
  }
  const word = (v: string | null): string => (v ?? '-').slice(0, 40).toLowerCase();
  return {
    toLocal,
    plusLength,
    autoSubmitted: word(headers.get('Auto-Submitted')),
    contentType: word(headers.get('Content-Type')).split(';')[0] ?? '-',
  };
}

/** The token in `<local>+<token>@<domain>`, if the address is ours. */
export function tokenFrom(to: string, base: string): string | null {
  const addr = to.trim().toLowerCase();
  const b = base.toLowerCase();
  const at = b.lastIndexOf('@');
  const prefix = `${b.slice(0, at)}+`;
  const suffix = b.slice(at);
  if (!addr.startsWith(prefix) || !addr.endsWith(suffix)) return null;
  const token = addr.slice(prefix.length, addr.length - suffix.length);
  return REPLY_TOKEN_PATTERN.test(token) ? token : null;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * Drops `<script>`, `<style>`, `<head>` and `<title>` blocks, contents and
 * all, in one pass (an unclosed one drops the rest). Done by hand because a
 * single lazy regex rescans to the end for every unclosed opening tag, which
 * a hostile email can make take minutes (M6 review).
 */
function dropBlocks(html: string): string {
  const lower = html.toLowerCase();
  const open = /<(script|style|head|title)\b[^<>]*>/gi;
  let out = '';
  let from = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    out += html.slice(from, m.index);
    const close = lower.indexOf(`</${(m[1] ?? '').toLowerCase()}`, open.lastIndex);
    if (close === -1) return out;
    const end = lower.indexOf('>', close);
    if (end === -1) return out;
    from = end + 1;
    open.lastIndex = from;
  }
  return out + html.slice(from);
}

/**
 * Removes tags until none is left (one pass can expose a new tag, e.g.
 * `<scr<b>ipt>`: CodeQL's incomplete multi-character sanitization). Each pass
 * is linear and passes are capped, so a hostile email can't make it quadratic;
 * whatever might survive the cap is still only ever shown as text.
 */
function stripTags(text: string): string {
  let out = text;
  for (let pass = 0; pass < 10; pass++) {
    const next = out.replace(/<[^<>]*>/g, '');
    if (next === out) return out;
    out = next;
  }
  return out;
}

/**
 * HTML email → readable text. The result is shown as text, never as HTML.
 * Every pattern here runs in time proportional to the input (no pattern can
 * rescan the rest of the text from each of many starting points), and the
 * caller caps the input first.
 */
export function htmlToText(html: string): string {
  return stripTags(
    dropBlocks(html)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|table)\s*>/gi, '\n')
      .replace(/<li\b[^<>]*>/gi, '• '),
  ).replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Plain, tidy, capped text: no control characters but newlines and tabs. */
export function cleanText(text: string): string {
  const tidy = text
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '')
    // Trailing spaces line by line: the regex `[ \t]+\n` is quadratic on a
    // long run of spaces with no newline (M6 review).
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return tidy.length > KEEP_MAX_CHARS
    ? `${tidy.slice(0, KEEP_MAX_CHARS)}\n[… the rest was too long to keep]`
    : tidy;
}

/**
 * Files or refuses one incoming email. Refusals call `setReject` with the
 * same words whatever the reason; `why` is only for the Worker's own log.
 */
export async function receiveReply(
  message: IncomingEmail,
  d1: D1Database,
  mailer: Mailer,
  config: MailConfig,
  now: Date = new Date(),
): Promise<InboundOutcome> {
  const refuse = (why: string): InboundOutcome => {
    message.setReject(REFUSAL);
    return { filed: false, why };
  };
  const token = tokenFrom(message.to, config.REPLY_ADDRESS);
  if (!token) return refuse('not a reply address');
  if (message.rawSize > INBOUND_MAX_BYTES) return refuse('too large');

  const db = drizzle(d1);
  const [conv] = await db
    .select({
      requestId: permissionRequests.id,
      name: permissionRequests.name,
      email: permissionRequests.email,
      closedAt: permissionRequests.closedAt,
    })
    .from(messageReplies)
    .innerJoin(permissionRequests, eq(permissionRequests.id, messageReplies.requestId))
    .where(
      and(
        eq(messageReplies.tokenHash, await hashReplyToken(token)),
        eq(messageReplies.direction, 'out'),
        gte(
          messageReplies.at,
          new Date(now.getTime() - REPLY_TOKEN_MAX_AGE_DAYS * 86_400_000).toISOString(),
        ),
      ),
    )
    .limit(1);
  if (!conv) return refuse('unknown or expired token');
  if (conv.closedAt !== null) return refuse('closed');

  const visitor = conv.email.trim().toLowerCase();
  const envelope = message.from.trim().toLowerCase();
  const envelopeDomain = domainOf(envelope);
  const visitorDomain = domainOf(visitor);
  if (envelopeDomain !== visitorDomain && !envelopeDomain.endsWith(`.${visitorDomain}`)) {
    return refuse('envelope sender');
  }

  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const [counts] = await db
    .select({
      total: sql<number>`count(*)`,
      today: sql<number>`coalesce(sum(${messageReplies.at} >= ${since}), 0)`,
    })
    .from(messageReplies)
    .where(and(eq(messageReplies.requestId, conv.requestId), eq(messageReplies.direction, 'in')));
  if ((counts?.today ?? 0) >= INBOUND_PER_DAY) return refuse('too many today');
  if ((counts?.total ?? 0) >= INBOUND_PER_CONVERSATION) return refuse('too many in all');

  let email;
  try {
    email = await PostalMime.parse(message.raw);
  } catch {
    return refuse('unreadable');
  }
  if ((email.from?.address ?? '').trim().toLowerCase() !== visitor) return refuse('From');
  const verified = senderVerified(email.headers, visitorDomain);

  const text = email.text?.trim()
    ? email.text.slice(0, PARSE_MAX_CHARS)
    : email.html
      ? htmlToText(email.html.slice(0, PARSE_MAX_CHARS))
      : '';
  const body = cleanText(text) || '(The email had no text.)';
  const dropped = email.attachments.length;
  const id = ulid(now.getTime());
  const at = now.toISOString();
  await db.batch([
    db.insert(messageReplies).values({
      id,
      requestId: conv.requestId,
      direction: 'in',
      at,
      body,
      messageId: safeMessageId(email.messageId),
      droppedAttachments: dropped,
      senderVerified: verified,
    }),
    db
      .update(permissionRequests)
      .set({ lastActivityAt: at })
      .where(eq(permissionRequests.id, conv.requestId)),
  ]);

  const siteName = headerSafe(config.SITE_NAME ?? '', 80) || 'Collection Gallery';
  const shown = body.length > 5_000 ? `${body.slice(0, 5_000)} …` : body;
  const lines = [
    `${defang(headerSafe(conv.name, 200))} answered your reply.`,
    '',
    defang(shown),
    '',
    ...(dropped > 0
      ? [`(${dropped} attachment${dropped === 1 ? ' was' : 's were'} not kept.)`, '']
      : []),
    ...(verified ? [] : [UNVERIFIED_NOTE, '']),
    '---',
    `Read and reply in the admin: ${config.ADMIN_ORIGIN.replace(/\/$/, '')}/messages/${conv.requestId}`,
  ];
  // A notification address on the site's own domain would only loop back
  // here and be refused (seen on staging, 2026-12-03): don't send it; the
  // Worker logs `notify_to_is_site_domain` so the setting gets fixed.
  if (notifyLoops(config)) {
    return { filed: true, requestId: conv.requestId, notified: false, verified };
  }
  let notified = true;
  try {
    await mailer.send({
      from: { email: config.NOTIFY_FROM, name: siteName },
      to: config.NOTIFY_TO,
      subject: headerSafe(`${verified ? '' : 'Unverified: '}Reply from ${defang(conv.name)}`, 200),
      text: lines.join('\n'),
    });
  } catch {
    // Filed even if the notification fails: it waits in the admin.
    notified = false;
  }
  return { filed: true, requestId: conv.requestId, notified, verified };
}
