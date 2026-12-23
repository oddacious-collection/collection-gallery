-- Privacy-leak suite (TST-02): sentinel data.
--
-- Idempotent (fixed IDs, INSERT OR IGNORE), so it is safe to apply on every
-- run, locally (CI deploy gate) and on staging (post-deploy crawl, D-24).
-- Every ADMIN value below is a unique, greppable marker that must never
-- appear on any public surface. IDs are valid ULIDs starting 01SENT; private
-- storage keys start 0sentkey (no files exist for them: they must 404).
--
-- Visible on staging: one public item "Leak test public item" in the public
-- category "Leak test", and a few clearly named hidden items in the admin.

-- ------------------------------------------------------------------ categories
INSERT OR IGNORE INTO categories (id, parent_id, name, slug, description, position, created_at, updated_at) VALUES
  ('01SENTC0000000000000000001', NULL, 'Leak test', 'leak-test',
   'Automated privacy test (TST-02). Safe to ignore.', 999, '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z'),
  ('01SENTC0000000000000000002', NULL, 'SENTINEL-SQL-HIDDEN-CATEGORY', 'sentinel-sql-hidden-category',
   'SENTINEL-SQL-HIDDEN-CATEGORY-DESCRIPTION', 1000, '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO category_closure (ancestor_id, descendant_id, depth) VALUES
  ('01SENTC0000000000000000001', '01SENTC0000000000000000001', 0),
  ('01SENTC0000000000000000002', '01SENTC0000000000000000002', 0);

-- Train 2 (discovery steps 2-3): two subcategories of the PUBLIC "Leak test".
-- "Leak test sub" holds the public item and the private one (which has a
-- photo): its tile and cover must never show the private photo. The hidden
-- subcategory holds only hidden items (draft, trashed): no tile, no page.
INSERT OR IGNORE INTO categories (id, parent_id, name, slug, description, position, created_at, updated_at) VALUES
  ('01SENTC0000000000000000003', '01SENTC0000000000000000001', 'Leak test sub', 'leak-test-sub',
   'Automated privacy test (TST-02). Safe to ignore.', 0, '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z'),
  ('01SENTC0000000000000000004', '01SENTC0000000000000000001', 'SENTINEL-SQL-HIDDEN-SUBCATEGORY',
   'sentinel-sql-hidden-subcategory', 'SENTINEL-SQL-HIDDEN-SUBCATEGORY-DESCRIPTION', 1,
   '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO category_closure (ancestor_id, descendant_id, depth) VALUES
  ('01SENTC0000000000000000003', '01SENTC0000000000000000003', 0),
  ('01SENTC0000000000000000001', '01SENTC0000000000000000003', 1),
  ('01SENTC0000000000000000004', '01SENTC0000000000000000004', 0),
  ('01SENTC0000000000000000001', '01SENTC0000000000000000004', 1);

-- ------------------------------------------------------------------ items
-- P: public, with every admin field set to a marker.
INSERT OR IGNORE INTO items (id, slug, kind, status, title, description, posted_at, license_override,
  watermark_override, purchase_price_cents, purchase_currency, purchase_date, open_to_parting,
  source_caption, suggested_tags, created_at, updated_at, deleted_at) VALUES
  ('01SENTP0000000000000000001', 'leak-test-public-item', 'owned', 'public', 'Leak test public item',
   'Automated privacy test (TST-02). Its private fields hold marker values that must never appear here.',
   '2001-01-01T00:00:00.000Z', NULL, 'off', 987654321, 'ZQX', '1901-02-03', 1,
   'SENTINEL-SQL-SOURCE-CAPTION', '["SENTINEL-SQL-SUGGESTED-TAG"]',
   '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z', NULL),
  -- Never public, one of each kind.
  ('01SENTD0000000000000000001', 'sentinel-sql-draft', 'owned', 'draft', 'SENTINEL-SQL-DRAFT-TITLE',
   'SENTINEL-SQL-DRAFT-DESCRIPTION', NULL, NULL, 'inherit', NULL, NULL, NULL, 0, NULL, NULL,
   '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z', NULL),
  ('01SENTV0000000000000000001', 'sentinel-sql-private', 'owned', 'private', 'SENTINEL-SQL-PRIVATE-TITLE',
   'SENTINEL-SQL-PRIVATE-DESCRIPTION', '2001-01-02T00:00:00.000Z', NULL, 'inherit', NULL, NULL, NULL, 0, NULL, NULL,
   '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z', NULL),
  ('01SENTW0000000000000000001', 'sentinel-sql-wishlist', 'wishlist', 'draft', 'SENTINEL-SQL-WISHLIST-TITLE',
   'SENTINEL-SQL-WISHLIST-DESCRIPTION', NULL, NULL, 'inherit', NULL, NULL, NULL, 0, NULL, NULL,
   '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z', NULL),
  ('01SENTX0000000000000000001', 'sentinel-sql-trashed', 'owned', 'public', 'SENTINEL-SQL-TRASHED-TITLE',
   'SENTINEL-SQL-TRASHED-DESCRIPTION', '2001-01-03T00:00:00.000Z', NULL, 'inherit', NULL, NULL, NULL, 0, NULL, NULL,
   '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z', '1901-02-04T00:00:00.000Z'),
  -- Toggled between runs (toggle-a.sql / toggle-b.sql).
  ('01SENTA0000000000000000001', 'leak-test-toggle-alpha', 'owned', 'public', 'LEAKTOGGLE-SQL-ALPHA',
   'Automated privacy test (TST-02).', '2001-01-04T00:00:00.000Z', NULL, 'inherit', NULL, NULL, NULL, 0, NULL, NULL,
   '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z', NULL),
  ('01SENTB0000000000000000001', 'leak-test-toggle-beta', 'owned', 'private', 'LEAKTOGGLE-SQL-BETA',
   'Automated privacy test (TST-02).', '2001-01-05T00:00:00.000Z', NULL, 'inherit', NULL, NULL, NULL, 0, NULL, NULL,
   '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z', NULL);

INSERT OR IGNORE INTO item_categories (item_id, category_id) VALUES
  ('01SENTP0000000000000000001', '01SENTC0000000000000000001'),
  ('01SENTA0000000000000000001', '01SENTC0000000000000000001'),
  ('01SENTB0000000000000000001', '01SENTC0000000000000000001'),
  ('01SENTD0000000000000000001', '01SENTC0000000000000000002'),
  ('01SENTV0000000000000000001', '01SENTC0000000000000000001'),
  ('01SENTV0000000000000000001', '01SENTC0000000000000000002'),
  ('01SENTW0000000000000000001', '01SENTC0000000000000000002'),
  ('01SENTX0000000000000000001', '01SENTC0000000000000000001'),
  -- Train 2: the subcategories above. The draft (otherwise only in the hidden
  -- top-level category) now shares the public top-level "Leak test" too.
  ('01SENTP0000000000000000001', '01SENTC0000000000000000003'),
  ('01SENTV0000000000000000001', '01SENTC0000000000000000003'),
  ('01SENTD0000000000000000001', '01SENTC0000000000000000004'),
  ('01SENTX0000000000000000001', '01SENTC0000000000000000004');

INSERT OR IGNORE INTO tags (id, name, slug, created_at) VALUES
  ('01SENTG0000000000000000001', 'Leak test', 'leak-test', '1901-02-03T04:05:06.000Z'),
  ('01SENTG0000000000000000002', 'SENTINEL-SQL-HIDDEN-TAG', 'sentinel-sql-hidden-tag', '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO item_tags (item_id, tag_id) VALUES
  ('01SENTP0000000000000000001', '01SENTG0000000000000000001'),
  ('01SENTV0000000000000000001', '01SENTG0000000000000000002');
-- Train 5 ("More like this", discovery step 1): every hidden item and both
-- toggle items carry the public item's tag "Leak test", and all of them share
-- its category tree, so each is as "like" the public item as can be. The
-- row and the full list (/item/leak-test-public-item/similar) must list the
-- toggle item that is public in this phase and never a hidden one.
INSERT OR IGNORE INTO item_tags (item_id, tag_id) VALUES
  ('01SENTA0000000000000000001', '01SENTG0000000000000000001'),
  ('01SENTB0000000000000000001', '01SENTG0000000000000000001'),
  ('01SENTD0000000000000000001', '01SENTG0000000000000000001'),
  ('01SENTV0000000000000000001', '01SENTG0000000000000000001'),
  ('01SENTW0000000000000000001', '01SENTG0000000000000000001'),
  ('01SENTX0000000000000000001', '01SENTG0000000000000000001');
-- D-84: a tag in the trash, still linked to the PUBLIC item: it must appear
-- nowhere (page, tag list, search). Its own row, so older runs get it too.
INSERT OR IGNORE INTO tags (id, name, slug, created_at, deleted_at) VALUES
  ('01SENTG0000000000000000003', 'SENTINEL-SQL-TRASHED-TAG', 'sentinel-sql-trashed-tag',
   '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO item_tags (item_id, tag_id) VALUES
  ('01SENTP0000000000000000001', '01SENTG0000000000000000003');

-- D-91: a tag suggestion on the PUBLIC test category (admin-only data). It's
-- never used on an item, so no tag exists for it: it must appear nowhere.
INSERT OR IGNORE INTO category_tag_suggestions (category_id, tag_name, position) VALUES
  ('01SENTC0000000000000000001', 'SENTINEL-SQL-CATEGORY-TAG-SUGGESTION', 0);

-- Train 1 (admin browsing): a "Needs fixing" mark on the PUBLIC item. Its
-- note is admin-only (item_fix_marks, its own table): it must appear nowhere.
INSERT OR IGNORE INTO item_fix_marks (item_id, note, marked_at) VALUES
  ('01SENTP0000000000000000001', 'SENTINEL-SQL-FIX-NOTE', '1901-02-03T04:05:06.000Z');

-- Train 18 (D-219): when pages last changed, for the sitemap. Rows for hidden
-- items and a hidden category (a page that was public once keeps its row for
-- up to an hour) carry the forbidden 1901 date; each toggle item has a date
-- of its own, forbidden while that item is private. The fingerprint and the
-- "waiting to be told" marks must appear nowhere.
INSERT OR IGNORE INTO public_pages (path, fingerprint, changed_at, pending, gone) VALUES
  ('/item/sentinel-sql-draft', 'SENTINEL-SQL-FINGERPRINT-1', '1901-02-03T04:05:06.000Z', 0, 0),
  ('/item/sentinel-sql-private', 'SENTINEL-SQL-FINGERPRINT-2', '1901-02-03T04:05:06.000Z', 1, 1),
  ('/item/sentinel-sql-wishlist', 'SENTINEL-SQL-FINGERPRINT-3', '1901-02-03T04:05:06.000Z', 0, 0),
  ('/item/sentinel-sql-trashed', 'SENTINEL-SQL-FINGERPRINT-4', '1901-02-03T04:05:06.000Z', 1, 1),
  ('/category/sentinel-sql-hidden-category', 'SENTINEL-SQL-FINGERPRINT-5', '1901-02-03T04:05:06.000Z', 0, 0),
  ('/category/sentinel-sql-hidden-subcategory', 'SENTINEL-SQL-FINGERPRINT-6', '1901-02-03T04:05:06.000Z', 0, 0),
  ('/item/leak-test-public-item', 'SENTINEL-SQL-FINGERPRINT-7', '2001-06-06T04:05:06.000Z', 0, 0),
  ('/item/leak-test-toggle-alpha', 'SENTINEL-SQL-FINGERPRINT-8', '2001-07-07T04:05:06.000Z', 0, 0),
  ('/item/leak-test-toggle-beta', 'SENTINEL-SQL-FINGERPRINT-9', '2001-08-08T04:05:06.000Z', 0, 0);

-- An old slug of a private item must 404 (never redirect); one of a public item redirects.
INSERT OR IGNORE INTO slug_redirects (old_slug, item_id, created_at) VALUES
  ('sentinel-sql-private-old-slug', '01SENTV0000000000000000001', '1901-02-03T04:05:06.000Z'),
  ('leak-test-public-item-old', '01SENTP0000000000000000001', '1901-02-03T04:05:06.000Z');

-- ------------------------------------------------------------------ media (private item; no files exist)
INSERT OR IGNORE INTO media (id, item_id, position, is_cover, kind, original_key, width, height,
  alt_text, content_hash, created_at) VALUES
  ('01SENTM0000000000000000001', '01SENTV0000000000000000001', 0, 1, 'image', '0sentkey0000000000000000a1',
   400, 300, 'SENTINEL-SQL-PRIVATE-ALT', 'SENTINEL-SQL-CONTENT-HASH', '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO media_variants (key, media_id, role, width, height, format, bytes) VALUES
  ('0sentkey0000000000000000a2', '01SENTM0000000000000000001', 'image', 400, 300, 'image/webp', 1),
  ('0sentkey0000000000000000a3', '01SENTM0000000000000000001', 'og', 400, 300, 'image/jpeg', 1);

-- Train 16 (D-214): the trashed item gets a photo too, and hidden items'
-- photos are the CHOSEN covers of public categories: the private one's here
-- on "Leak test sub", and on the top-level "Leak test" (a tile on
-- /collections) the private one's in phase A and the trashed one's in phase B
-- (toggle-a.sql, toggle-b.sql). Neither may ever show. UPDATEs, so rows made
-- before this get it too.
INSERT OR IGNORE INTO media (id, item_id, position, is_cover, kind, original_key, width, height,
  alt_text, content_hash, created_at) VALUES
  ('01SENTM0000000000000000002', '01SENTX0000000000000000001', 0, 1, 'image', '0sentkey0000000000000000b1',
   400, 300, 'SENTINEL-SQL-TRASHED-ALT', 'SENTINEL-SQL-CONTENT-HASH-2', '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO media_variants (key, media_id, role, width, height, format, bytes) VALUES
  ('0sentkey0000000000000000b2', '01SENTM0000000000000000002', 'image', 400, 300, 'image/webp', 1),
  ('0sentkey0000000000000000b3', '01SENTM0000000000000000002', 'og', 400, 300, 'image/jpeg', 1);
UPDATE categories SET cover_media_id = '01SENTM0000000000000000001' WHERE id = '01SENTC0000000000000000003';

-- ------------------------------------------------------------------ admin-only records of the PUBLIC item
-- D-87: private notes (an UPDATE, so rows made before the column existed get it too).
UPDATE items SET notes = 'SENTINEL-SQL-NOTES' WHERE id = '01SENTP0000000000000000001';
-- Custom fields (D-78/D-79), all picked by or relevant to the "Leak test" category:
-- F1 admin-only, several values; F2 public but retired; F3 public but not
-- picked by any of the item's categories (a value that no longer applies).
-- None of their values or the admin and retired labels may ever appear.
INSERT OR IGNORE INTO field_definitions (id, key, label, type, options, visibility, multiple, retired_at, created_at, updated_at) VALUES
  ('01SENTF0000000000000000001', 'sentinel_admin_field', 'SENTINEL-SQL-ADMIN-FIELD-LABEL', 'text', NULL,
   'admin', 1, NULL, '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z'),
  ('01SENTF0000000000000000002', 'sentinel_retired_field', 'SENTINEL-SQL-RETIRED-FIELD-LABEL', 'text', NULL,
   'public', 0, '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z'),
  ('01SENTF0000000000000000003', 'sentinel_unpicked_field', 'Leak test unpicked field', 'text', NULL,
   'public', 0, NULL, '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO category_fields (category_id, field_id, position) VALUES
  ('01SENTC0000000000000000001', '01SENTF0000000000000000001', 0),
  ('01SENTC0000000000000000001', '01SENTF0000000000000000002', 1),
  ('01SENTC0000000000000000002', '01SENTF0000000000000000003', 0);
INSERT OR IGNORE INTO item_field_values (item_id, field_id, position, value) VALUES
  ('01SENTP0000000000000000001', '01SENTF0000000000000000001', 0, 'SENTINEL-SQL-ADMIN-FIELD-VALUE'),
  ('01SENTP0000000000000000001', '01SENTF0000000000000000001', 1, 'SENTINEL-SQL-ADMIN-FIELD-VALUE-2'),
  ('01SENTP0000000000000000001', '01SENTF0000000000000000002', 0, 'SENTINEL-SQL-RETIRED-FIELD-VALUE'),
  ('01SENTP0000000000000000001', '01SENTF0000000000000000003', 0, 'SENTINEL-SQL-UNPICKED-FIELD-VALUE');
INSERT OR IGNORE INTO valuations (id, item_id, date, value_cents, currency, source, note, created_at) VALUES
  ('01SENTQ0000000000000000001', '01SENTP0000000000000000001', '1901-02-03', 987654322, 'ZQX',
   'SENTINEL-SQL-VALUATION-SOURCE', 'SENTINEL-SQL-VALUATION-NOTE', '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO provenance_events (id, item_id, date, type, counterparty, description, created_at) VALUES
  ('01SENTR0000000000000000001', '01SENTP0000000000000000001', '1901-02-03', 'acquired',
   'SENTINEL-SQL-COUNTERPARTY', 'SENTINEL-SQL-PROVENANCE', '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO documents (id, item_id, provenance_event_id, key, filename, mime, size, created_at) VALUES
  ('01SENTS0000000000000000001', '01SENTP0000000000000000001', '01SENTR0000000000000000001',
   '0sentkey0000000000000000d1', 'SENTINEL-SQL-DOCUMENT.pdf', 'application/pdf', 1, '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO permission_grants (id, requester_name, requester_email, item_id, intended_use,
  credit_line, granted_on, terms, notes, created_at) VALUES
  ('01SENTH0000000000000000001', 'SENTINEL-SQL-GRANTEE', 'sentinel-sql-grantee@example.invalid',
   '01SENTP0000000000000000001', 'SENTINEL-SQL-INTENDED-USE', 'SENTINEL-SQL-CREDIT', '1901-02-03',
   'SENTINEL-SQL-TERMS', 'SENTINEL-SQL-GRANT-NOTES', '1901-02-03T04:05:06.000Z');
-- The grants log's own columns (M6 step 7), set again so an older database gets them too.
UPDATE permission_grants SET where_used = 'SENTINEL-SQL-GRANT-WHERE',
  item_title = 'SENTINEL-SQL-GRANT-ITEM-TITLE', withdrawn_note = 'SENTINEL-SQL-GRANT-WITHDRAWN'
  WHERE id = '01SENTH0000000000000000001';
INSERT OR IGNORE INTO permission_requests (id, received_at, name, email, item_id, intended_use, where_used,
  credit_line, message) VALUES
  ('01SENTJ0000000000000000001', '1901-02-03T04:05:06.000Z', 'SENTINEL-SQL-REQUESTER',
   'sentinel-sql-requester@example.invalid', '01SENTP0000000000000000001', 'SENTINEL-SQL-REQUEST-USE',
   'SENTINEL-SQL-WHERE-USED', 'SENTINEL-SQL-REQUEST-CREDIT', 'SENTINEL-SQL-REQUEST-MESSAGE');
-- Its conversation (D-96, M6 step 8): the owner's reply and the visitor's answer, admin-only.
INSERT OR IGNORE INTO message_replies (id, request_id, direction, at, body, token_hash, message_id) VALUES
  ('01SENTR0000000000000000001', '01SENTJ0000000000000000001', 'out', '1901-02-03T04:05:07.000Z',
   'SENTINEL-SQL-REPLY-OUT', 'sentinel-sql-reply-token-hash', ''),
  ('01SENTR0000000000000000002', '01SENTJ0000000000000000001', 'in', '1901-02-03T04:05:08.000Z',
   'SENTINEL-SQL-REPLY-IN', NULL, '<sentinel-sql-reply-message-id@example.invalid>');
-- The security log (D-98, D-103): IP addresses and what visitors typed, admin-only.
INSERT OR IGNORE INTO security_events (id, at, kind, result, reason, visitor, ip, country, as_org,
  user_agent, ray_id, name, email, request_id) VALUES
  ('01SENTZ0000000000000000001', '1901-02-03T04:05:06.000Z', 'contact', 'refused', 'robot',
   '192.0.2.251', '192.0.2.251', 'ZQ', 'SENTINEL-SQL-SECURITY-NETWORK', 'SENTINEL-SQL-SECURITY-UA',
   'sentinel-sql-ray', 'SENTINEL-SQL-SECURITY-NAME', 'sentinel-sql-security@example.invalid',
   '01SENTJ0000000000000000001');
INSERT OR IGNORE INTO item_revisions (id, item_id, snapshot, created_at) VALUES
  ('01SENTK0000000000000000001', '01SENTP0000000000000000001', '{"v":1,"note":"SENTINEL-SQL-REVISION"}',
   '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO audit_log (id, at, actor_email, action, target_type, target_id, details) VALUES
  ('01SENTY0000000000000000001', '1901-02-03T04:05:06.000Z', 'sentinel-sql-actor@example.invalid',
   'sentinel.test', 'item', '01SENTP0000000000000000001', '{"note":"SENTINEL-SQL-AUDIT"}');
INSERT OR IGNORE INTO analytics_daily (date, item_id, metric, country, region, referrer_host, count) VALUES
  ('1901-02-03', '01SENTP0000000000000000001', 'view', 'ZQ', 'SENTINEL-SQL-REGION', 'sentinel-sql-referrer.invalid', 7);
INSERT OR IGNORE INTO like_dedupe (date, item_id, hash) VALUES
  ('1901-02-03', '01SENTP0000000000000000001', 'SENTINEL-SQL-LIKE-HASH');
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES
  ('sentinel_admin_setting', 'SENTINEL-SQL-SETTING', '1901-02-03T04:05:06.000Z');

-- ------------------------------------------------------------------ an inbox photo (D-55; no files exist)
INSERT OR IGNORE INTO inbox_photos (id, parts, width, height, content_hash, created_at) VALUES
  ('01SENTZ0000000000000000001',
   '[{"name":"original","role":"original","format":"image/jpeg","width":400,"height":300,"maxBytes":31457280,"key":"0sentkey0000000000000000e1","bytes":1},{"name":"w400","role":"image","format":"image/webp","width":400,"height":300,"maxBytes":8388608,"key":"0sentkey0000000000000000e2","bytes":1}]',
   400, 300, 'SENTINEL-SQL-INBOX-HASH', '1901-02-03T04:05:06.000Z');

-- ------------------------------------------------------------------ import bookkeeping (M2, D-70)
-- UPDATEs, not INSERTs: on staging the rows already exist (INSERT OR IGNORE
-- above leaves them as they are), and these must be set there too. The public
-- item carries an import key: it must never show while the item is public.
UPDATE items SET import_key = 'ig:SENTINEL-SQL-IMPORT-KEY',
  import_review = '{"action":"import","titleConfidence":"low","note":"SENTINEL-SQL-IMPORT-NOTE","mentionsRemoved":0}'
WHERE id = '01SENTP0000000000000000001';
UPDATE media SET source_hash = 'SENTINEL-SQL-SOURCE-HASH-' || id WHERE id LIKE '01SENT%';
-- Train 11 (D-206): when each item was first posted elsewhere (Instagram).
-- Admin-only except its year: the public item's credit line shows "© 1902",
-- but the full date, in any format, must appear nowhere (config.ts).
UPDATE items SET original_posted_at = '1902-03-04T05:06:07.000Z' WHERE id LIKE '01SENT%';
INSERT OR IGNORE INTO hashtag_rules (hashtag, category_id, tag_name, created_at, updated_at) VALUES
  ('sentinelsqlhashtag', NULL, 'SENTINEL-SQL-RULE-TAG', '1901-02-03T04:05:06.000Z', '1901-02-03T04:05:06.000Z');

-- ------------------------------------------------------------------ search index for the public sentinel item
DELETE FROM search_index WHERE item_id = '01SENTP0000000000000000001';
INSERT INTO search_index (item_id, title, body, tags, categories)
SELECT i.id, i.title, i.description,
  coalesce((SELECT group_concat(t.name, ' ') FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id), ''),
  coalesce((SELECT group_concat(c.name, ' ') FROM categories c WHERE c.id IN (
    SELECT cc.ancestor_id FROM item_categories ic JOIN category_closure cc ON cc.descendant_id = ic.category_id
    WHERE ic.item_id = i.id)), '')
FROM items i
WHERE i.id = '01SENTP0000000000000000001' AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL;
