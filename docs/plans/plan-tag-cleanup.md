# Plan: tag clean-up and the tag guide (alongside Train 1; data, no code)

Status: **AGREED in outline, 2026-12-06.** Answers so far:

- **Capitals on tags:** yes.
- **Read-only production query:** done.
- **Kinds and flavours:** Claude drafted them.

**The concrete proposal is `tag-cleanup-proposal.md`**, waiting on decisions A–C there. Two corrections from reading production:

- **The hashtag offers recreate old tags.** `setItemTags` resolves by web name and doesn't follow redirects. Lane A of Train 1 fixes the offers.
- **The drafts are best started with hashtag rules** (311 of 425 covered). Follows the pattern of the production category restructure (`side-session-notes/local_4c8fd989-…/category-restructure-plan.md` and its script), which worked well.

## Why

- **Suggest tags (Train 2)** picks only from the live tag list, so it's only as good as that list.
- **"More like this" (Train 3)** scores shared tags, and rare noise tags would score highest.
- **Public item pages** show a mix of `Models`/`Weird` and `flintknapping`/`meteorites`.

The restructure left this as "phase 2". The one-off pass over the 424 drafts was dropped (the owner will use Suggest tags on each draft instead); the tag clean-up itself remains.

## What's known (restructure plan, 2026-12-06)

- 148 tags, about 140 of them lower-case words from Instagram hashtags.
- Near-duplicates such as `stone tool` / `stone tools`.
- `meteorites` repeats its category (a tag that only repeats a category adds nothing, D-91's reasoning).
- New kind and flavour tags already exist and are capitalized: Advertising, Books, Dishware, Ephemera, Home Decor, Wearables (Culture), and Models, Replica, Weird (every top-level category, as suggested tags).

## Steps

1. **Read the tag list** (read-only, production): each live tag with how many **public** items and how many **hidden** items carry it, and which categories its items sit in. Either the owner approves a read-only `wrangler d1 execute --remote` SELECT on `cg-production` when the session asks, or the owner downloads the admin's CSV export and puts it in this folder (question 8). Nothing is written.
2. **Claude drafts the table**, one row per tag: **keep** (maybe capitalized), **rename**, **combine into** another, or **trash**, with a short reason. The guidelines, from the owner's rules (2026-12-06):
   - tags are for the **kind** of object (Models, Dishware, Wearables, Books…) and its **flavour** (Weird, Replica); categories are for the subject;
   - a tag that only repeats a category, on every item of that category, is trashed (the category already says it);
   - one-off jokey tags (`captain`) are trashed unless the owner wants them;
   - near-duplicates are combined (singular or plural: pick plural for kinds, as `Models`);
   - capitals follow the category rule if question 7 is yes.
3. **Claude drafts the tag guide:** each kind and flavour with a one-line meaning (for example "Replica: a copy or cast of something, not the original"). It's what Suggest tags gives the model, and a reference for the owner. Until Train 2 adds a place in the admin for it, it lives in this folder.
4. **The owner reviews both** (about 1–1½ hours), editing rows freely.
5. **Apply in production**, one session, after the owner says go:
   - take a Time Travel bookmark first and write it down (30 days to undo);
   - use only the admin's own functions (`renameOrCombineTag`, `mergeTags`, `trashTag` in `packages/core/src/admin/tags.ts`), as the restructure did. They keep the revisions, the audit log, the search index, old-address redirects (`tag_redirects`) and the hashtag rules and category suggestions that name a tag (renames update `hashtag_rules` and `category_tag_suggestions`);
   - **trash, not purge**: trashed tags come back for 30 days (D-84);
   - log every action to a file in this folder.
6. **After:** the next production deploy's leak crawl covers the changed tag pages (tag names are public once on a public item; nothing hidden becomes visible, since the functions don't change any item's status). The owner looks at a few public tag and item pages.

## Things to check while drafting

- **Hashtag one-click offers on the 424 drafts** (D-42: each draft offers its caption's hashtags as one-click tags). If a hashtag word whose tag was combined or trashed can recreate the old tag with one click, the noise comes back as the drafts are reviewed. Check how a clicked word resolves (by name/slug, and whether `tag_redirects` is followed). If it recreates the tag, the clean-up adds **hashtag rules** (the existing Hashtags page) mapping those words to the clean tag, or the coordinator gets a one-line backlog item to resolve offers through redirects. Don't guess: read `packages/core/src/admin/items.ts` and `review.ts` first.
- **Capitalizing alone** (`meteorites` → `Meteorites`) keeps the same web name (the slug `meteorites`, used in filter addresses like `/items?tag=meteorites`), so nothing breaks. A rename that changes the address gets a redirect automatically.
- **Hidden-only tags** (on drafts or private items only) aren't public. Trashing them changes nothing public. Their names stay off public pages either way.

## Size, cost, risk

- **Claude:** about half a day (drafting) plus about 2 hours applying and checking.
- **Owner:** 1–1½ hours of review, plus a look at a few pages.
- **Money:** none.
- **Moving parts:** none (a one-off script run through existing functions, like the restructure).
- **What can break:**
  - **a wrong combine** (two tags that weren't the same thing). Guards: the owner's review, trash instead of purge, revisions, the Time Travel bookmark;
  - **a public tag address changing.** Guard: the redirects;
  - **the hashtag offers recreating old tags.** Guard: the check above.
