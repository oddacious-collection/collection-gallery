# Backlog build plan (after M7)

**Status: AGREED, 2026-12-06** (owner approved every recommendation; question 5 discussed, see "Answers"). Revision 2, the same evening: the trains were re-ordered after reading production (see "Why the order changed"). Open: the tag decisions A–C in `tag-cleanup-proposal.md`.

Written by the backlog-planning session from `main` at 8a05280. Facts were checked against that code and, read-only, against production; where a backlog entry's numbers were wrong, this plan says so.

Files, same folder (`docs/plans/`; copied from the shared notes when the owner agreed the plan, 2026-12-07):

| File                                                                                                                   | What                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [`plan-seclog-noise.md`](plan-seclog-noise.md)                                                                         | Train 0, before launch (M7 builder)                                                               |
| [`plan-tag-cleanup.md`](plan-tag-cleanup.md) + `tag-cleanup-proposal.md` (shared notes only: it holds production data) | The tag clean-up, the tag guide and hashtag rules for the drafts (data; waiting on decisions A–C) |
| [`plan-admin-browsing.md`](plan-admin-browsing.md)                                                                     | Train 1, lane D                                                                                   |
| [`plan-suggest-tags.md`](plan-suggest-tags.md)                                                                         | Train 1, lane E                                                                                   |
| `lane-briefs.md` (shared notes only: working notes)                                                                    | The exact briefs given to each lane session, and their state                                      |
| `docs/plans/discovery.md` (in the repo)                                                                                | Discovery; the changes are in this file (Train 2 and Train 3)                                     |

## The shape: trains and lanes

The owner asked (2026-12-06) for a plan that isn't serial: several things built at once in separate sessions that don't collide, one session coordinating, deployed together, best practice kept.

- **A train** is a group of changes that reaches production in **one** production deploy, after **one** owner check on staging.
- **A lane** is one builder session on its own branch and worktree, on files no other lane in the same train touches. At most **3 lanes** run at the same time.
- **One coordinator session**:
  - merges each lane's PR to `main` as soon as it is green, in any order but the migrations' (D-179);
  - writes PROGRESS and §13 and hands out decision numbers;
  - puts database migrations in order;
  - runs the owner's staging check;
  - asks for the single production approval.

  **Owner (question 3):** a fresh coordinator session after launch. Until it exists, the backlog-planning session briefs the lanes and answers their questions, but **nobody merges lane PRs until the coordinator takes over**. The M7 builder keeps `main` to itself until launch.

Why this is safe with today's CI (`.github/workflows/ci.yml`):

- Every merge to `main` runs the full checks on the combined code and deploys to staging, one deploy after another. PRs don't have to be up to date to merge (D-179): `main`'s own run is where two lanes are first tested together.
- The production job waits for approval, and **a newer push replaces a production run that's still waiting**. So merging a train's PRs back to back leaves one production deploy to approve, carrying all of them.
- The production leak crawl runs on every production deploy (D-111 (1), D-128).

### Rules that stop lanes colliding

