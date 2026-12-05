/**
 * Replies from the site (D-96, M6 step 8). The owner writes on a message's
 * page and presses Send: the email goes to the visitor from the site's own
 * address (Email Sending, DKIM-signed), never automatically and never from
 * the owner's personal address. Each reply carries its own reply address
 * `<local>+<token>@<domain>` (a fresh 128-bit token); only a SHA-256 of the
 * token is stored. The mail Worker (`../mail/inbound.ts`) files an answer
 * only if the token belongs to an open conversation and it comes from that
 * conversation's visitor. Closing a conversation stops all its addresses;
 * sending again reopens it.
 *
 * Only the admin and mail Workers may import this module.
 */
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { messageReplies, permissionRequests } from '../db/schema.ts';
import { ulid, ULID_PATTERN } from '../ids.ts';
import { audit, run } from './db-util.ts';
import { DomainError } from './domain-error.ts';

export const REPLY_MAX_CHARS = 10_000;
/** How much of the message being answered is quoted under a reply. */
const QUOTE_MAX_CHARS = 3_000;

/** What the admin Worker needs to send (optional config: off without it). */
export interface ReplyConfig {
  /** The site's sending address, e.g. oddacious@example.org. */
  from: string;
  /** The base reply address, e.g. reply@example.org (subaddressing adds +token). */
  replyAddress: string;
  siteName: string;
}

/** The Email Sending binding, as far as this module uses it. */
export interface Mailer {
  send(message: {
    from: { email: string; name: string };
    to: string;
    replyTo?: string;
    subject: string;
    text: string;
    headers?: Record<string, string>;
  }): Promise<unknown>;
}

export const ReplyInput = z.strictObject({
  body: z.string().trim().min(1).max(REPLY_MAX_CHARS),
});

export interface ConversationEntry {
  id: string;
  direction: 'out' | 'in';
  at: string;
  body: string;
  droppedAttachments: number;
  /** Incoming: false when Cloudflare couldn't vouch for the sender (D-124); null if never checked. */
  senderVerified: boolean | null;
}

export interface Conversation {
  closedAt: string | null;
  entries: ConversationEntry[];
}

/** A fresh reply token: 128 random bits as 32 lowercase hex digits. */
export function newReplyToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const REPLY_TOKEN_PATTERN = /^[0-9a-f]{32}$/;

export async function hashReplyToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** reply@example.org + token → reply+token@example.org. */
export function replyAddressFor(base: string, token: string): string {
  const at = base.lastIndexOf('@');
  return `${base.slice(0, at)}+${token}${base.slice(at)}`;
}

/** One line, no control characters, capped (for header fields). */
function oneLine(text: string, max: number): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
      .trim()
      .slice(0, max)
  );
}

/**
 * A Message-ID we're willing to store and echo in In-Reply-To (angle
 * brackets, no spaces). One whose domain is an address literal
 * (`<x@[203.0.113.5]>`) isn't kept: raw IPs belong only in the security log
 * (INV-3, M6 review); the answer is simply not threaded.
 */
export function safeMessageId(id: string | null | undefined): string {
  const v = (id ?? '').trim();
  const wrapped = v.startsWith('<') ? v : `<${v}>`;
  if (wrapped.includes('[') || /@[\d.]+>$/.test(wrapped)) return '';
  return /^<[\x21-\x3b\x3d\x3f-\x7e]{1,250}>$/.test(wrapped) ? wrapped : '';
}

function quote(text: string): string {
  const cut = text.length > QUOTE_MAX_CHARS ? `${text.slice(0, QUOTE_MAX_CHARS)} …` : text;
  return cut
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');
}

function dateOnly(iso: string): string {
  return iso.slice(0, 10);
}

async function loadRequest(d1: D1Database, id: string) {
  if (!ULID_PATTERN.test(id)) throw new DomainError('not_found');
  const [row] = await drizzle(d1)
    .select({
      id: permissionRequests.id,
      name: permissionRequests.name,
      email: permissionRequests.email,
      message: permissionRequests.message,
      receivedAt: permissionRequests.receivedAt,
      closedAt: permissionRequests.closedAt,
    })
    .from(permissionRequests)
    .where(eq(permissionRequests.id, id))
    .limit(1);
  if (!row) throw new DomainError('not_found');
  return row;
}

export async function getConversation(d1: D1Database, requestId: string): Promise<Conversation> {
  const request = await loadRequest(d1, requestId);
  const entries = await drizzle(d1)
    .select({
      id: messageReplies.id,
      direction: messageReplies.direction,
      at: messageReplies.at,
      body: messageReplies.body,
      droppedAttachments: messageReplies.droppedAttachments,
      senderVerified: messageReplies.senderVerified,
    })
    .from(messageReplies)
    .where(eq(messageReplies.requestId, requestId))
    .orderBy(asc(messageReplies.at), asc(messageReplies.id));
  return { closedAt: request.closedAt, entries };
}

