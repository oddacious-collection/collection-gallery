/**
 * The contact / permission-request form (§5.7, CON-01–07, D-96, D-101), run
 * by the public Worker. A submission is checked, stored for the owner's
 * admin inbox (CON-06) and announced to the owner by email (CON-05). Nothing
 * is ever sent to the address the visitor typed, so the form can't be used
 * to send mail to anyone else (ABU-06).
 *
 * Spam controls (CON-03), cheapest first: a honeypot field; a signed time
 * token (the form must be open at least MIN_FILL_SECONDS, and is valid for
 * MAX_FORM_AGE_SECONDS); Cloudflare Turnstile, verified here, including that
 * the pass was earned on this site's own hostname; a per-visitor
 * burst limit (the caller's rate-limit binding; nothing is stored); a daily
 * circuit breaker (only DAILY_NOTIFY messages a day reach the owner's
 * mailbox; past DAILY_STORE nothing more is accepted that day).
 *
 * Content (CON-04): plain text only, the visitor's links defanged in the
 * email, no attachments, header-bound fields stripped of line breaks.
 *
 * What it's about (D-102): a general message, or asking to use photos. A
 * photo request names the exact photos: ticked on the form (the item's
 * public photos, numbered as on its page), or a pasted link to a photo on
 * this site. Only publicly visible items and photos are ever recorded.
 *
 * Writes to an admin-only table; never reads anything back to a visitor.
 */
import { gte, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { permissionRequestMedia, permissionRequests } from '../db/schema.ts';
import { ulid } from '../ids.ts';
import { SLUG_MAX_LENGTH, SLUG_PATTERN } from '../slug.ts';
import { publicPhotoIds } from './catalog.ts';
import { getPublicItemBySlug } from './items.ts';

export const MIN_FILL_SECONDS = 3;
export const MAX_FORM_AGE_SECONDS = 2 * 3600;
export const DAILY_NOTIFY = 30;
export const DAILY_STORE = 100;
/** Highest photo number a form may name (items have far fewer). */
const MAX_PHOTO_NO = 500;

const TURNSTILE_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Replaces control characters (codes 0–31 and 127) with `by`; with
 * `keepNewlines`, line feeds stay. Character codes, not a regular
 * expression, so the rule is plain to read.
 */
function stripControls(text: string, by: string, keepNewlines = false): string {
  let out = '';
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    const control = code < 32 || code === 127;
    out += control && !(keepNewlines && ch === '\n') ? by : ch;
  }
  return out;
}

/** One line of visitor text: no control characters, single spaces, trimmed. */
const line = (max: number) =>
  z
    .string()
    .transform((s) => stripControls(s, ' ').replace(/\s+/g, ' ').trim())
    .pipe(z.string().max(max));

/** Free text: line breaks kept, other control characters removed. */
const block = (max: number) =>
  z
    .string()
    .transform((s) => stripControls(s.replace(/\r\n?/g, '\n'), '', true).trim())
    .pipe(z.string().max(max));

export const ContactForm = z.object({
  /** A general message, or asking to use photos (D-102). */
  about: z.enum(['message', 'photo']).catch('message'),
  name: line(100).pipe(z.string().min(1, 'Please give your name.')),
  email: line(254).pipe(z.email('Please give an email address the owner can reply to.')),
  item: z.string().max(SLUG_MAX_LENGTH).regex(SLUG_PATTERN).or(z.literal('')).default(''),
  /** Ticked photo numbers (1 = the item's first photo); bad values are dropped. */
  photos: z
    .array(z.unknown())
    .max(100)
    .default([])
    .transform((list) =>
      [...new Set(list.map((v) => Number(v)))].filter(
        (n) => Number.isInteger(n) && n >= 1 && n <= MAX_PHOTO_NO,
      ),
    ),
  /** A pasted link to a photo on this site, when the visitor came without one. */
  photoLink: line(500).default(''),
  intendedUse: block(1000).default(''),
  whereUsed: line(300).default(''),
  creditLine: line(200).default(''),
  message: block(5000).default(''),
  /** Honeypot: hidden from people; any value means a bot. */
  website: z.string().max(200).default(''),
  /** The signed time the form was shown. */
  t: z.string().max(200).default(''),
  'cf-turnstile-response': z.string().max(2048).default(''),
});
export type ContactInput = z.infer<typeof ContactForm>;