1. **File ownership:** each lane's brief lists its files. A lane that needs someone else's file asks first.
2. **Lanes never edit `docs/PROGRESS.md` or REQUIREMENTS §13.** They put their PROGRESS lines and §13 rows in their PR description; the coordinator folds them in one docs-only PR per train (D-127 makes that cheap).
3. **Migrations:** at most one per lane, merged in the order the train names. A later lane regenerates its migration after rebasing (`npm run db:generate`, about 5 minutes).
4. **Leak sentinels** (`tests/leak/*`): only the lane the train names edits them.
5. **No local e2e runs or dev servers in lanes.** Playwright uses fixed ports (4322, 4323), so two worktrees running e2e at once would trip each other and the M7 builder. Lanes run lint, typecheck and unit tests locally; the PR's CI runs e2e.
6. **Lanes open PRs but never merge, push to `main`, deploy, or touch staging or production data.** Only the coordinator merges (the owner's existing rule).
7. **One staging check per train** for the owner, after the last PR of the train lands on staging.

### What parallel lanes cost

- **Money:** none. GitHub Actions minutes are free for this public repository.
- **Claude usage:** each lane reads the rules and its code before starting. Roughly 20–40 % more of your Claude allowance in total, for about half the calendar time.
- **Moving parts:** more PRs in flight. Since D-179 a merge no longer makes the other open PRs update and rerun CI; they merge as they are once green.
- **What can break:** two changes that each pass alone but clash together. Guard: `main`'s own run tests them together before its staging deploy, and production deploys only from the train's final run (D-166). A clash is fixed by a follow-up PR before that run.

## Why the order changed (revision 2, after reading production)

Production holds **31 public items and 425 drafts**:

- the drafts have almost no tags (2) or categories (1);
- the 152 tags are mostly one-item keywords;
- 11 tags are on no item at all.

So:

- **The bottleneck is publishing the drafts, not visitors' browsing.** The admin tools that speed up reviewing drafts are worth the most now: Suggest tags, the review scroll, Browse, and hashtag rules. They move to the front.
- **"More like this" over 31 items has little to work with**, so it waits until more items are public.
- **The existing Hashtags page (D-62) can give 311 of the 425 drafts a first category in one step**, with no code: see `tag-cleanup-proposal.md`, decision B.
- **The admin-only train carries little launch risk:** no public page changes, so no staging leak crawl is needed (D-111). It can ship right after launch. The public train waits until launch is calm.

## The trains, in order

| Train          | When it ships                                 | Lanes (parallel)                                                                        | Build, wall clock | Owner time                            | Leak suite (D-111)                                           |
| -------------- | --------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------- | ------------------------------------- | ------------------------------------------------------------ |
| **0**          | Before launch (M7 builder)                    | security log noise                                                                      | about 1 day       | none more                             | Not needed; the production crawl runs anyway                 |
| **Data**       | As soon as decisions A–C are made             | tag clean-up, hashtag rules (a session, through the admin's own functions)              | half a day        | 30–60 min reading the proposal        | Production crawl at the next deploy                          |
| **1 (admin)**  | Right after launch day (building starts now)  | A: category and tag tweaks · D: admin browsing · E: Suggest tags                        | about 3 days      | 45 min staging check                  | Sentinel added (lane D); the production crawl runs at deploy |
| **2 (public)** | When launch is calm (no open launch problems) | B: skip link, Something completely different, photo tiles, then R-14 · C: longer videos | about 1½ days     | 30 min check + one phone video upload | **Yes** (lane B)                                             |
| **3**          | When about 100 items are public               | F: More like this with rare-tag weighting                                               | about 1¼ days     | 20 min                                | **Yes**, full                                                |
| Later          | On a signal                                   | Security log tuning (R-10), book lookup, Hoodwinks button, grab-bag                     | —                 | —                                     | per item                                                     |

Serial, the same work is about 12 build days; in trains about 7, and the drafts-review tools arrive first.

---

## Train 0: before launch (M7 builder)

**Security log noise.** Full plan `plan-seclog-noise.md`. Owner answers: accept about 2 findings per production deploy from our crawl after launch (no secret "skip detection" header); old Scanning and Enumeration findings expire on their own.

What checking the code changed in the inbox entry:

- **Not money:** the "log budget" is the per-visitor logging allowance, not a paid meter. A whole crawl is about 2,200 row writes, against 50 million included.
- **ZAP's active scan runs against staging**, so production's noise comes from the crawl and Lighthouse.
- **Dropped:** the Access service-token exemption (it would only last until launch).
- **A flaw in the inbox's step 3:** an attack path that gets a real answer must never be folded into a summary row.
- **R-11:** mark attack-path rows when they're written, because the hourly query already uses 69 of D1's 100 parameters.

## Data: tag clean-up and hashtag rules (no code)

Full plan `plan-tag-cleanup.md`, the concrete proposal `tag-cleanup-proposal.md`. Owner answers so far: capitals on tags too (Q7); Claude reads production read-only (Q8, done, nothing written); Claude drafts the kinds and flavours (Q9, done). **Waiting on decisions A–C** (how strict, themes, the hashtag rules).

**Found while checking the code (lane A fixes it):** clicking a draft's hashtag offer resolves the word by its web name only (`setItemTags` in `packages/core/src/admin/items.ts`). So after a combine, an offered `stonetools` would make a brand-new `stonetools` tag. Clicking an offer whose tag is in the trash fails with "tag in trash". Lane A makes the offers show the current tag (following `tag_redirects`) and hides offers whose tag is trashed. That's display only. Typing a name keeps D-84's rule that a new tag owns its name.

---

## Train 1: admin tools for reviewing drafts (3 lanes; building now, ships right after launch)

### Lane A: category and tag tweaks

| Item                                  | What                                                                                                                                                                                                                                 | Size  |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- |
| Capitals rule                         | One tested function (capital on each word except short joining words; capitals only added, never removed), used when a **category** or a **tag** is created or renamed (owner Q7). The category form shows the result before saving. | 3 h   |
| Category picker shows implied parents | `CategoryChecks.astro` plus a small external script: greyed "via Minerals" ticks; a gentle note when a parent and its child are both ticked, offering to untick the parent.                                                          | 3–4 h |
| Hashtag offers follow renames         | Offers show the current tag name via `tag_redirects`; offers for trashed tags are hidden. Done in the core functions that return the offers, so no page changes.                                                                     | 2 h   |

- **Files:**
  - `packages/core/src/admin/categories.ts` and the admin category pages;
  - `CategoryChecks.astro` and its script;
  - `items.ts` (tag creation, offers);
  - `tags.ts` (rename only);
  - a new shared `name-case.ts`.
- **No migration.** The one-time capitals fix of existing category names was already done by the restructure.
- **Merges first** in Train 1.

### Lane D: admin browsing (full plan `plan-admin-browsing.md`)

- **What:**
  - **Browse by category**, with an Uncategorized door for the drafts;
  - the **review scroll**, starting at drafts, newest first (owner Q10);
  - **Needs fixing** marks with notes;
  - **plus** discovery step 0, the **Missing → Tags** filter (this lane owns `item-list.ts`).
- **Size:** about 2 days.
- **Migration:** `item_fix_marks`.
- **Owns** the leak sentinels this train.
- **Merges second.**

### Lane E: Suggest tags (full plan `plan-suggest-tags.md`)

- **What:**
  - the button in the editor and the review queue, with categories as well as tags;
  - "Include photo" off by default;
  - the Notes box is never sent (owner Q11);
  - the daily cap.
- **Changed in revision 2:** the allowed list is the **tag guide** (stored by name like `category_tag_suggestions`, so a guide tag can be suggested before any item has it), not every live tag.
- **Size:** about 3 days.
- **Migration:** `tag_guide` and `ai_usage`.
- **Merges last.**

### Collisions in Train 1

- **`tags.ts`:** A changes rename (capitals); E adds guide upkeep to rename, combine and trash. Different hunks, so A merges first and E rebases.
- **The item editor:** D and E each add one component line.
- **Migrations:** D, then E.
- **Leak sentinels:** D only.

---

## Train 2: public extras and longer videos (2 lanes; ships when launch is calm)

**Owner, question 5 ("why wait 3 days?"):** there was no good reason for a fixed 3 days. Building can start any time. The only rule is: **don't mix new public features into the launch itself, and ship them once launch has no open problems.** If launch day is quiet, that's the next day.

### Lane B: public extras, then R-14 (two PRs in a row)

1. **"Skip to content" link** (1 h), **Something completely different** (discovery step 2, 2–3 h) and **subcategory photo tiles** (discovery step 3, 2–3 h). Tests per `docs/plans/discovery.md`.
2. **R-14** (owner Q12: yes), about half a day:
   - remember a search's result list for a few minutes in Cloudflare's cache (free; it holds only public item IDs);
   - only searches not already remembered count against the search limit;
   - so paging and the slideshow stop re-running the search.

   It's in the same lane because it touches the item page too.

**Leak suite: yes.** This lane owns the sentinels this train.

### Lane C: longer videos

**Owner Q4:** a **5-minute limit, with clips longer than about 2½ minutes made at 720p**.

- **Why it's smaller than the backlog said:** the uploader already sizes the bitrate to fit the 95 MB cap (`process.ts`).
  - The private master already reaches the cap at about 2 minutes.
  - At 5 minutes both copies get about 2.4 Mbps, which looks good at 720p and soft at 1080p.
- **Phone:** memory doesn't grow (same file cap); processing takes about 2½ times as long.
- **Storage:** about 190 MB per long video, the same as today's maxed 2-minute one.
- **Work:**
  - the duration constant (`VIDEO_MAX_DURATION_S`, shared by the uploader and the server check);
  - the 720p rule;
  - a §13 decision amending D-59;
  - unit tests with a synthetic long file;
  - **your phone test** (a 4–5-minute iPhone clip on staging, about 10 minutes).
- **Size:** about half a day. **Leak suite:** not needed.

### Alongside: security log CSV export (the coordinator, added 2026-12-07)

Admin-only; touches only the security log code (see the PROGRESS backlog entry). **Owner decision first**, amending D-98 / D-118 (1): admin-only download with `Cache-Control: no-store`, whether IP addresses are included, and whether the export is itself recorded as a security event. Cells starting with `=`, `+`, `-`, `@`, tab or carriage return are escaped against CSV formula injection (unit test). About half a day. **Leak suite:** not needed.

---

## Train 3: More like this (when about 100 items are public)

**Lane F.** Discovery step 1 per `docs/plans/discovery.md`, with the rare-tags weighting:

- **Weighting:** `3 × log(N / n)`, clamped between 1 and 3, over public items only.
- **Floor:** a tag counts only if 2 or more public items carry it.
- **Privacy test:** hidden items never change the row.
- **Categories:** weighted the same way.

With the tag guide's themes (Cold War, Atomic Age…), this is where the tag clean-up pays off.

- **Leak suite:** full.
- **Production crawl:** `/item/{hidden}/similar` is added to its must-404 list.

## Later, on a signal

- **Security log tuning (R-10):** after about 4 weeks of real traffic. Also check that the `bot` column fills in for real crawlers (impossible before launch).
- **Book lookup for older books:** only if typing books in gets tedious.
- **Hoodwinks Surprise me button:** waiting for the owner's photos.
- **Grab-bag, each on the owner's request:**
  - read-only MCP server;
  - takedown helper;
  - copyright registration package;
  - CC BY-SA option;
  - self-hosted serif font;
  - desktop HEIC decoding.

## Answers (owner, 2026-12-06)

1. Our crawl's findings after launch: **accept** (no secret header).
2. Old Scanning/Enumeration findings: **let them expire.**
3. **A fresh coordinator after launch**, up to 3 lanes.
4. Videos: **5 minutes, 720p past about 2½ minutes.**
5. "Why wait 3 days?": **no fixed wait** (see Train 2).
6. Discovery's quick parts before "More like this": **yes** (Train 2, ahead of Train 3).
7. Capitals on tags: **yes.**
8. Read-only production query: **yes** (done 2026-12-06, nothing written).
9. Claude drafts the kinds and flavours: **yes** (done: `tag-cleanup-proposal.md`).
10. Review scroll: **drafts, newest first, with the item list's filters.**
11. Notes never sent to the model: **yes.**
12. R-14: **yes** (moved into Train 2, lane B).

## Tag decisions (owner, 2026-12-07: "Accept all") and the data step

The owner accepted:

- **A1:** strict tags.
- **A2:** themes as a kind of tag.
- **A3:** the vocabulary as drafted.
- **B:** a session enters the hashtag rules; the owner checks them and presses apply.
- **C:** trash one meteorite-name tag found only on hidden items.

**Applied in production on 2026-12-07**: 21 live tags remain, and 80 hashtag rules are entered but not applied. Details, the undo bookmark and what's left: `tag-cleanup-proposal.md` (status block) and `tag-cleanup-log.txt`.

## Train 1 state (2026-12-07)

PRs #86 (A), #87 (D) and #88 (E) are open and ready, not merged. Lane E is fixing a CodeQL warning. The coordinator's to-do list from the lane reports is in `lane-briefs.md`.