/**
 * Sends the owner's reply and keeps a copy. If sending fails, nothing is
 * stored and the error says so (the page keeps the draft).
 */
export async function sendReply(
  d1: D1Database,
  mailer: Mailer,
  config: ReplyConfig,
  requestId: string,
  input: unknown,
  actor: string,
  now: Date = new Date(),
): Promise<{ id: string }> {
  const { body } = ReplyInput.parse(input);
  const request = await loadRequest(d1, requestId);
  const db = drizzle(d1);
  // Quote what is being answered: the visitor's last email, else their message.
  const [lastIn] = await db
    .select({
      at: messageReplies.at,
      body: messageReplies.body,
      messageId: messageReplies.messageId,
    })
    .from(messageReplies)
    .where(and(eq(messageReplies.requestId, requestId), eq(messageReplies.direction, 'in')))
    .orderBy(desc(messageReplies.at))
    .limit(1);
  const answered = lastIn ?? { at: request.receivedAt, body: request.message, messageId: '' };

  const token = newReplyToken();
  const tokenHash = await hashReplyToken(token);
  const siteName = oneLine(config.siteName, 80) || 'Collection Gallery';
  const text = [
    body,
    '',
    `On ${dateOnly(answered.at)}, you wrote:`,
    quote(answered.body),
    '',
    '---',
    `Sent from ${siteName}. To answer, reply to this email.`,
  ].join('\n');
  const threadId = safeMessageId(answered.messageId);
  try {
    await mailer.send({
      from: { email: config.from, name: siteName },
      to: request.email,
      replyTo: replyAddressFor(config.replyAddress, token),
      subject: oneLine(`Re: your message to ${siteName}`, 200),
      text,
      ...(threadId ? { headers: { 'In-Reply-To': threadId, References: threadId } } : {}),
    });
  } catch {
    throw new DomainError('conflict', { reasons: ['send_failed'] });
  }

  const id = ulid(now.getTime());
  const at = now.toISOString();
  await run(db, [
    db.insert(messageReplies).values({ id, requestId, direction: 'out', at, body, tokenHash }),
    db
      .update(permissionRequests)
      .set({ lastActivityAt: at, closedAt: null })
      .where(eq(permissionRequests.id, requestId)),
    audit(db, 'settings', actor, 'message.reply', requestId, { reply: id, chars: body.length }, at),
  ]);
  return { id };
}

/** Closes a conversation: every reply address it has stops working. */
export async function closeConversation(
  d1: D1Database,
  requestId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  await loadRequest(d1, requestId);
  const db = drizzle(d1);
  const at = now.toISOString();
  await run(db, [
    db
      .update(permissionRequests)
      .set({ closedAt: at })
      .where(and(eq(permissionRequests.id, requestId), isNull(permissionRequests.closedAt))),
    audit(db, 'settings', actor, 'message.close', requestId, {}, at),
  ]);
}

/** Reopens a closed conversation: its reply addresses work again. */
export async function reopenConversation(
  d1: D1Database,
  requestId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  await loadRequest(d1, requestId);
  const db = drizzle(d1);
  await run(db, [
    db
      .update(permissionRequests)
      .set({ closedAt: null })
      .where(eq(permissionRequests.id, requestId)),
    audit(db, 'settings', actor, 'message.reopen', requestId, {}, now.toISOString()),
  ]);
}

/** Per message: how many replies each way, and whether the last one is the visitor's. */
export async function conversationSummaries(
  d1: D1Database,
  requestIds: string[],
): Promise<Map<string, { replies: number; lastIsTheirs: boolean }>> {
  const out = new Map<string, { replies: number; lastIsTheirs: boolean }>();
  if (requestIds.length === 0) return out;
  const rows = await drizzle(d1)
    .select({
      requestId: messageReplies.requestId,
      n: sql<number>`count(*)`,
      last: sql<string>`(SELECT r2.direction FROM message_replies r2
        WHERE r2.request_id = ${messageReplies.requestId} ORDER BY r2.at DESC, r2.id DESC LIMIT 1)`,
    })
    .from(messageReplies)
    .groupBy(messageReplies.requestId);
  const wanted = new Set(requestIds);
  for (const r of rows) {
    if (wanted.has(r.requestId))
      out.set(r.requestId, { replies: r.n, lastIsTheirs: r.last === 'in' });
  }
  return out;
}
