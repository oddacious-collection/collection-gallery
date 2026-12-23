/**
 * Drizzle schema (D1 / SQLite): the data model of REQUIREMENTS §4.
 *
 * Conventions: IDs are ULIDs (text); timestamps are UTC ISO-8601 text; money is
 * integer cents plus an ISO 4217 currency; booleans are 0/1 integers. CHECK
 * constraints repeat the Zod enums so the database itself refuses bad values.
 *
 * Visibility rule (INV-1): public code never imports this module directly. It
 * goes through `@cg/core/public`, which selects allowlisted public fields from
 * publicly visible items only (status = public, kind = owned, not trashed).
 * Columns marked ADMIN below must never appear in a public query.
 */
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

// ------------------------------------------------------------------- enums

export const ITEM_KINDS = ['owned', 'wishlist'] as const;
export const ITEM_STATUSES = ['draft', 'public', 'private'] as const;
export const WATERMARK_OVERRIDES = ['inherit', 'on', 'off'] as const;
/** Ordered from least to most restrictive (RGT-02). */
export const LICENSES = ['cc-by', 'cc-by-nc', 'cc-by-nc-sa', 'cc-by-nc-nd', 'arr'] as const;
export const MEDIA_KINDS = ['image', 'video'] as const;
/** What a stored public file is for (MED-05; poster and video arrive in M4). */
export const VARIANT_ROLES = ['image', 'og', 'poster', 'video', 'captions'] as const;
export const FIELD_TYPES = [
  'text',
  'long_text',
  'number',
  'date',
  'bool',
  'select',
  'url',
] as const;
export const FIELD_VISIBILITIES = ['public', 'admin'] as const;
export const PROVENANCE_TYPES = [
  'acquired',
  'gifted',
  'appraised',
  'restored',
  'exhibited',
  'other',
] as const;
/**
 * What `analytics_daily` counts (ANL-01–04, M6 step 3). view and like are per
 * item, with country and region; visit is a page opened from another site,
 * with that site's host; the rest are feature use, site-level (`detail` says
 * which filter or sort).
 */
export const ANALYTICS_METRICS = [
  'view',
  'like',
  'visit',
  'surprise',
  'another_surprise', // counted as surprise since Train 17; kept for the counts from before
  'slideshow', // removed (D-213); kept for the counts from before
  'filter',
  'sort',
  'search',
  'embed',
  'ask_photo',
  'photo_request',
] as const;
export const SECURITY_EVENT_KINDS = ['contact', 'search', 'shuffle', 'like'] as const;

