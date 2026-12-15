/**
 * Zod schemas for admin input (SEC-05). Every admin write goes through one of
 * these before touching the database; the database CHECK constraints repeat the
 * enums as a second line of defence.
 */
import { z } from 'zod';
import { ITEM_KINDS, ITEM_STATUSES, LICENSES, WATERMARK_OVERRIDES } from '../db/schema.ts';
import { SLUG_MAX_LENGTH, SLUG_PATTERN, slugify } from '../slug.ts';

export const TITLE_MAX = 200;
export const DESCRIPTION_MAX = 20_000;
export const TAG_NAME_MAX = 50;
export const MAX_TAGS_PER_ITEM = 50;
export const MAX_CATEGORIES_PER_ITEM = 50;

const isoDateTime = z.iso.datetime({ offset: false });
const isoDate = z.iso.date();
const slug = z.string().max(SLUG_MAX_LENGTH).regex(SLUG_PATTERN);

/**
 * Invisible characters: control characters and Unicode format characters
 * (zero-width spaces, text-direction overrides, soft hyphens), which can make
 * two names look the same, or text display backwards. The zero-width joiner
 * is allowed: emoji sequences such as 👨‍👩‍👧 are built with it.
 */
export function hasInvisible(s: string): boolean {
  return /[\p{Cc}\p{Cf}]/u.test(s.replaceAll('‍', ''));
}

/**
 * A one-line name or title: Unicode-normalized (NFC, so "é" typed two ways is
 * one name), trimmed, runs of spaces squeezed to one, and no invisible
 * characters.
 */
export const singleLine = (max: number) =>
  z
    .string()
    .transform((s) => s.normalize('NFC').replace(/\s+/g, ' ').trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(max)
        .refine(
          (s) => !hasInvisible(s),
          'Contains an invisible character (such as a zero-width space). Retype it, or delete and re-paste it as plain text.',
        ),
    );

/** Fields the owner can set when creating or editing an item. */
const itemFields = {
  title: singleLine(TITLE_MAX),
  description: z.string().max(DESCRIPTION_MAX),
  slug,
  kind: z.enum(ITEM_KINDS),
  postedAt: isoDateTime.nullable(),
  /** D-206: when it was first posted elsewhere (Instagram). Admin-only. */
  originalPostedAt: isoDateTime.nullable(),
  licenseOverride: z.enum(LICENSES).nullable(),
  watermarkOverride: z.enum(WATERMARK_OVERRIDES),
  purchasePriceCents: z.number().int().min(0).max(1_000_000_000_000).nullable(),
  purchaseCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  purchaseDate: isoDate.nullable(),
  openToParting: z.boolean(),
  /** D-87: private notes (admin-only). */
  notes: z.string().max(DESCRIPTION_MAX),
  sourceCaption: z.string().max(10_000).nullable(),
  suggestedTags: z.array(z.string().trim().min(1).max(TAG_NAME_MAX)).max(200).nullable(),
};

export const ItemCreate = z.strictObject({
  ...itemFields,
  description: itemFields.description.default(''),
  slug: slug.optional(),
  kind: itemFields.kind.default('owned'),
  postedAt: itemFields.postedAt.default(null),
  originalPostedAt: itemFields.originalPostedAt.default(null),
  licenseOverride: itemFields.licenseOverride.default(null),
  watermarkOverride: itemFields.watermarkOverride.default('inherit'),
  purchasePriceCents: itemFields.purchasePriceCents.default(null),
  purchaseCurrency: itemFields.purchaseCurrency.default(null),
  purchaseDate: itemFields.purchaseDate.default(null),
  openToParting: itemFields.openToParting.default(false),
  notes: itemFields.notes.default(''),
  sourceCaption: itemFields.sourceCaption.default(null),
  suggestedTags: itemFields.suggestedTags.default(null),
});
export type ItemCreateInput = z.input<typeof ItemCreate>;

/** Every field optional; unknown keys rejected. Status changes use their own call. */
export const ItemUpdate = z.strictObject(itemFields).partial();
export type ItemUpdateInput = z.input<typeof ItemUpdate>;

export const ItemStatus = z.enum(ITEM_STATUSES);

/**
 * What a tag may contain (owner, 2026-11-29: tags are words in languages
 * written with the Latin alphabet): Latin letters with any accents, digits,
 * spaces and `- ' ’ & . / ( ) +`. No `;` (it separates tags in the
 * spreadsheet, D-71), no emoji. It needs at least one letter or digit that
 * makes a web address, so no tag is ever silently dropped for lack of one.
 */
const TAG_CHARS = /^[\p{Script=Latin}\p{M}0-9 '’&./()+-]+$/u;
export const TAG_CHARS_MESSAGE =
  "A tag can contain only letters, digits, spaces and - ' ’ & . / ( ) +, with at least one letter or digit.";

export const TagName = singleLine(TAG_NAME_MAX).refine(
  (s) => TAG_CHARS.test(s) && slugify(s, '') !== '',
  TAG_CHARS_MESSAGE,
);

export const TagNames = z.array(TagName).max(MAX_TAGS_PER_ITEM);

export const IdList = (max: number) => z.array(z.string().min(1).max(32)).max(max);
