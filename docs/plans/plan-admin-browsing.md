# Plan: admin browsing (Train 1, lane D)

Status: **AGREED, 2026-12-06**. Owner: the review scroll starts at drafts, newest first, with the item list's filters. **Revision 2:** moved to Train 1, the admin tools for reviewing the 425 drafts. This lane also builds **discovery step 0**, a **Missing → Tags** filter in the item list (`ADMIN_LIST_MISSING` in `item-list.ts`, which this lane owns), about 1 hour. Combines two PROGRESS backlog entries, which PROGRESS already says to build together: **"Fix later" marks while browsing** (owner chose option (b), the review scroll) and **Browse the collection by category in the admin**.

## Why

- The owner wants to scroll the collection the way visitors do, mark what needs fixing (a photo, a typo, anything) and fix the marked items in a batch later.
- They also want to walk the category tree in the admin with thumbnails of everything, drafts included.

Today the admin has only a list with a category drop-down. The workaround (typing `FIX:` in the Notes box and searching for it) works but is clumsy.

## What the owner gets

### 1. Browse (`/browse`)

- **Top level:** a tile for each top-level category (cover photo, name, count), plus an **Uncategorized** tile. The 424 uncategorized drafts are the big job, so they need a door.
- **`/browse/{category}`:**
  - breadcrumbs back up;
  - subcategories as cover tiles with counts;
  - a thumbnail grid of every item in the category **and its subcategories**, with a **"filed directly here"** switch;
  - **every status** shown (draft, private, wishlist, public), each with its status badge, plus a "Needs fixing" badge when marked;
  - a status filter;
  - 60 items a page.
- Clicking an item opens the editor, with a **Back to browse** link that returns to the same place. The return address is checked to be an admin path, so it can't send the owner off-site.
- Counts follow the tree (`category_closure`), the way the public pages count, but over all items that aren't trashed.

### 2. Review scroll (`/review/scroll`)

- A phone-first column of big photos, each with its title, status, categories, a **Needs fixing** button with a short note box, and an **Edit** link.
- **Filters:** the item list's own (status, category, missing, "Needs fixing"), reusing `parseAdminListQuery` / `searchAdminItems` in `packages/core/src/admin/item-list.ts`. **Recommended default: drafts, newest first** (question 10).
- **Paging:** plain "Next page" links work without JavaScript. A small admin script turns them into "Load more", which appends the next page in place, so the scroll doesn't jump.
- Marking saves at once (no page reload) and works by keyboard.

### 3. "Needs fixing" marks

- **Stored in a new admin-only table** `item_fix_marks`, not as new columns on `items`:

  ```
  item_id   TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE
  note      TEXT NOT NULL DEFAULT ''   -- up to 500 characters
  marked_at TEXT NOT NULL
  ```

  `items` is the table the public layer reads; keeping the note in a separate table means no public query can pick it up by accident (INV-1). This follows the pattern of `category_tag_suggestions` and `hashtag_rules`.

- **Where marks appear:**
  - in the **item editor**: the same button and note, in its own component file;
  - as an **item list filter** "Needs fixing", with each item's note in the list;
  - as a **dashboard count** "N items need fixing", linking to that filter;
  - as a **badge** on Browse.
- **Clearing:** a mark is removed when ticked off ("Fixed"). No revision history: it's a to-do, not content. Follow how other admin actions write the audit log.
- **Trash:** a trashed item keeps its mark; a purge removes it.
- **Backups:** the table is in the content database, so the nightly backups include it with nothing to do (INV-2). Include it in the full archive's JSON; leave it out of the CSV.

## Privacy and security

- **Admin-only:** behind Access, like every admin page; writes use the existing admin API's protections (same-origin checks, Zod validation, note length limit).
- **Leak suite:**
  - add a sentinel mark with a sentinel note on a **public** sentinel item to `tests/leak/sentinels.sql`;
  - add notes from `item_fix_marks` to the production crawl's private values (`tests/leak/production-facts.ts`), so the crawl would catch a note on any public page.

  D-111 doesn't require the suite for admin-only changes, but adding the sentinel is what protects the note for good. The production crawl runs on the deploy anyway.

- **CSP:** unchanged (the scripts are external admin files, as today).

## Tests

- **Unit (workerd, real D1):**
  - set, edit and clear a mark;
  - the filter and the dashboard count;
  - the Browse counts over the tree, all statuses, trashed items excluded;
  - the "filed directly here" switch;
  - Uncategorized;
  - the return address only accepts admin paths.
- **e2e (Playwright, phone viewport for the scroll):**
  - walk Browse down and back up;
  - mark two items in the scroll with notes;
  - find them with the filter;
  - clear one;
  - keyboard only;
  - axe on both pages.
- **Leak:** the sentinel note never appears on public pages (`leak:local`).

## Collisions (Train 2)

- **Migration:** this lane merges first; lane E regenerates its migration after.
- **The item editor** (`apps/admin/src/pages/items/[id]/index.astro`) is shared with lane E: each lane adds its own component and one line in the editor.
- This lane owns the leak sentinels, `item-list.ts`, `dashboard.ts` and the new pages. It doesn't touch `review/index.astro` (lane E adds the Suggest button there).

## Size, cost, risk

- **Size:** about 2 days (Browse about 1 day, the scroll and marks about 1 day).
- **Money:** none. A few small D1 reads per admin page; nothing public.
- **Moving parts:** one admin-only table; no service, binding or secret.
- **What can break:**
  - **the note leaking.** Guards: the separate table, the sentinel and the production crawl;
  - **slow Browse pages on big categories.** Guards: paging (60 a page) and counts from the closure table, with a check on real-sized data before shipping.
