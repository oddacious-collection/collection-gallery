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
 *  - it is at most INBOUND_MAX_BYTES, and the conversation has had fewer
 *    than INBOUND_PER_DAY answers in the last day.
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
export const KEEP_MAX_CHARS = 20_000;
/** The only thing a refused sender is told. */
export const REFUSAL = 'This address does not accept this message.';

export const MailConfigSchema = z.object({
  /** The base reply address, e.g. reply@example.org. */
  REPLY_ADDRESS: z.email().max(254),
  /** The owner's notification: from the site's address to the owner's mailbox (a secret). */
  NOTIFY_FROM: z.email().max(254),
  NOTIFY_TO: z.email().max(254),
  ADMIN_ORIGIN: z.url(),
  SITE_NAME: z.string().max(100).optional(),
});
export type MailConfig = z.infer<typeof MailConfigSchema>;

/** The parts of Cloudflare's ForwardableEmailMessage used here. */
export interface IncomingEmail {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
}

export type InboundOutcome =
  { filed: true; requestId: string; notified: boolean } | { filed: false; why: string };

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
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

/** HTML email → readable text. The result is shown as text, never as HTML. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|table)\s*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (m, e: string) => {
      if (e[0] === '#') {
        const n =
          e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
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
    .replace(/[ \t]+\n/g, '\n')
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
      ),
    )
    .limit(1);
  if (!conv) return refuse('unknown token');
  if (conv.closedAt !== null) return refuse('closed');

  const visitor = conv.email.trim().toLowerCase();
  const envelope = message.from.trim().toLowerCase();
  const envelopeDomain = domainOf(envelope);
  const visitorDomain = domainOf(visitor);
  if (envelopeDomain !== visitorDomain && !envelopeDomain.endsWith(`.${visitorDomain}`)) {
    return refuse('envelope sender');
  }

  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const [recent] = await db
    .select({ n: sql<number>`count(*)` })
    .from(messageReplies)
    .where(
      and(
        eq(messageReplies.requestId, conv.requestId),
        eq(messageReplies.direction, 'in'),
        gte(messageReplies.at, since),
      ),
    );
  if ((recent?.n ?? 0) >= INBOUND_PER_DAY) return refuse('too many today');

  let email;
  try {
    email = await PostalMime.parse(message.raw);
  } catch {
    return refuse('unreadable');
  }
  if ((email.from?.address ?? '').trim().toLowerCase() !== visitor) return refuse('From');

  const text = email.text?.trim() ? email.text : email.html ? htmlToText(email.html) : '';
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
    }),
    db
      .update(permissionRequests)
      .set({ lastActivityAt: at })
      .where(eq(permissionRequests.id, conv.requestId)),
  ]);

  const siteName = headerSafe(config.SITE_NAME ?? '', 80) || 'Collection Gallery';
  const shown = body.length > 5_000 ? `${body.slice(0, 5_000)} …` : body;
  const lines = [
    `${headerSafe(conv.name, 200)} answered your reply.`,
    '',
    defang(shown),
    '',
    ...(dropped > 0
      ? [`(${dropped} attachment${dropped === 1 ? ' was' : 's were'} not kept.)`, '']
      : []),
    '---',
    `Read and reply in the admin: ${config.ADMIN_ORIGIN.replace(/\/$/, '')}/messages/${conv.requestId}`,
  ];
  let notified = true;
  try {
    await mailer.send({
      from: { email: config.NOTIFY_FROM, name: siteName },
      to: config.NOTIFY_TO,
      subject: headerSafe(`Reply from ${conv.name}`, 200),
      text: lines.join('\n'),
    });
  } catch {
    // Filed even if the notification fails: it waits in the admin.
    notified = false;
  }
  return { filed: true, requestId: conv.requestId, notified };
}