const inList = (column: AnySQLiteColumn, values: readonly string[]) =>
  sql`${column} IN (${sql.join(
    values.map((v) => sql.raw(`'${v.replace(/'/g, "''")}'`)),
    sql`, `,
  )})`;

// ------------------------------------------------------------------- items (§4.1)

export const items = sqliteTable(
  'items',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(), // PUBLIC
    kind: text('kind', { enum: ITEM_KINDS }).notNull().default('owned'), // ADMIN
    status: text('status', { enum: ITEM_STATUSES }).notNull().default('draft'), // ADMIN
    title: text('title').notNull(), // PUBLIC
    description: text('description').notNull().default(''), // PUBLIC (restricted Markdown)
    // PUBLIC; set on first publish on this site (D-206: never an imported date)
    postedAt: text('posted_at'),
    /**
     * D-206: when the item was first posted elsewhere (an Instagram post's
     * date), kept from the import; editable, NULL for hand-made items. ADMIN:
     * public code may read only its year (`substr(…, 1, 4)`), for the credit
     * line's © year, never the full date.
     */
    originalPostedAt: text('original_posted_at'),
    licenseOverride: text('license_override', { enum: LICENSES }), // PUBLIC (effective license)
    watermarkOverride: text('watermark_override', { enum: WATERMARK_OVERRIDES })
      .notNull()
      .default('inherit'), // ADMIN
    purchasePriceCents: integer('purchase_price_cents'), // ADMIN
    purchaseCurrency: text('purchase_currency'), // ADMIN
    purchaseDate: text('purchase_date'), // ADMIN
    openToParting: integer('open_to_parting', { mode: 'boolean' }).notNull().default(false), // ADMIN
    /** D-87: the owner's private notes. ADMIN. */
    notes: text('notes').notNull().default(''),
    /** D-42: the imported caption exactly as posted. ADMIN. */
    sourceCaption: text('source_caption'),
    /** D-42: JSON array of hashtag words offered as one-click tags. ADMIN. */
    suggestedTags: text('suggested_tags'),
    /**
     * D-70: where an imported item came from, e.g. `ig:<post timestamp>:<SHA-256
     * of its first file as stored in the export>`. Re-running an import skips
     * items it already made (IMP-03). NULL for items made by hand. ADMIN.
     */
    importKey: text('import_key'),
    /**
     * D-70: the import plan's review flags for an imported draft (JSON: action,
     * title confidence, note, duplicate group, mentions removed). Shown in the
     * review queue; never public. ADMIN.
     */
    importReview: text('import_review'),
    createdAt: text('created_at').notNull(), // ADMIN
    updatedAt: text('updated_at').notNull(), // ADMIN
    deletedAt: text('deleted_at'), // ADMIN; set = in trash
  },
  (t) => [
    uniqueIndex('items_slug_unique').on(t.slug),
    uniqueIndex('items_import_key_unique').on(t.importKey),
    index('items_visibility_idx').on(t.status, t.kind, t.deletedAt, t.postedAt),
    index('items_deleted_idx').on(t.deletedAt),
    check('items_kind_check', inList(t.kind, ITEM_KINDS)),
    check('items_status_check', inList(t.status, ITEM_STATUSES)),
    check('items_watermark_check', inList(t.watermarkOverride, WATERMARK_OVERRIDES)),
    check(
      'items_license_check',
      sql`${t.licenseOverride} IS NULL OR ${inList(t.licenseOverride, LICENSES)}`,
    ),
    check(
      'items_price_check',
      sql`${t.purchasePriceCents} IS NULL OR ${t.purchasePriceCents} >= 0`,
    ),
    check(
      'items_currency_check',
      sql`${t.purchaseCurrency} IS NULL OR length(${t.purchaseCurrency}) = 3`,
    ),
    // A wishlist item can never be public (§4.1).
    check(
      'items_wishlist_not_public',
      sql`NOT (${t.kind} = 'wishlist' AND ${t.status} = 'public')`,
    ),
  ],
);

export const slugRedirects = sqliteTable('slug_redirects', {
  oldSlug: text('old_slug').primaryKey(),
  itemId: text('item_id')
    .notNull()
    .references(() => items.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
});

// ------------------------------------------------------------------- media (§4.2)

export const media = sqliteTable(
  'media',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    isCover: integer('is_cover', { mode: 'boolean' }).notNull().default(false),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    /** Key in media-private (MED-04): the metadata-free master (D-43). ADMIN. */
    originalKey: text('original_key').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    durationS: real('duration_s'),
    /**
     * Videos: the poster frame's time in the master, in seconds (D-100), so the
     * poster can be made again from a clean frame. Null for videos from before
     * it was recorded: the importer's rule then applies (1 s, or half of a
     * shorter clip). ADMIN.
     */
    posterTimeS: real('poster_time_s'),
    hasAudio: integer('has_audio', { mode: 'boolean' }).notNull().default(false),
    captionsKey: text('captions_key'), // media-private (MED-12, M4)
    // The captions file this one replaced or removed, kept to download or restore (INV-2, Train 5).
    previousCaptionsKey: text('previous_captions_key'), // media-private
    altText: text('alt_text').notNull().default(''), // PUBLIC
    /** SHA-256 of the master, for import de-duplication (IMP-03). ADMIN. */
    contentHash: text('content_hash'),
    /**
     * D-70: SHA-256 of the file this media came from, as stored in an import
     * (the master is re-encoded, so it differs). A resumed import skips files
     * it already added. ADMIN.
     */
    sourceHash: text('source_hash'),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (t) => [
    uniqueIndex('media_original_key_unique').on(t.originalKey),
    index('media_item_idx').on(t.itemId, t.position),
    index('media_hash_idx').on(t.contentHash),
    index('media_source_hash_idx').on(t.itemId, t.sourceHash),
    check('media_kind_check', inList(t.kind, MEDIA_KINDS)),
    check('media_dimensions_check', sql`${t.width} > 0 AND ${t.height} > 0`),
  ],
);

/**
 * Public files derived from a media item (MED-05), one row per stored object
 * in media-public. Kept as a table rather than JSON so serving a file is one
 * indexed lookup from its key to the parent item's visibility (MED-10).
 */
export const mediaVariants = sqliteTable(
  'media_variants',
  {
    key: text('key').primaryKey(), // ≥128-bit random, never reused (MED-13)
    mediaId: text('media_id')
      .notNull()
      .references(() => media.id, { onDelete: 'cascade' }),
    role: text('role', { enum: VARIANT_ROLES }).notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    format: text('format').notNull(), // MIME type, e.g. image/webp
    bytes: integer('bytes').notNull(),
    watermarked: integer('watermarked', { mode: 'boolean' }).notNull().default(false),
    /** The watermark text drawn into this file (MED-06, D-100); null = none. */
    watermarkText: text('watermark_text'),
  },
  (t) => [
    index('media_variants_media_idx').on(t.mediaId),
    check('media_variants_role_check', inList(t.role, VARIANT_ROLES)),
  ],
);

/**
 * A photo upload in progress (D-46). Created when the browser announces a
 * photo; each file is verified and stored as it arrives; finalize turns the
 * upload into a `media` row and deletes this one. Uploads never finalized are
 * removed, with their files, after 24 hours. ADMIN.
 */
export const mediaUploads = sqliteTable(
  'media_uploads',
  {
    id: text('id').primaryKey(), // random key, never reused
    /** The item the photo is for; NULL for an upload into the photo inbox (D-55). */
    itemId: text('item_id').references(() => items.id, { onDelete: 'cascade' }),
    /** JSON: the planned files, each with its storage key (see admin/media.ts). */
    parts: text('parts').notNull(),
    /** Set for a re-make (D-100): the media whose public files this upload replaces. */
    replacesMediaId: text('replaces_media_id').references(() => media.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('media_uploads_created_idx').on(t.createdAt)],
);

/**
 * One stored chunk of a video file in a multipart upload (D-60): R2 needs
 * every part's ETag to complete the file. Chunk 0 (the header) is recorded
 * only after it passed the MP4 check. Removed with its upload. ADMIN.
 */
export const mediaUploadChunks = sqliteTable(
  'media_upload_chunks',
  {
    uploadId: text('upload_id')
      .notNull()
      .references(() => mediaUploads.id, { onDelete: 'cascade' }),
    part: text('part').notNull(),
    n: integer('n').notNull(),
    etag: text('etag').notNull(),
    bytes: integer('bytes').notNull(),
  },
  (t) => [primaryKey({ columns: [t.uploadId, t.part, t.n] })],
);

/**
 * The photo inbox (D-55): photos uploaded without an item, waiting to be
 * assigned. Kept apart from `media` on purpose: public queries only ever
 * read `media`/`media_variants`, so an inbox photo can't reach the public
 * site. Assigning a photo moves it into `media` (same storage keys) and
 * deletes the row here. Removing is soft (30-day restore). ADMIN.
 */
export const inboxPhotos = sqliteTable(
  'inbox_photos',
  {
    id: text('id').primaryKey(), // ULID
    /** JSON: the stored files (same shape as media_uploads.parts). */
    parts: text('parts').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    /** SHA-256 of the master (IMP-03). */
    contentHash: text('content_hash'),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (t) => [
    index('inbox_photos_created_idx').on(t.createdAt),
    check('inbox_photos_dimensions_check', sql`${t.width} > 0 AND ${t.height} > 0`),
  ],
);

// ------------------------------------------------------------------- categories (§4.3)

export const categories = sqliteTable(
  'categories',
  {
    id: text('id').primaryKey(),
    parentId: text('parent_id').references((): AnySQLiteColumn => categories.id, {
      onDelete: 'restrict',
    }),
    name: text('name').notNull(),
    /** Globally unique, so a category's URL survives moving it in the tree. */
    slug: text('slug').notNull(),
    description: text('description').notNull().default(''),
    position: integer('position').notNull().default(0),
    coverMediaId: text('cover_media_id').references(() => media.id, { onDelete: 'set null' }),
    defaultLicense: text('default_license', { enum: LICENSES }),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('categories_slug_unique').on(t.slug),
    index('categories_parent_idx').on(t.parentId, t.position),
    check(
      'categories_license_check',
      sql`${t.defaultLicense} IS NULL OR ${inList(t.defaultLicense, LICENSES)}`,
    ),
    check('categories_not_own_parent', sql`${t.parentId} IS NULL OR ${t.parentId} <> ${t.id}`),
  ],
);

/** Closure table (CNT-03): every ancestor/descendant pair, including self at depth 0. */
export const categoryClosure = sqliteTable(
  'category_closure',
  {
    ancestorId: text('ancestor_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'cascade' }),
    descendantId: text('descendant_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'cascade' }),
    depth: integer('depth').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ancestorId, t.descendantId] }),
    index('category_closure_descendant_idx').on(t.descendantId),
  ],
);

export const itemCategories = sqliteTable(
  'item_categories',
  {
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    // ADM-06: a category with items can't be deleted until they're reassigned.
    categoryId: text('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.categoryId] }),
    index('item_categories_category_idx').on(t.categoryId),
  ],
);

// ------------------------------------------------------------------- tags (§4.6)

export const tags = sqliteTable(
  'tags',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    createdAt: text('created_at').notNull(),
    /** D-84: set = in the trash (30 days); its item links are kept for a restore. */
    deletedAt: text('deleted_at'),
  },
  (t) => [uniqueIndex('tags_slug_unique').on(t.slug)],
);

/** D-84: a renamed or merged tag's old address, pointing at the tag that replaced it. */
export const tagRedirects = sqliteTable('tag_redirects', {
  oldSlug: text('old_slug').primaryKey(),
  tagId: text('tag_id')
    .notNull()
    .references(() => tags.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
});

export const itemTags = sqliteTable(
  'item_tags',
  {
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.tagId] }), index('item_tags_tag_idx').on(t.tagId)],
);

/**
 * Hashtag rules for imported drafts (D-62): the owner maps a hashtag once, to a
 * category, a tag or both, and it applies to every imported draft whose
 * original caption has it. An explicit owner choice, so D-42's "no automatic
 * tags" stands. Kept so a later import can apply the same rules. ADMIN.
 */
export const hashtagRules = sqliteTable(
  'hashtag_rules',
  {
    /** Lower case, without the '#'. */
    hashtag: text('hashtag').primaryKey(),
    categoryId: text('category_id').references(() => categories.id, { onDelete: 'cascade' }),
    /** A tag by name: created when the rule is first applied if it doesn't exist. */
    tagName: text('tag_name'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    index('hashtag_rules_category_idx').on(t.categoryId),
    check(
      'hashtag_rules_target_check',
      sql`${t.categoryId} IS NOT NULL OR ${t.tagName} IS NOT NULL`,
    ),
    check(
      'hashtag_rules_hashtag_check',
      sql`${t.hashtag} = lower(${t.hashtag}) AND length(${t.hashtag}) BETWEEN 1 AND 100`,
    ),
  ],
);

/**
 * "Needs fixing" marks (Train 1, admin browsing): the owner's to-do list of
 * items to come back to, each with a short private note. A separate table,
 * not columns on `items`, so no public query can ever pick the note up
 * (INV-1). Not content: no revision history; a mark is removed when fixed.
 * A trashed item keeps its mark; a purge removes it (cascade). ADMIN.
 */
export const FIX_NOTE_MAX = 500;
export const itemFixMarks = sqliteTable(
  'item_fix_marks',
  {
    itemId: text('item_id')
      .primaryKey()
      .references(() => items.id, { onDelete: 'cascade' }),
    note: text('note').notNull().default(''),
    markedAt: text('marked_at').notNull(),
  },
  (t) => [
    check('item_fix_marks_note_check', sql`length(${t.note}) <= ${sql.raw(String(FIX_NOTE_MAX))}`),
  ],
);

// ------------------------------------------------------------------- custom fields (§4.4)

/**
 * D-79: a field is defined once and categories pick it (`category_fields`).
 * `key` is its stable name in addresses (public filters) and the spreadsheet.
 * D-78: a field that holds values is never deleted, only retired; the
 * database enforces it (values RESTRICT the delete).
 */
export const fieldDefinitions = sqliteTable(
  'field_definitions',
  {
    id: text('id').primaryKey(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    type: text('type', { enum: FIELD_TYPES }).notNull(),
    options: text('options'), // JSON array of choices for `select`
    visibility: text('visibility', { enum: FIELD_VISIBILITIES }).notNull().default('admin'),
    /** D-79: several values (text fields only), e.g. a book's authors. */
    multiple: integer('multiple', { mode: 'boolean' }).notNull().default(false),
    /** D-78: retired fields keep their values and are never shown publicly. */
    retiredAt: text('retired_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('field_definitions_key_unique').on(t.key),
    check('field_definitions_type_check', inList(t.type, FIELD_TYPES)),
    check('field_definitions_visibility_check', inList(t.visibility, FIELD_VISIBILITIES)),
    check('field_definitions_multiple_check', sql`${t.multiple} = 0 OR ${t.type} = 'text'`),
  ],
);

/** D-79: the fields a category picks, in its order; subcategories inherit them (CNT-04). */
export const categoryFields = sqliteTable(
  'category_fields',
  {
    categoryId: text('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'cascade' }),
    fieldId: text('field_id')
      .notNull()
      .references(() => fieldDefinitions.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.categoryId, t.fieldId] }),
    index('category_fields_field_idx').on(t.fieldId),
  ],
);

/**
 * Tags a category suggests for its items and its subcategories' items
 * (D-91): one-click buttons in the item editor, never applied on their own.
 * Stored by name like hashtag rules, so a suggestion needs no tag row until
 * it is first used; renames and combines update it. Admin-only.
 */
export const categoryTagSuggestions = sqliteTable(
  'category_tag_suggestions',
  {
    categoryId: text('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'cascade' }),
    tagName: text('tag_name').notNull(),
    position: integer('position').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.categoryId, t.tagName] })],
);

/**
 * The tag guide (Suggest tags, Train 1): the tags the AI may suggest, each
 * with a one-line meaning. Stored by name like category suggestions, so an
 * entry needs no tag until an item uses it. Tag renames and combines update
 * it; a trashed tag's entry is hidden; deleting a tag for good removes it
 * (tags.ts). ADMIN.
 */
export const TAG_GUIDE_GROUPS = ['kind', 'flavour', 'theme', 'class'] as const;
export const TAG_GUIDE_MEANING_MAX = 200;

export const tagGuide = sqliteTable(
  'tag_guide',
  {
    name: text('name').primaryKey(),
    grp: text('grp', { enum: TAG_GUIDE_GROUPS }).notNull(),
    meaning: text('meaning').notNull().default(''),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    check('tag_guide_grp_check', inList(t.grp, TAG_GUIDE_GROUPS)),
    check(
      'tag_guide_meaning_check',
      sql`length(${t.meaning}) <= ${sql.raw(String(TAG_GUIDE_MEANING_MAX))}`,
    ),
  ],
);

/**
 * Suggest tags' daily cap: one row per UTC day, counting calls to the AI
 * model (counted before the call, so a failed call still counts). ADMIN.
 */
export const aiUsage = sqliteTable('ai_usage', {
  day: text('day').primaryKey(),
  count: integer('count').notNull().default(0),
});

/**
 * One row per value; a single-value field uses position 0 only. Values are
 * stored as text in a canonical form: numbers as plain decimals, dates as
 * YYYY, YYYY-MM or YYYY-MM-DD, yes/no as 1 or 0.
 */
export const itemFieldValues = sqliteTable(
  'item_field_values',
  {
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    fieldId: text('field_id')
      .notNull()
      .references(() => fieldDefinitions.id, { onDelete: 'restrict' }),
    position: integer('position').notNull().default(0),
    value: text('value').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.fieldId, t.position] }),
    index('item_field_values_field_idx').on(t.fieldId, t.value),
  ],
);

// ------------------------------------------------------------------- collector records (§4.5, ADMIN)

export const valuations = sqliteTable(
  'valuations',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    valueCents: integer('value_cents').notNull(),
    currency: text('currency').notNull().default('USD'),
    source: text('source').notNull().default(''),
    note: text('note').notNull().default(''),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    index('valuations_item_idx').on(t.itemId, t.date),
    check('valuations_value_check', sql`${t.valueCents} >= 0`),
    check('valuations_currency_check', sql`length(${t.currency}) = 3`),
  ],
);

export const provenanceEvents = sqliteTable(
  'provenance_events',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    type: text('type', { enum: PROVENANCE_TYPES }).notNull(),
    counterparty: text('counterparty').notNull().default(''),
    description: text('description').notNull().default(''),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    index('provenance_events_item_idx').on(t.itemId, t.date),
    check('provenance_events_type_check', inList(t.type, PROVENANCE_TYPES)),
  ],
);

export const documents = sqliteTable(
  'documents',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    provenanceEventId: text('provenance_event_id').references(() => provenanceEvents.id, {
      onDelete: 'set null',
    }),
    key: text('key').notNull(), // media-private, served as attachment only (ABU-04)
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (t) => [uniqueIndex('documents_key_unique').on(t.key), index('documents_item_idx').on(t.itemId)],
);

export const permissionGrants = sqliteTable(
  'permission_grants',
  {
    id: text('id').primaryKey(),
    requesterName: text('requester_name').notNull(),
    requesterEmail: text('requester_email').notNull(),
    itemId: text('item_id').references(() => items.id, { onDelete: 'set null' }),
    mediaId: text('media_id').references(() => media.id, { onDelete: 'set null' }),
    intendedUse: text('intended_use').notNull().default(''),
    creditLine: text('credit_line').notNull().default(''),
    grantedOn: text('granted_on').notNull(),
    terms: text('terms').notNull().default(''),
    notes: text('notes').notNull().default(''),
    createdAt: text('created_at').notNull(),
    /** M6 (ADM-17, D-106): where the photos will appear (kept with the grant). */
    whereUsed: text('where_used').notNull().default(''),
    /** The item's title when granted, so the record still reads if the item goes. */
    itemTitle: text('item_title').notNull().default(''),
    /** D-99: permission can be withdrawn; the grant stays, marked, with a note. */
    withdrawnOn: text('withdrawn_on'),
    withdrawnNote: text('withdrawn_note').notNull().default(''),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (t) => [index('permission_grants_item_idx').on(t.itemId)],
);

/**
 * The photos (or videos) a grant covers (M6, ADM-17; requests can name
 * several since D-102), with the number the requester saw. A photo deleted
 * for good leaves its number (media_id becomes null), so the grant still
 * says what was granted.
 */
export const permissionGrantMedia = sqliteTable(
  'permission_grant_media',
  {
    id: text('id').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => permissionGrants.id, { onDelete: 'cascade' }),
    mediaId: text('media_id').references(() => media.id, { onDelete: 'set null' }),
    photoNo: integer('photo_no').notNull(),
  },
  (t) => [
    index('permission_grant_media_grant_idx').on(t.grantId),
    index('permission_grant_media_media_idx').on(t.mediaId),
  ],
);

/** Inbound contact-form submissions (§5.7, M5). Auto-deleted after 180 days unless linked. */
export const permissionRequests = sqliteTable(
  'permission_requests',
  {
    id: text('id').primaryKey(),
    receivedAt: text('received_at').notNull(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    /** What the visitor chose (D-102): a general message, or asking to use photos. */
    about: text('about', { enum: ['message', 'photo'] })
      .notNull()
      .default('message'),
    itemId: text('item_id').references(() => items.id, { onDelete: 'set null' }),
    intendedUse: text('intended_use').notNull().default(''),
    whereUsed: text('where_used').notNull().default(''),
    creditLine: text('credit_line').notNull().default(''),
    message: text('message').notNull().default(''),
    grantId: text('grant_id').references(() => permissionGrants.id, { onDelete: 'set null' }),
    /**
     * The newest message either way in the conversation (D-96, M6 step 8):
     * the 180-day clean-up counts from here, so an ongoing conversation
     * isn't deleted under the owner.
     */
    lastActivityAt: text('last_activity_at').notNull().default(''),
    /** Set when the owner closes the conversation: its reply addresses stop working. */
    closedAt: text('closed_at'),
  },
  (t) => [
    index('permission_requests_received_idx').on(t.receivedAt),
    index('permission_requests_activity_idx').on(t.lastActivityAt),
    check('permission_requests_about_check', sql`${t.about} IN ('message', 'photo')`),
  ],
);

/**
 * The exact photos (or videos) a permission request is about (D-102), with
 * the number the visitor saw ("photo 2"). Removed with the request, or when
 * the photo itself is finally deleted.
 */
export const permissionRequestMedia = sqliteTable(
  'permission_request_media',
  {
    requestId: text('request_id')
      .notNull()
      .references(() => permissionRequests.id, { onDelete: 'cascade' }),
    mediaId: text('media_id')
      .notNull()
      .references(() => media.id, { onDelete: 'cascade' }),
    photoNo: integer('photo_no').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.requestId, t.mediaId] }),
    index('permission_request_media_media_idx').on(t.mediaId),
  ],
);

/**
 * The conversation after a contact message (D-96, M6 step 8): the owner's
 * replies, sent from the site's address, and the visitor's answers, filed by
 * the mail Worker. Admin-only. Each reply the owner sends carries its own
 * reply address `reply+<token>@`; only a SHA-256 of the token is stored, so
 * the database alone can't be used to write into a conversation. Deleted
 * with its message.
 */
export const messageReplies = sqliteTable(
  'message_replies',
  {
    id: text('id').primaryKey(),
    requestId: text('request_id')
      .notNull()
      .references(() => permissionRequests.id, { onDelete: 'cascade' }),
    direction: text('direction', { enum: ['out', 'in'] }).notNull(),
    at: text('at').notNull(),
    /** Plain text only: the owner's words, or the visitor's email as text. */
    body: text('body').notNull(),
    /** Outgoing: SHA-256 (hex) of this reply's address token. */
    tokenHash: text('token_hash'),
    /** Incoming: the email's Message-ID, so the next reply threads under it. */
    messageId: text('message_id').notNull().default(''),
    /** Incoming: how many attachments were dropped. */
    droppedAttachments: integer('dropped_attachments').notNull().default(0),
    /**
     * Incoming: whether Cloudflare vouched for the sender (D-124: DMARC pass,
     * or DKIM by the visitor's domain). Null when never checked (outgoing,
     * or answers filed before the check existed).
     */
    senderVerified: integer('sender_verified', { mode: 'boolean' }),
  },
  (t) => [
    index('message_replies_request_idx').on(t.requestId, t.at),
    uniqueIndex('message_replies_token_idx').on(t.tokenHash),
    check('message_replies_direction_check', sql`${t.direction} IN ('out', 'in')`),
  ],
);

/**
 * Security events (D-98's 12-month tier; the contact form's part brought
 * forward by D-103): who tried what, and what happened. Holds IP addresses,
 * so it is admin-only, never shown publicly, never joined to analytics,
 * left out of the off-site backups (backup/export.ts) and deleted after
 * SECURITY_RETENTION_DAYS by the daily job.
 *
 * `visitor` is who the rate limits count: the IP address, or an IPv6
 * address's /64 network. The contact back-off reads its counts from the
 * `sent` and `lifted` events here: there is no second store of visitors.
 */
export const securityEvents = sqliteTable(
  'security_events',
  {
    id: text('id').primaryKey(),
    at: text('at').notNull(),
    /** contact: the contact form (D-103); search, shuffle, like: the escalating limits (D-105). */
    kind: text('kind', { enum: SECURITY_EVENT_KINDS }).notNull(),
    /** sent: accepted; refused: turned away (see reason); lifted: the owner lifted a limit. */
    result: text('result', { enum: ['sent', 'refused', 'lifted'] }).notNull(),
    /** For refusals: wait, burst, robot, trap, too_fast, expired, daily; tier1–tier3 for the escalating limits. For sent: emailed or not_emailed. */
    reason: text('reason').notNull().default(''),
    /** For a wait or a block: when it ends. */
    until: text('until'),
    visitor: text('visitor').notNull(),
    ip: text('ip').notNull(),
    country: text('country').notNull().default(''),
    asn: integer('asn'),
    asOrg: text('as_org').notNull().default(''),
    userAgent: text('user_agent').notNull().default(''),
    rayId: text('ray_id').notNull().default(''),
    /** What the visitor typed (for "who"); empty when the form couldn't be read. */
    name: text('name').notNull().default(''),
    email: text('email').notNull().default(''),
    /** The message it became, while that message exists. */
    requestId: text('request_id').references(() => permissionRequests.id, {
      onDelete: 'set null',
    }),
    /** Who did it, for owner actions (lifted). */
    actor: text('actor').notNull().default(''),
  },
  (t) => [
    index('security_events_at_idx').on(t.at),
    index('security_events_visitor_idx').on(t.kind, t.visitor, t.at),
    check('security_events_kind_check', inList(t.kind, SECURITY_EVENT_KINDS)),
    check('security_events_result_check', sql`${t.result} IN ('sent', 'refused', 'lifted')`),
  ],
);

// ------------------------------------------------------------------- system (§4.6)

export const itemRevisions = sqliteTable(
  'item_revisions',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    snapshot: text('snapshot').notNull(), // JSON (see admin/revisions.ts)
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('item_revisions_item_idx').on(t.itemId, t.createdAt)],
);

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    at: text('at').notNull(),
    actorEmail: text('actor_email').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    details: text('details').notNull().default('{}'), // JSON
  },
  (t) => [
    index('audit_log_at_idx').on(t.at),
    index('audit_log_target_idx').on(t.targetType, t.targetId),
  ],
);

/**
 * Daily aggregates (ANL-01..04, M6). `item_id` '' = site-level. No IPs and no
 * visitor identifiers, ever: only counts by day, item, metric, country,
 * region and referring host. Kept indefinitely, in backups.
 */
export const analyticsDaily = sqliteTable(
  'analytics_daily',
  {
    date: text('date').notNull(),
    itemId: text('item_id').notNull().default(''),
    metric: text('metric', { enum: ANALYTICS_METRICS }).notNull(),
    /** Which filter (category, tag, date, field) or sort; '' otherwise. */
    detail: text('detail').notNull().default(''),
    country: text('country').notNull().default(''),
    region: text('region').notNull().default(''),
    referrerHost: text('referrer_host').notNull().default(''),
    count: integer('count').notNull().default(0),
  },
  (t) => [
    primaryKey({
      columns: [t.date, t.itemId, t.metric, t.detail, t.country, t.region, t.referrerHost],
    }),
    index('analytics_daily_metric_idx').on(t.metric, t.date),
    check('analytics_daily_metric_check', inList(t.metric, ANALYTICS_METRICS)),
  ],
);

/**
 * Searches that found nothing, per day (D-106): words visitors typed, so
 * admin-only, capped per day, deleted after 90 days, never exported.
 */
export const searchMisses = sqliteTable(
  'search_misses',
  {
    date: text('date').notNull(),
    term: text('term').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.date, t.term] })],
);

/**
 * The day's random like secret (ANL-03, M6 step 4): made on the day's first
 * like, deleted with its hashes after 48 h. Never exported or backed up, so
 * old hashes can never be tested against addresses (public/likes.ts).
 */
export const likeSecrets = sqliteTable('like_secrets', {
  date: text('date').primaryKey(),
  /** 32 random bytes, base64. */
  secret: text('secret').notNull(),
});

/** Like de-duplication (ANL-03, M6): daily-rotated HMACs only, purged after 48 h, never exported. */
export const likeDedupe = sqliteTable(
  'like_dedupe',
  {
    date: text('date').notNull(),
    itemId: text('item_id').notNull(),
    hash: text('hash').notNull(),
  },
  (t) => [primaryKey({ columns: [t.date, t.itemId, t.hash] })],
);

/**
 * The site's own pages (PUB-12): About, Using my photos, Privacy. A row holds
 * the owner's text; no row means the default text (public/page-defaults.ts).
 * Public by nature: the owner writes it to be shown.
 */
export const sitePages = sqliteTable('site_pages', {
  slug: text('slug').primaryKey(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * The public change counter (Train 8, rec. 2): one row whose `version` moves
 * forward whenever anything a public page shows changes. SQLite triggers
 * (hand-written in migration 0026, not generated by Drizzle) bump it on every
 * table the public data-access layer reads, so it moves whatever code path
 * writes. The public Worker keys its cached copies by it
 * (public/public-version.ts). Each bump sets `max(version + 1, now in ms)`,
 * so after a database restore the next bump is still a number never used
 * before (docs/runbooks/restore-db.md).
 */
export const publicVersion = sqliteTable(
  'public_version',
  {
    id: integer('id').primaryKey(),
    version: integer('version').notNull(),
  },
  (t) => [check('public_version_one_row', sql`${t.id} = 1`)],
);

// ------------------------------------------------------------------- search engines (Train 18, D-219)

/**
 * What each public page showed when last looked at (admin/search-engines.ts):
 * one row per public address, made only from what the public layer returns, so
 * a hidden item never gets one. The sitemap reads `changed_at` for the
 * pages it lists; the rest is ADMIN.
 */
export const publicPages = sqliteTable('public_pages', {
  /** The address path, such as `/item/<slug>`. */
  path: text('path').primaryKey(),
  /** A digest of what a visitor sees there (with the digest's version). ADMIN. */
  fingerprint: text('fingerprint').notNull(),
  /** PUBLIC (sitemap): when that last changed; NULL while no change has been seen. */
  changedAt: text('changed_at'),
  /** Search engines still have to be told of this address (IndexNow). ADMIN. */
  pending: integer('pending', { mode: 'boolean' }).notNull().default(false),
  /** No longer public: kept only until search engines are told. ADMIN. */
  gone: integer('gone', { mode: 'boolean' }).notNull().default(false),
});

/** One row: where the hourly look and the telling have got to. ADMIN. */
export const searchEngineState = sqliteTable(
  'search_engine_state',
  {
    id: integer('id').primaryKey(),
    /** The public change counter's value at the last look; NULL before the first. */
    seenVersion: text('seen_version'),
    /** The last time IndexNow was told something, how many addresses, and its answer. */
    toldAt: text('told_at'),
    toldCount: integer('told_count'),
    /** `ok`, or why the last attempt failed. */
    lastResult: text('last_result'),
    /** When every page was last sent at once. */
    allToldAt: text('all_told_at'),
  },
  (t) => [check('search_engine_state_one_row', sql`${t.id} = 1`)],
);

// ------------------------------------------------------------------- the posting queue (Train 19, D-222)

/** Why an item is out of the line until the owner looks at it (admin/post-queue.ts). */
export const QUEUE_SKIP_REASONS = [
  'needs_category',
  'needs_media',
  'wishlist',
  'in_trash',
  'changed',
  'error',
] as const;
export const QUEUE_MAX_PER_DAY = 10;

/**
 * Drafts the owner approved for posting, in order. Being here changes nothing
 * about the item: it stays a draft until the moment it is posted (INV-1), and
 * no public code reads these tables. ADMIN.
 *
 * Two hand-written triggers (migration 0030; Drizzle doesn't model triggers)
 * keep the approval honest whatever code path writes:
 * - `post_queue_not_a_draft`: an item that stops being an owned draft outside
 *   the trash (posted, made private, trashed, moved to the wishlist) leaves;
 * - `post_queue_changed_by_other`: an audit entry about the item or its photos
 *   by anyone but the approver takes it out of the line (`skipped_at` set,
 *   reason `changed`) until the owner approves it again. It rests on every
 *   change writing its audit entry in the same transaction (SEC-13).
 */
export const postQueue = sqliteTable(
  'post_queue',
  {
    itemId: text('item_id')
      .primaryKey()
      .references(() => items.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    approvedBy: text('approved_by').notNull(),
    approvedAt: text('approved_at').notNull(),
    /** Set = out of the line, with the reason, until approved again or removed. */
    skippedAt: text('skipped_at'),
    skipReason: text('skip_reason', { enum: QUEUE_SKIP_REASONS }),
    /** For `changed`: who changed it (the audit log's actor). */
    skippedBy: text('skipped_by'),
  },
  (t) => [
    index('post_queue_order_idx').on(t.position, t.itemId),
    check(
      'post_queue_reason_check',
      sql`(${t.skippedAt} IS NULL) = (${t.skipReason} IS NULL)
        AND (${t.skipReason} IS NULL OR ${inList(t.skipReason, QUEUE_SKIP_REASONS)})`,
    ),
  ],
);

/**
 * What the queue has posted: one row per post, numbered within its day (the
 * owner's timezone). The primary key is the daily limit's lock: a post and its
 * row are one transaction, so two runs at once can't both take the same place.
 * No link to `items`: deleting an item for good must not free its place. ADMIN.
 */
export const postQueuePosts = sqliteTable(
  'post_queue_posts',
  {
    /** YYYY-MM-DD in the timezone set when it was posted. */
    day: text('day').notNull(),
    slot: integer('slot').notNull(),
    itemId: text('item_id').notNull(),
    postedAt: text('posted_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.day, t.slot] }),
    index('post_queue_posts_at_idx').on(t.postedAt),
  ],
);

/** One row, made when the owner first saves a schedule; until then nothing is posted. ADMIN. */
export const postQueueState = sqliteTable(
  'post_queue_state',
  {
    id: integer('id').primaryKey(),
    paused: integer('paused', { mode: 'boolean' }).notNull().default(false),
    perDay: integer('per_day').notNull(),
    /** 0 to 23, in `timezone`: posts go out at the first hourly run from then on. */
    hour: integer('hour').notNull(),
    /** An IANA name, such as Europe/Berlin. */
    timezone: text('timezone').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    check('post_queue_state_one_row', sql`${t.id} = 1`),
    check(
      'post_queue_state_per_day_check',
      sql`${t.perDay} BETWEEN 1 AND ${sql.raw(String(QUEUE_MAX_PER_DAY))}`,
    ),
    check('post_queue_state_hour_check', sql`${t.hour} BETWEEN 0 AND 23`),
  ],
);
