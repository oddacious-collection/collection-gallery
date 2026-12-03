/**
 * The Settings page (ADM-15, M5): site-wide values kept in the `settings`
 * table as text. Each key has a validator and a default; reading never fails
 * on a missing or bad value (the default is used), and every change is
 * audited. Only the keys in PUBLIC_SETTING_KEYS (public/index.ts) are ever
 * read by the public Worker; the watermark text, for example, is admin-only.
 *
 * Only the admin Worker may import this module.
 */
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { OwnerName } from '../config.ts';
import { settings } from '../db/schema.ts';
import { LICENSES, SITE_DEFAULT_LICENSE, type License } from '../licenses.ts';
import { audit, run } from './db-util.ts';
import { singleLine } from './validation.ts';

export const SLIDESHOW_MIN_SECONDS = 3;
export const SLIDESHOW_MAX_SECONDS = 15;

/**
 * The watermark text may name the pen name and the site's domain with these
 * tokens; they're filled in when photos are made, so changing the pen name
 * needs no edit here (MED-06 default "© {{OWNER_NAME}} · {{DOMAIN}}").
 */
export const WATERMARK_DEFAULT_TEXT = '© {owner} · {domain}';

export interface SiteSettings {
  siteName: string;
  ownerName: string;
  defaultLicense: License;
  watermarkEnabled: boolean;
  watermarkText: string;
  slideshowSeconds: number;
  contactEnabled: boolean;
  /** Show like counts on the public site (ANL-03, §16: off). */
  likeCountPublic: boolean;
}

/** Defaults that come from configuration (the pen name, D-49). */
export interface SettingDefaults {
  ownerName: string;
}

const Bool = z.enum(['0', '1']);

/** key in the table ↔ field, validator, default. */
const KEYS = {
  siteName: {
    key: 'site_name',
    schema: singleLine(100).pipe(z.string().min(1)),
    fallback: () => 'Collection Gallery',
  },
  ownerName: {
    key: 'owner_name',
    schema: OwnerName,
    fallback: (d: SettingDefaults) => d.ownerName,
  },
  defaultLicense: {
    key: 'default_license',
    schema: z.enum(LICENSES),
    fallback: () => SITE_DEFAULT_LICENSE,
  },
  watermarkEnabled: { key: 'watermark_enabled', schema: Bool, fallback: () => '1' },
  watermarkText: {
    key: 'watermark_text',
    schema: singleLine(100).pipe(z.string().min(1)),
    fallback: () => WATERMARK_DEFAULT_TEXT,
  },
  slideshowSeconds: {
    key: 'slideshow_seconds',
    schema: z.coerce
      .number()
      .int()
      .min(SLIDESHOW_MIN_SECONDS)
      .max(SLIDESHOW_MAX_SECONDS)
      .transform(String),
    fallback: () => '6',
  },
  contactEnabled: { key: 'contact_enabled', schema: Bool, fallback: () => '1' },
  likeCountPublic: { key: 'like_count_public', schema: Bool, fallback: () => '0' },
} as const;

type Field = keyof typeof KEYS;

function readValue(field: Field, raw: string | undefined, defaults: SettingDefaults): string {
  const def = KEYS[field];
  if (raw !== undefined) {
    const parsed = (def.schema as z.ZodType<unknown>).safeParse(raw);
    if (parsed.success) return String(parsed.data);
  }
  return String(def.fallback(defaults));
}

export async function getSettings(
  d1: D1Database,
  defaults: SettingDefaults,
): Promise<SiteSettings> {
  const rows = await drizzle(d1).select().from(settings);
  const raw = new Map(rows.map((r) => [r.key, r.value]));
  const v = (f: Field) => readValue(f, raw.get(KEYS[f].key), defaults);
  return {
    siteName: v('siteName'),
    ownerName: v('ownerName'),
    defaultLicense: v('defaultLicense') as License,
    watermarkEnabled: v('watermarkEnabled') === '1',
    watermarkText: v('watermarkText'),
    slideshowSeconds: Number(v('slideshowSeconds')),
    contactEnabled: v('contactEnabled') === '1',
    likeCountPublic: v('likeCountPublic') === '1',
  };
}

/** What the Settings form sends; any subset. Booleans arrive as true/false. */
export const SettingsPatch = z.strictObject({
  siteName: z.string().optional(),
  ownerName: z.string().optional(),
  defaultLicense: z.string().optional(),
  watermarkEnabled: z.boolean().optional(),
  watermarkText: z.string().optional(),
  slideshowSeconds: z.union([z.number(), z.string()]).optional(),
  contactEnabled: z.boolean().optional(),
  likeCountPublic: z.boolean().optional(),
});

/**
 * Save the given settings. Every value is checked first; if any is invalid,
 * nothing is saved (a Zod error names it). Returns the keys that changed.
 */
export async function updateSettings(
  d1: D1Database,
  input: unknown,
  actor: string,
  now: Date = new Date(),
): Promise<string[]> {
  const patch = SettingsPatch.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  const values: Array<{ key: string; value: string }> = [];
  for (const [field, given] of Object.entries(patch) as Array<[Field, unknown]>) {
    if (given === undefined) continue;
    const def = KEYS[field];
    const raw = typeof given === 'boolean' ? (given ? '1' : '0') : String(given);
    const value = String((def.schema as z.ZodType<unknown>).parse(raw));
    values.push({ key: def.key, value });
  }
  const current = new Map((await db.select().from(settings)).map((r) => [r.key, r.value] as const));
  const changed = values.filter((v) => current.get(v.key) !== v.value);
  if (changed.length === 0) return [];
  await run(db, [
    ...changed.map((v) =>
      db
        .insert(settings)
        .values({ key: v.key, value: v.value, updatedAt: at })
        .onConflictDoUpdate({ target: settings.key, set: { value: v.value, updatedAt: at } }),
    ),
    audit(
      db,
      'settings',
      actor,
      'settings.update',
      'site',
      Object.fromEntries(changed.map((v) => [v.key, v.value])),
      at,
    ),
  ]);
  return changed.map((v) => v.key);
}

/** The watermark text with its tokens filled in (MED-06). */
export function watermarkLine(s: SiteSettings, domain: string): string {
  return s.watermarkText.replaceAll('{owner}', s.ownerName).replaceAll('{domain}', domain);
}