/** Defangs links for the email: hxxps://example[.]com (CON-04). */
export function defang(text: string): string {
  return text
    .replace(/\bhttp(s?):\/\/([^\s/?#]+)/gi, (_m, s: string, host: string) => {
      return `hxxp${s}://${host.replace(/\./g, '[.]')}`;
    })
    .replace(/\bwww\.([^\s/?#]+)/gi, (_m, host: string) => `www[.]${host.replace(/\./g, '[.]')}`);
}

/** A header value: no line breaks or control characters (no header injection). */
export function headerSafe(text: string, max = 200): string {
  return stripControls(text, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * A link to one of this site's items or photos, as a visitor might paste it:
 * `https://host/item/<slug>` or `…/item/<slug>/photo/<n>`, with or without
 * the `https://`, or just the path. `hostname` null (local development)
 * accepts any host. Anything else: null.
 */
export function parsePhotoLink(
  text: string,
  hostname: string | null,
): { slug: string; photo: number | null } | null {
  const raw = text.trim();
  if (!raw || raw.length > 500) return null;
  let url: URL;
  try {
    url = raw.startsWith('/')
      ? new URL(raw, 'https://' + (hostname ?? 'localhost'))
      : new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (hostname !== null && url.hostname.toLowerCase() !== hostname.toLowerCase()) return null;
  const m = /^\/item\/([^/]+)(?:\/photo\/(\d{1,4}))?\/?$/.exec(url.pathname);
  if (!m?.[1]) return null;
  let slug: string;
  try {
    slug = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  if (!SLUG_PATTERN.test(slug) || slug.length > SLUG_MAX_LENGTH) return null;
  return { slug, photo: m[2] ? Number(m[2]) : null };
}

// ------------------------------------------------------------------ time token

async function hmac(key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`contact-time:${data}`)),
  );
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The token embedded in the form when it's shown: the time, and its signature. */
export async function formTimeToken(key: string, now: Date = new Date()): Promise<string> {
  const t = String(Math.floor(now.getTime() / 1000));
  return `${t}.${await hmac(key, t)}`;
}

/** Whether the form was open long enough, not too long, and the token is genuine. */
export async function formTimeOk(
  token: string,
  key: string,
  now: Date = new Date(),
): Promise<boolean> {
  const [t, sig] = token.split('.');
  if (!t || !sig || !/^\d{9,11}$/.test(t)) return false;
  const expected = await hmac(key, t);
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff !== 0) return false;
  const age = now.getTime() / 1000 - Number(t);
  return age >= MIN_FILL_SECONDS && age <= MAX_FORM_AGE_SECONDS;
}

// ------------------------------------------------------------------ Turnstile

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Asks Cloudflare whether a Turnstile token is genuine (single use, fresh)
 * and, unless `hostname` is null, that it was earned on that hostname: one
 * widget may list several sites (staging and production), and a pass from
 * one must not be spent on another (Cloudflare's guidance). Null is for
 * local development only, where Cloudflare's test keys always answer
 * "example.com".
 */
export async function verifyTurnstile(
  token: string,
  secret: string,
  hostname: string | null,
  fetcher: Fetcher = (u, i) => fetch(u, i),
): Promise<boolean> {
  if (!token) return false;
  const body = new FormData();
  body.set('secret', secret);
  body.set('response', token);
  try {
    const res = await fetcher(TURNSTILE_VERIFY, { method: 'POST', body });
    if (!res.ok) return false;
    const data = (await res.json()) as { success?: unknown; hostname?: unknown };
    if (data.success !== true) return false;
    return hostname === null || data.hostname === hostname.toLowerCase();
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ handling

export interface ContactEnv {
  DB: D1Database;
  EMAIL: { send(message: unknown): Promise<unknown> };
  TURNSTILE_SECRET: string;
  CONTACT_TO: string;
  CONTACT_FROM: string;
}

export type ContactOutcome =
  | { ok: true; stored: true; notified: boolean }
  | { ok: false; reason: 'invalid'; issues: string[] }
  | { ok: false; reason: 'bot' | 'busy' | 'too_fast' | 'expired' };

async function receivedToday(d1: D1Database, now: Date): Promise<number> {
  const day = now.toISOString().slice(0, 10);
  const [row] = await drizzle(d1)
    .select({ n: sql<number>`count(*)` })
    .from(permissionRequests)
    .where(gte(permissionRequests.receivedAt, `${day}T00:00:00.000Z`));
  return row?.n ?? 0;
}

/**
 * Checks and stores one submission and notifies the owner. `raw` is the
 * form's fields as sent. The caller has already applied the burst limit and
 * checked the contact form is switched on.
 */
export async function handleContact(
  env: ContactEnv,
  raw: Record<string, unknown>,
  opts: {
    now?: Date;
    fetcher?: Fetcher;
    siteName?: string;
    /** The hostname the form is served on; null skips that check (local only). */
    hostname?: string | null;
    /** The site's origin, for links to the photos in the email. */
    origin?: string;
  } = {},
): Promise<ContactOutcome> {
  const now = opts.now ?? new Date();
  const parsed = ContactForm.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reason: 'invalid', issues: parsed.error.issues.map((i) => i.message) };
  }
  const f = parsed.data;
  if (f.website !== '') return { ok: false, reason: 'bot' };
  if (!(await formTimeOk(f.t, env.TURNSTILE_SECRET, now))) {
    const [t] = f.t.split('.');
    const age = now.getTime() / 1000 - Number(t ?? 0);
    return { ok: false, reason: age < MIN_FILL_SECONDS && age >= 0 ? 'too_fast' : 'expired' };
  }
  const passed = await verifyTurnstile(
    f['cf-turnstile-response'],
    env.TURNSTILE_SECRET,
    opts.hostname ?? null,
    opts.fetcher,
  );
  if (!passed) {
    return { ok: false, reason: 'bot' };
  }
  const today = await receivedToday(env.DB, now);
  if (today >= DAILY_STORE) return { ok: false, reason: 'busy' };

  const what = await whatItsAbout(env.DB, f, opts.hostname ?? null);
  if (what.issues.length > 0) return { ok: false, reason: 'invalid', issues: what.issues };
  const photo = what.about === 'photo';

  const id = ulid(now.getTime());
  const db = drizzle(env.DB);
  await db.batch([
    db.insert(permissionRequests).values({
      id,
      receivedAt: now.toISOString(),
      name: f.name,
      email: f.email,
      about: what.about,
      itemId: what.item?.itemId ?? null,
      // A general message keeps no photo details (whatever was typed in the
      // hidden photo fields).
      intendedUse: photo ? f.intendedUse : '',
      whereUsed: photo ? f.whereUsed : '',
      creditLine: photo ? f.creditLine : '',
      message: f.message,
    }),
    ...what.photos.map((p) =>
      db.insert(permissionRequestMedia).values({ requestId: id, mediaId: p.mediaId, photoNo: p.n }),
    ),
  ]);

  // The circuit breaker: past DAILY_NOTIFY the owner isn't emailed again today.
  if (today >= DAILY_NOTIFY) return { ok: true, stored: true, notified: false };
  const title = what.item?.title ?? '';
  const subject = headerSafe(
    photo
      ? `Permission request${title ? `: ${title}` : ''} (from ${f.name})`
      : `Message from ${f.name}`,
  );
  // The visitor's words are defanged; the site's own links stay clickable.
  const v = defang;
  const origin = opts.origin ?? null;
  const photoLines =
    photo && what.item
      ? [
          `Item: ${title}`,
          `${what.photos.length === 1 ? 'Photo' : 'Photos'}: ${what.photos.map((p) => p.n).join(', ')} of ${what.item.count}`,
          ...(origin
            ? what.photos.map(
                (p) => `  ${origin}/item/${encodeURIComponent(what.item?.slug ?? '')}/photo/${p.n}`,
              )
            : []),
        ]
      : [];
  const lines = [
    `From: ${v(f.name)} <${f.email}>`,
    photo ? 'About: asking to use photos' : 'About: a message',
    ...photoLines,
    photo && f.intendedUse ? `Intended use: ${v(f.intendedUse)}` : '',
    photo && f.whereUsed ? `Where it will appear: ${v(f.whereUsed)}` : '',
    photo && f.creditLine ? `Proposed credit: ${v(f.creditLine)}` : '',
    '',
    v(f.message),
    '',
    '---',
    `Sent through the contact form on ${opts.siteName ?? 'the site'}. It is also in the admin, under Messages.`,
    'Replying to this email goes to the sender and shows them your address.',
  ].filter((l, i, all) => l !== '' || (i > 0 && all[i - 1] !== ''));
  try {
    await env.EMAIL.send({
      from: { email: env.CONTACT_FROM, name: headerSafe(opts.siteName ?? 'Contact form', 80) },
      to: env.CONTACT_TO,
      replyTo: headerSafe(f.email, 254),
      subject,
      text: lines.join('\n'),
    });
    return { ok: true, stored: true, notified: true };
  } catch {
    // Stored even if the email fails: it waits in the admin's Messages.
    return { ok: true, stored: true, notified: false };
  }
}

interface WhatItsAbout {
  about: 'message' | 'photo';
  item: { itemId: string; slug: string; title: string; count: number } | null;
  photos: Array<{ n: number; mediaId: string }>;
  issues: string[];
}

/**
 * Settles what a submission is about (D-102). A message needs its text. A
 * photo request needs the photo: the item named by the form (ticked
 * photos) or by a pasted link, publicly visible, and at least one of its
 * photos (an item with a single photo, or a link to one photo, counts as
 * chosen), plus what it would be used for.
 */
async function whatItsAbout(
  d1: D1Database,
  f: ContactInput,
  hostname: string | null,
): Promise<WhatItsAbout> {
  if (f.about === 'message') {
    return {
      about: 'message',
      item: null,
      photos: [],
      issues: f.message ? [] : ['Please write a message.'],
    };
  }
  const issues: string[] = [];
  let slug = f.item;
  let linked: number | null = null;
  if (!slug && f.photoLink) {
    const parsed = parsePhotoLink(f.photoLink, hostname);
    if (parsed) {
      slug = parsed.slug;
      linked = parsed.photo;
    }
  }
  let item: WhatItsAbout['item'] = null;
  let ids: string[] = [];
  if (slug) {
    const found = await getPublicItemBySlug(d1, slug);
    const current =
      found.kind === 'item' ? found.item.slug : found.kind === 'redirect' ? found.slug : null;
    const photos = current ? await publicPhotoIds(d1, current) : null;
    if (photos) {
      ids = photos.mediaIds;
      item = { itemId: photos.itemId, slug: photos.slug, title: photos.title, count: ids.length };
    }
  }
  let chosen = linked !== null ? [linked] : f.photos;
  if (chosen.length === 0 && ids.length === 1) chosen = [1];
  const photos = chosen
    .filter((n) => n <= ids.length)
    .sort((a, b) => a - b)
    .map((n) => ({ n, mediaId: ids[n - 1] ?? '' }));
  if (!item) {
    issues.push(
      f.photoLink
        ? "That link isn't to a photo on this site. Please copy the address of the photo's page."
        : 'Please say which photo: open it on this site and choose "Ask to use this photo", or paste its link here.',
    );
  } else if (ids.length > 0 && photos.length === 0) {
    issues.push("Please tick the photo or photos you'd like to use.");
  }
  if (!f.intendedUse) issues.push("Please say what you'd like to use it for.");
  return { about: 'photo', item, photos, issues };
}
