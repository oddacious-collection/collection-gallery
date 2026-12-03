# Progress

## Status: M6 in progress (kickoff approved 2026-12-02, D-105, D-106). M2, M3, M4 and M5 signed off. CI (CodeQL, gitleaks, ZAP) runs once GitHub is back. Deploys run from the owner's computer while GitHub is suspended (D-76).

## How we work (agreed 2026-12-02)

Claude acts as the developer and a partner: it challenges ideas, numbers and designs that don't fit the goal, gives cost and risk (money, moving parts, what can break) at each kickoff and whenever something adds infrastructure, puts mid-task ideas in the backlog below and decides when they fit, and says when to start a fresh session.

**Checking work, in proportion (agreed 2026-12-02; the owner left the how to Claude, as long as nothing is weakened):**

- **While building:** lint, typecheck and the unit tests for what changed (seconds).
- **Each commit:** all unit tests, lint, typecheck. Plus `leak:local` when the change touches public pages, public queries, the seed or the leak suite.
- **Before a staging deploy (the INV-1 gate):** the full local chain, with e2e in one browser (WebKit, closest to the owner's iPhone). Deploy in batches: when the owner needs to try something, or every few steps, not every commit. The staging leak crawl runs after deploys that change public-facing code.
- **End of each milestone, and in CI once GitHub is back:** everything, in all three browsers, plus the staging crawl.
- **Security review:** each milestone kickoff gets a short security design section for the owner to poke at (what data, who can reach it, abuse cases, what fails). Each milestone end gets an independent fresh-context security review of the diff. Before production (M7): an outside review if the budget allows.

## Backlog (ideas parked until their time; Claude places them)

- **Escalating per-visitor limits → M6 step 1** (likes need limits, and the rate-limit panel shows them). Owner's model: the more you try, the longer the block. Principles: each tier's average rate is lower than what the tier below lets through; tries made while blocked count; blocks grow (seconds → minutes → a day). For Surprise me (**owner approved 2026-12-02**): more than 3 in 5 s → 15 s; more than 40 in 2 minutes → 10 minutes; more than 600 in an hour → a day. Search gets its own numbers, drafted the same way at the kickoff. One shared limiter for search (per visitor, replacing D-53's site-wide key), Surprise me (replacing D-104's numbers) and likes. Blocks longer than a few seconds must be written to the visitor's object and deleted when they end (Privacy: "up to a day"). Owner's rule: no global limits (they're a denial-of-service lever); the one exception the owner chose to keep (2026-12-02) is the contact form's 1,000-a-day storage ceiling ("if I'm getting that many, I'd probably beg for mercy anyway"), behind Turnstile and the per-visitor back-off; floods from many addresses are left to Cloudflare's DDoS protection, plus a billing alert.
- **Hoodwinks Surprise me button → after M6** (front-end polish), once the owner sends pictures. The button is a pair of closed flip-up goggles with "Surprise me"; on click the reel spins and the lids open as it lands. To decide: the owner's photos (with a half-open frame) or a drawing, which buttons, what reduced-motion and no-JavaScript visitors see.
- Bot-defence and telemetry design session (M6/M7, with D-98).
- Optional read-only MCP server (after M7), takedown helper, copyright registration package, CC BY-SA option for Wikimedia (needs a careful migration), self-hosted serif font (owner undecided), desktop HEIC decoding.

## M6 Collector tools & analytics (kickoff approved 2026-12-02: "Go for M6", all recommendations accepted, D-105 and D-106)

**Scope (§12):** ADM-13 collector records (valuations, provenance, documents), ADM-14 ISBN lookup, ADM-17 permission requests inbox + grants log (with D-96's replies from the site), ANL-01–06 (views, geography, likes, referrers, dashboard), plus what was added along the way: the escalating per-visitor limiter (Backlog), the rate-limit panel (D-103), the owner's metrics list (feature use, searches that found nothing, 404s, share from search engines), and the part of D-98 that M6 needs (security events for every limit).

**Exit criteria (§12), one amended:** the dashboard shows views, likes, geography and value data from staging traffic; **no raw IP address anywhere in storage outside the security log** (§12 says "anywhere"; D-98 made the security log the one exception, so the wording follows it: question 7).

### Plan

1. [x] **One escalating limiter per visitor for search, Surprise me and likes** (replaces D-53's site-wide search key and D-104's numbers; D-105).
   - **Who is a visitor:** as D-103 (the connecting IP; an IPv6 address by its /64). One small Durable Object per visitor (`VisitorLimiter`, replacing `ShuffleLimiter`), with separate counts and blocks for each action: being blocked from Surprise me doesn't stop a visitor's searches or likes.
   - **How it escalates (owner's model):** every try counts, including tries made while blocked; each tier blocks longer than the one below; each tier's sustained rate is below what the tier under it lets through. A blocked visitor gets the same "Please try again later" as every limit (no Retry-After, no numbers, D-103).
   - **Numbers** (Surprise me approved; search and likes proposed, question 1):

     | Action                            | Tier 1                       | Tier 2                         | Tier 3                       |
     | --------------------------------- | ---------------------------- | ------------------------------ | ---------------------------- |
     | Surprise me (approved)            | more than 3 in 5 s → 15 s    | more than 40 in 2 min → 10 min | more than 600 in 1 h → 1 day |
     | Search (each results page counts) | more than 10 in 10 s → 30 s  | more than 60 in 5 min → 15 min | more than 300 in 1 h → 1 day |
     | Likes                             | more than 10 in 10 s → 1 min | more than 60 in 10 min → 1 h   | more than 200 in 1 h → 1 day |

     Check against the principle: search tier 1 lets through 1 a second (300 in 5 min) > tier 2's 60; tier 2 lets through 720 an hour > tier 3's 300. Likes: 600 in 10 min > 60; 360 an hour > 200. A person paging through results or liking as they scroll stays far below all of these.

   - **What is kept, and for how long:** a light visitor leaves nothing (counts in memory only, as today). Cloudflare drops an idle object from memory, which would quietly reset the hour-long counts of someone hammering slowly, so once a visitor reaches half of any tier's count, the object writes its counts (per minute, no addresses beyond its own name) and sets an alarm to delete them when the longest window has passed. A block of 10 minutes or more is written too and deleted when it ends (at most a day, as the Privacy page will say). `deleteAll()` removes data and alarm together (our compatibility date is after 2026-02-24).
   - **Security events:** each block that starts is recorded in `security_events` (D-98's 12-month tier: who, which action, which tier, until when; tier-1 blocks at most once a minute per visitor so a flood can't fill the table). The table's `kind` check allows only `contact` today, so it is rebuilt with its rows kept (migration; nothing references it).
   - **If the limiter can't be reached:** the request goes ahead, logged without visitor data (as D-104). Fail open is right here: search, Surprise me and likes show only public content.
   - **Two lighter limits, no escalation:** view beacons and "have I liked this?" checks use Cloudflare's rate-limit binding per visitor (counted in memory at Cloudflare, nothing stored), and anything over is silently ignored: nobody sees a refusal, a bot just stops being counted.
   - **Leak crawler:** paces searches and shuffles from the same limit tables it imports, so a change to the numbers can't break the staging crawl.
     **Step 1 notes (2026-12-02):** rules in `packages/core/src/visitor-limit.ts` (`VISITOR_LIMITS`, `decide`, `worthKeeping`, `forgetAt`, and `nextAllowedAt` for well-behaved clients); the `VisitorLimiter` Durable Object in `apps/public/src/lib/visitor-limiter.ts` replaces `ShuffleLimiter` (Durable Object migration v2 deletes the old class, which never stored anything). Search and both Surprise me routes ask it; likes will in step 4. A heavy visitor's state is written at most every 5 s (blocks at once) with an alarm that deletes it when nothing is left to remember; the alarm only ever moves later (each set is a billed write). Each block that starts is a security event (`kind` search/shuffle/like, reason `tier1`–`tier3`, `until`); migration 0017 rebuilds `security_events` to allow those kinds (rows kept, no PRAGMA lines). Privacy page default updated (counts, written only for very heavy use, blocks up to a day, the security note; no numbers). **Tests:** `visitor-limit.test.ts` (12: the owner's numbers, the escalation principle checked for every action, blocks, tries while blocked count, escalation to tier 2 and 3, a lower tier never shortens a higher block, tier-1 events once a minute, memory bounded, what is written, when it's forgotten, a self-pacing client is never refused) and `limit-events.test.ts` (2). **Test harness:** every e2e test is now its own visitor (`tests/e2e/test.ts` sends a `cf-connecting-ip` from the 198.18.0.0/15 test range, derived from the test; the local Worker honours it, while on Cloudflare the edge sets it and a client can't), and the Surprise me tests and the leak crawler pace themselves with `nextAllowedAt` from the same tables, so a change of numbers can't break them. Checked by hand on the built Worker: one address blocked at its 4th quick surprise while another went through, and the block landed in the security log. The crawler keeps one pacing history for the whole run (the self-check and both phases are one visitor) and never retries a refusal (tries while blocked count; a first run that retried escalated its own block to tier 2). Owner offered an allow-list to skip the limits for our own tools (2026-12-02); not built: pacing keeps the tests honest without a bypass to guard. Revisit only if the staging crawl gets too slow, as a staging-only exemption checked against the crawler's Access identity. **Checks:** 462 unit tests, 134 WebKit e2e, leak suite locally (both phases, no leaks, no refusals). Not deployed yet: deploys with step 2, so Lift limit exists on staging before the crawl runs from the owner's address.
2. [x] **Rate-limit panel** (D-103): the admin Security page's "Limited right now" covers every limit (contact back-off, search, Surprise me, likes): who, which limit, which tier, until when, with **Lift limit**, which for the new limits asks the visitor's object to forget them (the admin Worker gets a binding to the public Worker's limiter class; that's the only new path from admin to public) and records "lifted". History per visitor as today.
       **Step 2 notes (2026-12-02):** `limitedNow` (core `admin/security.ts`) now returns one line per visitor per limit: the contact form's back-off and burst limit as before, and for search, Surprise me and likes the latest block recorded since the owner last lifted it that hasn't ended (which limit, level 1–3, until when, and the rule in plain words from `VISITOR_LIMITS`, admin-only). **Lift limit** on those asks the visitor's `VisitorLimiter` object to forget that action, through a new Durable Object binding from the admin Worker to the public Worker's class (`script_name` `cg-public-local` / `cg-public-staging`), and only then records the `lifted` event; if the object can't be reached, nothing is recorded and the owner sees "couldn't be reached; try again". The event list shows each event's limit. `limiterName` moved to core so both Workers name a visitor's object the same way. Known gap: level-1 blocks are logged at most once a minute per visitor (step 1), so a short repeat block may not show; every longer one does (said on the Help page). Help page Security rewritten for all four limits (the owner's numbers are shown there, admin-only). **Tests:** 2 new (panel: two limits for one visitor, the longer block wins, blocks end on time; Lift: unreachable limiter records nothing, only the lifted action is forgotten, the other limit stays), contact tests check `limit`/`canLift`. **Checked by hand** on the local dev servers: a visitor pushed to search level 2 showed on the panel, Lift limit reached the public Worker's object across Workers, and the visitor's next search went through at once while another visitor was never affected.
3. [x] **Views, geography, referrers and feature use** (ANL-01, 02, 04 + the owner's metrics):
   - A first-party beacon (`navigator.sendBeacon`, no cookies, no identifiers) when an item has been on screen for 1 second (item page, feed, slideshow). Prefetched feed items don't count until shown.
   - Country and region from Cloudflare's request data (all plans); never city, never IP. Referrer: the **host** of an outside referring page only.
   - Feature use counted where it happens: Surprise me, shuffle mode, slideshow starts, filters and sorts used, searches, embeds shown, "Ask to use this photo" opened, photo requests sent.
   - **Bots:** Cloudflare's "verified bot" flag needs Bot Management (Enterprise; checked 2026-12-02), so the filter is: JavaScript-only beacon, plus a user-agent list of known crawlers and headless browsers. Server-side counts (embeds, 404s) include bots and are labelled "approximate" in the dashboard.
   - All counts go into `analytics_daily` (date, item, metric, country, region, referrer host, count). Its `metric` check allows only view and like, so the table (empty) is rebuilt with the new metrics.
     **Step 3 notes (2026-12-03):** core `public/analytics.ts` only ever adds 1 to a daily count. **Views and visits** come from `scripts/beacon.ts` (loaded on every page by the layout) through `POST /beacon` (`navigator.sendBeacon`, form-encoded): a **visit** once per page load when the page was opened from outside the site (the referring host only, or nothing for a direct visit; moving around the site isn't a visit), and a **view** when an item has been across the middle of the screen for a second (feed, item page, slideshow; at most once per item per page load; the same rule the feed uses for "current item", so a very tall item still counts). `/beacon` always answers 204 with nothing in it (counted or not, hidden or unknown item, bot, too many), checks `Sec-Fetch-Site: same-origin`, a body cap, the user agent, and a per-visitor rate-limit binding (`BEACON_LIMITER`, 60 a minute, nothing stored); Astro's origin check refuses beacons from other sites first. Views are looked up among public items only. **Feature use** is read by the public pipeline after each answer (`analytics` option, `waitUntil`): Surprise me, another surprise, slideshow starts, filters (by kind: category, tag, date, field) and sorts (by value) on the first page of a list, searches, embeds shown (item or category), "Ask to use this photo" opened; only for GET page loads the browser says it navigated to (`Sec-Fetch-Mode: navigate`), never for user agents that name themselves crawlers, tools or headless browsers. Photo requests sent are counted by the contact page. **Searches that found nothing** (the words alone, no category or filters) and **not-found paths** (path only, never the query; for everyone, bots included, since probes are worth seeing) go to `search_misses` and `not_found_paths`: tidied, capped in length, at most 200 different values a day (the rest count as "(other)"), deleted after 90 days by the admin's daily job, left out of exports and backups (`NOT_EXPORTED`). Referring hosts are capped the same way. Migration 0018 (hand-written) rebuilds the empty `analytics_daily` with a `detail` column and the new metrics, and adds the two tables. Country and region come from Cloudflare's request data only (validated); never city, never IP. **Tests:** `analytics.test.ts` (12: public items only, Cloudflare's country and region only, referrer hosts cleaned and capped, search words tidied and capped, paths without queries, 90-day purge and never exported, feature use from addresses, fetches/bots/HEAD/failures left out, the pipeline counts after answering and only `/beacon` and `/contact` take POST, nothing IP-shaped recorded); `tests/e2e/beacon.spec.ts` (a real page sends one visit and one view to this site only and stores nothing; the same empty answer for public, hidden, unknown and malformed items; cross-site refused). **Leak crawler:** prints a pacing report; its self-check no longer walks Surprise me (it spent ~40 of the 120 paced shuffles and most of the waiting; see the note below).
4. [x] **Likes** (ANL-03): a like button on the item page and in the feed. One like per visitor per item per day, deduplicated with `HMAC(daily secret, visitor + item)` in `like_dedupe`, purged after 48 h. The daily secret is random, made on the day's first like and **destroyed after 48 h**; the secrets and the dedupe table are **left out of backups and the archive** (otherwise an old backup plus the secret could be used to test every IPv4 address and recover who liked what). "Already liked today" comes from a small check, so the button shows its state with nothing stored in the browser. Hidden and unknown items answer exactly the same (no count, no existence leak). Like counts admin-only unless the Settings switch `like_count_public` is turned on (§16 default, question 8).
       **Step 4 notes (2026-12-03):** core `public/likes.ts`; `GET /like?s=` answers `{"liked":…}` (plus `count` only when `like_count_public` is on) and `POST /like` answers 204, the same for hidden, unknown and malformed items as for a public item nobody liked. Today's secret (32 random bytes, `like_secrets`, migration 0019) is made by the day's first like, which also deletes secrets and hashes older than yesterday; the admin's daily job does the same as a backstop. `like_dedupe` and `like_secrets` are now in `NOT_EXPORTED` (out of backups and the archive). The hash is `HMAC-SHA256(secret, visitor + item id)`; the visitor string is never stored. A like that counts adds 1 to `analytics_daily` (metric like, item, country, region). Liking is limited by the escalating limiter (`like`, D-105); a limited visitor gets "Please try again later." (no numbers, no Retry-After). The check is limited by a rate-limit binding (`LIKE_CHECK_LIMITER`, 120 a minute; over it the answer is just "not liked"). Bots (by user agent) and cross-site posts are never counted. The button (heart, `aria-pressed`, name stays "Like") needs JavaScript, is hidden without it, and gets its state from the server, so nothing is stored in the browser; feed items loaded later are wired as they arrive. Settings has **Likes: show how many likes each item has** (off, §16), Help updated. **Tests:** `likes.test.ts` (5: once per visitor per item per day and again the next day; only a 64-hex hash stored, no address; hidden/unknown/malformed count nothing and answer "not liked"; secrets and hashes gone after 48 hours and never exported, the count stays; the setting is off by default and reaches the public settings only when on); `tests/e2e/likes.spec.ts` (3: liking shows at once and survives a reload with nothing in the browser, counts hidden by default; identical answers for hidden, unknown and unliked items; too many likes get "Please try again later." with no digits and no Retry-After).
5. [x] **Collector records** (ADM-13) in the item editor (the tables exist since M1; there are no screens yet):
   - **Valuations:** date, value (USD, D-57), source, note; the latest is the current estimate, shown in the item list and usable in its filters and sorts (ADM-10).
   - **Provenance timeline:** acquired, gifted, appraised, restored, exhibited, other; date, counterparty, description.
   - **Documents:** receipts, certificates, PDFs; attachable to the item or to one provenance event. PDF, JPEG, PNG, WebP up to 25 MB; photos of documents go through the photo pipeline's metadata stripping (no GPS), PDFs are kept as they are (question 6). Stored in the private bucket (so already in the off-site backups and the archive), always downloaded as an attachment with `nosniff` and a `sandbox` CSP, never shown inline, never public. Deleting goes to the trash for 30 days, like media.
   - Every change is audited, and deleted valuations and provenance entries stay in the item's revision history, from which they can be put back (INV-2).
     **Step 5 notes (2026-12-03):** core `admin/records.ts` and `media/document.ts`; a **Collector records** card under Details in the item editor (`components/CollectorRecords.astro`). **Valuations:** date, value (USD), source, note; the latest by date (then by entry time) is the **current estimate**, shown in the item list as "≈ $…", with a "Current estimate from/to" filter and a "Current estimate" sort (a correlated lookup on the existing `valuations_item_idx`; no new column to keep in step). **Provenance:** acquired, gifted, appraised, restored, exhibited, other; a date that may be just a year or a year and month (old records are vague); counterparty; description. Every add, edit and delete is one batch with an audit entry, bumps `updated_at` and writes a revision whose snapshot now carries `valuations` and `provenance` (optional fields, so older snapshots still parse and restoring one leaves records as they are). **Restore** puts a snapshot's records back in place (upsert by id, later ones deleted), so documents linked to an event stay linked; the history page lists "Added/Changed/Deleted valuation …". **Documents:** PDF, JPEG, PNG or WebP up to 25 MB, attached to the item or one of _its_ provenance events (another item's is refused); the type comes from the first bytes; PDFs are stored unchanged; **pictures are stripped on the server** before storing: JPEG by the strict walk (every APPn/COM goes; only the EXIF orientation is written back as a one-tag block, so a sideways phone photo of a receipt still opens upright), PNG keeps only drawing chunks (text, `eXIf`, `tIME` and unknown ancillary chunks go; an unknown critical chunk or bytes after IEND are refused), WebP drops EXIF/XMP/ICC. Stored in the private bucket under a random key (already in the off-site backups, the archive and item purge since M1), the name made safe with the real extension. Download at `/documents/:id` as an attachment (UTF-8 name per RFC 6266); **the admin pipeline now adds `sandbox` to the CSP of every attachment** (documents, originals, captions, exports), with `nosniff` as before. Removing a document trashes it for 30 days (**In the trash**, Restore); the daily job then deletes row and file. Deleting a provenance event unlinks its documents (they stay with the item). Help: Items gains "Collector records"; Finding things mentions the estimate filter and sort. **Tests:** `records.test.ts` (9: history, estimate and partial edits; delete then restore from history; the item list's estimate column, filter and sort; trashed items refuse records; vague dates; documents kept, stripped (JPEG orientation kept, PNG/WebP metadata gone), refused (SVG, HTML, zip, JPEG with trailing HTML, over 25 MB), linked only within the item, trash/restore/purge with the file deleted; audit counts); `headers.test.ts` (downloads sandboxed, pages not). The leak suite's sentinels in all three tables date from M1. **Checked in the browser** on the local admin: add a valuation (estimate and list column), upload a PDF plus a fake ("evil.pdf", really SVG: refused with the reason), download (attachment, sandboxed CSP, `nosniff`, bytes unchanged), delete (history shows it).
6. [x] **ISBN lookup** (ADM-14): in the item editor, type an ISBN (checksum checked); the **admin Worker** asks Open Library (`/isbn/{isbn}.json`, then the author records; `/api/books` is now marked legacy), so the admin's CSP doesn't change. Only openlibrary.org, no redirects followed elsewhere, size and time capped, the answer validated with Zod. You see what was found and choose what to fill: title, author(s), publisher, year, ISBN as custom fields. Cover images are never added (third-party copyright). Open Library asks for at most 1 request a second and a User-Agent with an app name and contact (question 5). Barcode scanning only if iPhone Safari supports it by then (question 4).
       **Step 6 notes (2026-12-03):** core `admin/isbn.ts`; a **Look up a book by ISBN** card above Fields (`scripts/isbn.ts`). The ISBN is checked (ISBN-10 or -13 check digit; ISBN-10 becomes ISBN-13). The admin Worker asks `https://openlibrary.org/isbn/{isbn}.json` and follows its redirect to the edition **by hand, only within openlibrary.org** (at most 3 hops), then the authors (from the edition, or else its work; at most 5); each answer has an 8 s time limit and a 256 KB cap, is checked with Zod, and its text is cleaned (control and invisible characters, spaces) and capped before it reaches the page, which builds the choices with DOM calls and `textContent` only. The User-Agent names the site and its public address (new admin config `LOOKUP_CONTACT`, `oddacious@` the domain, D-106 (5)); requests are paced 0.4 s apart (Open Library allows 3 a second when identified; 1.1 s without a contact). Covers are never fetched. **Fill in** writes only what's ticked: the title, and the public fields **Authors** (several values), **Publisher**, **Year** (number) and **ISBN**, found by key among live fields (or `key-2` if a retired field holds the plain key) or made the first time, and picked by the chosen category (the item's categories and their parents, one called Books first) unless they already apply. Failures change nothing and say so plainly. Help: Items gains "Looking up a book by ISBN". **Tests:** `isbn.test.ts` (5: check digits; redirect then authors with the right User-Agent, `redirect: manual`, only openlibrary.org, no covers; authors from the work, unknown ISBN is null, bad ISBN refused; off-site redirect, a 300 KB answer, a wrong shape, a 503 and a redirect loop all fail cleanly; fill makes public fields on Books, reuses them, fills only what's chosen, refuses another item's category). **Checked in the browser** with a real lookup (Dune, Ace 2005: title, Frank Herbert, publisher, year, ISBN-13) and Fill in with the title unticked; the local database was restored afterwards.
7. [x] **Grants log** (ADM-17): from a message, **Grant permission** opens a form filled in from it (name, email, item, the photos asked about, intended use, where it will appear, credit line), with terms and notes. **A grant keeps the requester's contact details** (name, email, where used; new `where_used` column) for as long as the grant exists, withdrawn or not, and keeps the conversation it came from (owner, D-106); the grants list is searchable, and each item shows its grants. A message linked to a grant is kept beyond 180 days (CON-06). New: a grant can name several photos (requests can since D-102), and it can be **withdrawn** (date and note), which D-99's revocable permission needs.
       **Step 7 notes (2026-12-03):** core `admin/grants.ts`; migration 0020 (`permission_grants` gains `where_used`, `item_title`, `withdrawn_on`, `withdrawn_note`, `updated_at`; new `permission_grant_media` with photo numbers, its `media_id` set to null when a photo is deleted for good; the one old single-photo column is carried over). A grant keeps the item's title and the photo numbers as they were, so it still reads after the item or photos are gone. **Grants** in the menu: list with search (name, email, item, use, where, credit, terms, notes, why withdrawn); a grant page with Withdraw (date, note) / Undo withdrawal and the edit form; **Grant permission** on a photo request in Messages (pre-filled; one grant per message, an existing one opens instead); **Permission grants** with **Record a grant** in each item's editor. A message linked to a grant is kept past 180 days and can't be deleted (its Delete button is replaced by a link to the grant). Grants are never deleted; withdrawn ones keep their contact details (D-106). Audited as target `grant`. Help: Messages gains "Granting permission". Leak sentinels for the new grant columns. **Tests:** `grants.test.ts` (4). **Checked in the browser:** grant from a message (form pre-filled, one photo unticked), withdraw with a note, search finds the note, Messages shows the link instead of Delete, the item lists it; the local database was restored afterwards. Small known gap: the "Granted on" default is today's date in UTC, so late in the evening (US time) it shows tomorrow; it's editable.
8. [x] **Replies from the site** (D-96; built and tested locally, goes live on staging after owner task O-13):
   - **Out:** you write a reply on the message's page; it goes from `oddacious@{{DOMAIN}}` (Email Sending, DKIM-signed) with Reply-To `reply+<random>@{{DOMAIN}}`, a 128-bit token for that conversation only. Never automatic: only when you press Send. Your personal address never appears. A copy is kept in the conversation.
   - **In:** Email Routing (turned on for the domain, with subaddressing) sends `reply@` to a new, small **mail Worker** (database only, no buckets, no web address). It accepts a message only if the token matches an open conversation **and** the sender is that conversation's visitor address; everything else is refused. It keeps plain text only (HTML turned into text, attachments dropped with a note, size capped), files it in the conversation and sends you the usual short notification. You can **close** a conversation, which kills its address.
   - One new dependency: `postal-mime` (reads emails; MIT, widely used, by the author of Nodemailer, the parser Cloudflare's own docs use).
     **Step 8 notes (2026-12-03, D-107):** core `admin/replies.ts` (send, close, reopen, conversation) and `mail/inbound.ts` (file or refuse, HTML to text, owner notification); migration 0021 (`message_replies`; `permission_requests.last_activity_at` and `closed_at`). Admin: each message has its own page `/messages/{id}` (the message, the conversation oldest first, the reply box, Close/Reopen); the list shows **Reply** / **Conversation (n)** and **New answer**, newest activity first; `MessageCard.astro` shared. Admin config `REPLY_FROM` and `REPLY_ADDRESS` (optional: replying is off without them) and a `send_email` binding limited to the site's address. New **mail Worker** `apps/mail` (`cg-mail-staging`): email-only, database only, its notification secret `NOTIFY_TO`; `deploy-staging.ts` knows `mail`. One new dependency, `postal-mime` 4.2.1 (MIT-0, by the author of Nodemailer, the parser Cloudflare's docs use; MIT-0 added to the licence allowlist as MIT without the attribution clause). ESLint: only the mail Worker may import the mail code. The contact notification now says replying from the admin keeps the owner's address private. Help: Messages gains "Replying from the site". Leak sentinels for both directions of a conversation. **Tests:** `replies.test.ts` (7: sent from the site with a one-off address and only its hash stored; nothing kept when sending fails; an answer filed as text, threaded, owner told with links defanged; HTML to text and attachments dropped; every refusal gives the same words, incl. wrong token, wrong domain, someone else's From, a stranger's envelope, too big, closed; the daily cap; clean-up from the last activity). **Checked locally end to end:** a reply sent from the admin page (the local simulator's copy read right), an HTML answer posted to the mail Worker the way Email Routing would (`/cdn-cgi/local/email`) was filed and the owner notified, a spoofed sender refused, Close shown; the local database was restored afterwards. **Not yet checked:** real delivery both ways, which needs O-13 (below).
9. [x] **Dashboard** (ANL-05, with the owner's extras): date range; total items, items per category (including subcategories); purchase cost and current estimated value per category and in total, value over time; views and likes per item, per category and site-wide; top items; countries and regions (a table, plus a world map drawn from bundled public-domain shapes, PRV-02); top referrer hosts and the share from search engines (D-93); feature use; searches that found nothing; 404s; and a rate-limit summary linking to the panel. Admin-only.
       **Step 9 notes (2026-12-03):** core `admin/dashboard.ts` (`collectionSummary`, `trafficSummary`, `dashboardRange`); **Dashboard** in the menu (`/dashboard`), server-drawn with no script. The collection now: items by status and wishlist, paid, estimated value (latest valuation per item), estimated value at each month end (up to 36 months, from the valuations), a per-category table counting subcategories (each item once), recently added. Visitors, for 7/30/90 days, a year, everything or a custom From–To: visits, item views, likes, share from search engines (of visits from another site), views and visits per day as column charts (`ColumnChart.astro`: thin columns, native hover tooltips, "Show the numbers" table; the colour checked with the dataviz validator in both modes, `--chart`), top items, categories, countries and regions, referrer sites, feature use, searches that found nothing, 404s, rate-limit counts (kind × result, events and distinct visitors; never addresses) linking to Security. Help: new **Dashboard** page. **Tests:** `dashboard.test.ts` (5: range parsing and its limits; categories with subcategories, each item once, cost and value; value by month; traffic for the range only, places, referrers, search share, features, misses, limit counts without any address; search engine hosts). **Checked in the browser** with sample traffic (light and dark), local database restored. **Not built: the world map** (question below).
10. [x] **Privacy page, tests, Help.** The Privacy default gains a statistics and likes section (what's counted, the 48-hour hashed likes, the limits exist and blocks last up to a day, no numbers). Leak suite: like and beacon on hidden items answer exactly as for unknown ones; the dashboard's data never reaches a public page; a check that no IP-shaped value appears in any table except `security_events` (the M6 exit criterion as a test); sentinels for grants, replies, documents and the new tables. Help pages for the new admin screens.
        **Step 10 notes (2026-12-03):** the Privacy default gains **Statistics and likes** (views, visits with the referring site's name only, feature use, searches that found nothing and missing addresses kept 90 days, country and region only, a first-party script that stores nothing; likes as a one-way daily code destroyed after 48 hours, never in backups), likes join the list of limited actions, and the contact section covers replies from the site and the 180 days counted from the last message; the "if the site starts counting visits" line is gone. **If you saved your own Privacy page earlier, it doesn't change: use Restore the default on Pages, or copy the new sections in.** New check `npm run check:no-ip` (`scripts/check-no-ip.ts`), the M6 exit criterion as a test: every text value of every table except `security_events` scanned for IPv4/IPv6 shapes (with a self-check that it catches addresses and ignores times); prints only table and column names. Locally after the e2e and leak runs: clean (43 tables). `--staging` scans a fresh export of staging's database and deletes it afterwards (for the exit test). Leak suite: the dashboard, messages, a conversation, grants and a grant must 404 on the public site exactly like an unknown page, and like checks on hidden items are crawled and scanned (their exact sameness with unknown items is in `likes.test.ts`). Sentinels for grants (step 7) and both directions of a conversation (step 8) were added with their steps. Help: Messages (grants, replying), new Dashboard page.
11. [ ] **Owner exit test on staging, independent security review of M6's changes (fresh context), M6 review.**

**Order and checkpoints:** steps 1–2 first (the limiter is the base for likes), then 3–4 (deploy, so staging traffic starts building up for the exit test), then 5–7, then 8 (needs your owner task O-13), then 9 (needs data from all the others), 10, 11. Each step: local checks and leak suite; staging deploys every two or three steps, with the staging crawl.

### Cost and risk

- **Money:** expected $0 beyond Workers Paid. Durable Objects: one request per search, Surprise me and like (1 million a month included, then $0.15 per million); storage writes only for heavy visitors and blocks (50 million rows a month included). D1: one write per view beacon and like, a few hundred thousand a month at the NFR-04 ceiling of 200,000 page views (50 million included). Email Sending: replies only, a handful a month (3,000 included; still **beta**). Email Routing inbound: free. The map adds about 100 KB to the admin only.
- **Moving parts added:** a fourth Worker (mail), Email Routing on the domain (apex MX and SPF records), a binding from admin to the public Worker's limiter, three or four migrations (two of them table rebuilds of tables with no dependants), one npm package.
- **What can break:**
  - Email Routing changes the domain's apex DNS: it adds MX records and an SPF record that must be merged by hand with today's `-all` (it will then name Cloudflare's mail servers), while Email Sending keeps its own records on `cf-bounce`. The docs imply but don't state that both run on one domain, so step 8 starts with a check on staging's records before production. DMARC stays at reject.
  - Email Sending is beta: a reply can fail; the draft is kept and the failure shown.
  - Shared addresses (offices, mobile carriers) are one visitor: a busy one could get blocked from likes or search; Lift limit is the remedy, and blocks never stop browsing.
  - Like and view counts can be inflated by a botnet; they're vanity numbers, admin-only by default.
  - Open Library may be slow or change format: the lookup fails cleanly and you type the details.

### Security design (for the owner to poke at)

**Data touched.**

| Data                                                                           | Where                           | Who can reach it                                            | Kept                                                                                                   |
| ------------------------------------------------------------------------------ | ------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Visitor address (IP or /64) + recent try times                                 | the visitor's limiter object    | nobody (public Worker internals); admin via Lift limit only | in memory; written only for heavy visitors and blocks, deleted when the window or block ends (≤ 1 day) |
| Block events (IP, network, country, ASN, browser, ray ID, action, tier, until) | `security_events`               | owner (Security page)                                       | 12 months; not in backups or the archive (D-98)                                                        |
| Counts by day, item, metric, country, region, referrer host                    | `analytics_daily`               | owner (dashboard)                                           | indefinitely; in backups; **no IP, no identifier**                                                     |
| Like hashes, daily secrets                                                     | `like_dedupe`, `like_secrets`   | nobody but the like check                                   | 48 h; not in backups or the archive                                                                    |
| Searches that found nothing, 404 paths (visitor-typed text)                    | two small tables                | owner                                                       | 90 days; capped per day; not in backups (question 3)                                                   |
| Valuations, provenance, documents, grants (private and financial)              | existing tables, private bucket | owner                                                       | like items (backups, archive, trash)                                                                   |
| Conversations: visitors' replies, your replies, reply tokens                   | new tables                      | owner                                                       | 180 days after the last message unless linked to a grant                                               |

**Who can reach what new.** Anyone: the beacon, the like button and its check (all public-only, identical answers for hidden and unknown items, rate-limited). Anyone who can send email: the `reply@` address, which accepts nothing without a valid token from the right sender. The owner: everything else, behind Access as today. The public Worker gains writes to three tables (analytics, likes, security events) and still has no path to admin data (ARC-01).

**Abuse cases and answers.**

1. _Inflating likes or views with a script_ → per-visitor limits, one like per item per day, beacon only after 1 s on screen, crawler filter. A botnet can still inflate them: accepted (admin-only numbers).
2. _Filling the analytics tables with junk referrers or 404 paths_ (cheap rows, many addresses) → each day keeps at most a set number of distinct referrer hosts, search terms and 404 paths (the rest count as "other"); values are length-capped and checked for shape.
3. _Using a limit to lock others out_ → limits are per visitor only; no global limits (the contact form's 1,000-a-day ceiling stays the one exception, by your choice).
4. _Running up the Durable Object bill from many addresses_ → $0.15 per extra million requests; Cloudflare's DDoS protection; a billing alert (already planned).
5. _Recovering who liked what_ → the secret dies after 48 h and is never backed up, so old hashes can't be tested against addresses.
6. _Stored script attacks through visitor text shown in the admin_ (emails, referrers, search terms, Open Library data) → shown as escaped plain text only; the admin's strict CSP and Trusted Types stay.
7. _Spoofed or spam replies_ → random per-conversation token, sender must match, closing a conversation kills its address, a daily cap per conversation; unknown mail refused at the door.
8. _The site as a mail cannon_ → nothing is ever sent without you pressing Send; there is no auto-reply (CON-05).
9. _SSRF through the ISBN lookup_ → one fixed host, digits-only ISBN, no redirects elsewhere, size and time caps.
10. _A malicious document_ (a PDF you saved from somewhere) → never rendered by the site: download-only, `nosniff`, sandboxed.

**What fails, and how.** Limiter unreachable → requests go ahead (logged). Beacon or like write fails → that count is lost, silently. Mail Worker error → the sender's mail server gets a refusal (they know it didn't arrive). Email Sending down → reply not sent, draft kept, error shown. Open Library down → "couldn't look it up", type it in. The daily cleanup job fails → the security alert email (as for backups) so retention promises hold.

### Vendor checks (2026-12-02)

- **Durable Objects:** 1M requests and 400k GB-s a month included; SQLite storage is billed per row (50M rows written, 5 GB stored included; the docs gave a January 2026 start and don't confirm it, so I assume it's on); an idle object leaves memory after about 10 s (hibernation), which is why step 1 writes counts for heavy visitors; every alarm set and every delete counts as a row written; idle objects cost nothing; `deleteAll()` also removes the alarm on our compatibility date.
- **D1:** 50M rows written, 25B read, 5 GB included; 10 GB maximum per database, fixed (matters for the 90-day request log, question 2); new: a query returning more than 50 MB fails.
- **Rate-limit binding:** generally available since 2025-09; periods 10 or 60 s only, per location, approximate; no separate price listed.
- **`request.cf`:** country, region, ASN and network name on all plans; the verified-bot flag only with Bot Management.
- **Email:** Routing and Sending are now one product ("Cloudflare Email Service"). Subaddressing (`reply+token@`) is a setting; Routing adds apex MX/SPF/DKIM records; Sending is still beta, 3,000 a month included on Workers Paid, then $0.35 per 1,000.
- **Workers Analytics Engine** (a candidate for the request log): 3 months' retention, fixed; **no way to delete data early**; queried only with an account API token. That argues against putting IP addresses there.
- **Open Library:** `/isbn/{isbn}.json` current, `/api/books` legacy; 1 request a second (3 if identified); User-Agent with app name and contact; not to be used as a data backend.
- **Workers Logs** moved to Cloudflare Observability pricing on 2026-12-01 (base Workers Paid unchanged).

### Questions for the owner (each has a recommendation; I build with it unless you say otherwise)

1. **Search and like limits.** The numbers in step 1's table. **Recommendation:** approve; they're easy to change later.
2. **The 90-day every-request log (D-98's other tier): M6 or M7?** Staging has no real visitors, so a request log built now would only record you and the leak crawler; its value starts on production, which M7 sets up. **Recommendation:** build it at the start of M7, before launch, together with the first detections, so production has logs from its first request. M6 records security events for every limit (step 1). Where it lives is decided then (a separate D1 database is the likely answer: Analytics Engine can't delete early, and D1's 10 GB cap argues against sharing the content database).
3. **Searches that found nothing and 404 paths.** These are words visitors typed and addresses they tried (they could contain anything, even a name). **Recommendation:** keep them, admin-only, counted per day, capped, deleted after 90 days, left out of backups, and said on the Privacy page.
4. **Barcode scanning for ISBNs.** iPhone Safari has not supported the browser's barcode reader so far (I'll recheck when building); a scanning library would be a new dependency for a "may" feature. **Recommendation:** type the ISBN (the iPhone camera's Live Text can copy it from the book); scan only if Safari supports it natively by then.
5. **Open Library User-Agent.** They ask for a contact. **Recommendation:** the site's own public address (`oddacious@{{DOMAIN}}`), never yours; it's already public on the site. Book fields: Author(s), Publisher, Year and ISBN created on Books as **public** fields when you first use the lookup.
6. **Documents.** **Recommendation:** PDF, JPEG, PNG, WebP up to 25 MB; photos of documents stripped of metadata (a receipt photographed at home carries GPS); PDFs kept exactly as they are.
7. **The M6 exit criterion's wording** becomes "no raw IP anywhere in storage outside the security log", following D-98. **Recommendation:** approve (it records what you already decided).
8. **Like counts on the public site.** **Recommendation:** keep them admin-only for now (§16); a Settings switch turns them on.

### Open for the owner (2026-12-03)

- **"A switch to turn the rate limits off" (owner, 2026-12-02 night: they're for visitors once we go public, and shouldn't get in Claude's way).** Measured first: the limits weren't slowing my work, only the staging leak crawl (548 s, up from under 5 minutes), and the crawler's pacing report showed why: searches cost almost nothing (59 searches, 28 s of waiting), all the time went on its own Surprise me walk (120 picks, ~4 minutes waiting), 40 of them in the self-check, which gains nothing from shuffling. The self-check no longer shuffles: locally the crawl went from 341 s to 234 s; on staging (2026-12-03, after the steps 3–4 deploy) from 548 s to **497 s**, of which pacing is now only ~150 s (searches 30 s, the two phases' Surprise me walks 123 s). The rest is simply 6,000 requests (5,265 in phase A) crossing the internet from your home connection; that part isn't the limits. **Recommendation: no off switch.** A switch that turns limits off is a lever an attacker would love and an easy thing to leave off by mistake at launch; the leak crawl would also stop testing the site as visitors get it. If a limit ever does get in the way of real work, the narrow fix is a staging-only exemption for the crawler's own Access service token (never in production, refused by the config check there), not a general switch. Your call when you're back; nothing is waiting on it.

### Open for the owner from steps 8–9 (2026-12-03)

- **World map on the dashboard (ANL-05 "simple map", PRV-02)?** The countries and regions are a table now. A map needs bundled country shapes: Natural Earth (public domain) through the `world-atlas` npm package (ISC), turned into one SVG at build time, about 100 KB on the dashboard only; no new runtime code, no third party at view time. **Recommendation:** skip it until there is real traffic to look at (the table answers "where from" exactly); add it in M7 if you'd like it. Your call.
- **The contact notification still has Reply-To set to the visitor**, so replying to it from your mailbox shows them your own address (the email now says so, and points to replying from the admin). **Recommendation:** keep it until you've used replies from the site for a while, then remove it so your address can't slip out by habit.

### Owner tasks for M6

- **O-13 (step 8): set up Email Routing so answers reach the site.** About 10 minutes. The mail Worker `cg-mail-staging` is already deployed. I checked the domain's records today: the root has `v=spf1 -all` and DMARC `p=reject`; sending (on `cf-bounce`) is set up and stays as it is.
  1. Cloudflare dashboard → **oddacioustreasures.com** → **Email** → **Email Routing** → enable it (Get started). It offers to add records: three **MX** records at the root (route1/2/3.mx.cloudflare.net), a **DKIM** TXT record (`cf2024-1._domainkey`) and an **SPF** TXT record at the root. Accept the MX and DKIM records.
  2. **SPF: there must be only one `v=spf1` record at the root.** Edit the existing root TXT record `v=spf1 -all` so it reads exactly `v=spf1 include:_spf.mx.cloudflare.net -all`, and delete any second `v=spf1 …` record Cloudflare added at the root. (`-all` keeps today's strictness; if Email Routing then reports its records as not configured because of it, tell me rather than changing it.) Leave `_dmarc` and everything on `cf-bounce` alone.
  3. Email Routing → **Settings** → turn on **Subaddressing**.
  4. Email Routing → **Routing rules** → **Custom addresses** → create address `reply-staging` → action **Send to a Worker** → **cg-mail-staging** → save. Leave the catch-all off (drop). No other addresses are needed.
  5. Give the mail Worker your notification address (the mailbox the contact-form emails go to): dashboard → **Workers & Pages** → **cg-mail-staging** → **Settings** → **Variables and Secrets** → add a **Secret** named `NOTIFY_TO` with that address. (Or in a terminal at the repo: `cd apps/mail`, then `npx wrangler secret put NOTIFY_TO --env staging`, and type it.)
  6. Tell me it's done. I'll switch replying on for staging (`REPLY_ADDRESS`), deploy, and we test it: send yourself a message through the staging contact form from another address, reply from the admin, answer it from that mailbox.
  - **Cost:** $0 (Email Routing is free; replies count against Email Sending's 3,000 a month included). **What can break:** a typo in the SPF record could make mail from the domain fail SPF; DKIM still passes, so the contact and backup emails keep arriving, but I'll check the record from outside afterwards.
- Browse staging for a few days during M6 (views, likes, a search that finds nothing), so the dashboard has data for the exit test.
- Add a valuation, a provenance entry and a document to a real item, and try an ISBN lookup on a book.

## M5 Presentation & rights (signed off 2026-12-02)

**Scope (§12):** MED-06 watermark and regeneration, RGT-01–07 (licences, credit, machine-readable rights, "Using my photos", AI crawlers, no right-click blocking), PUB-11 slideshow, PUB-12 static pages, PUB-13 embeds, PUB-14 sharing and search engines (with D-93), MED-11 hotlink protection, §5.7 contact form. Settings page (ADM-15) comes with it: the watermark, licence, pen name and contact switch all live there.

**Exit criteria (§12):** Licensable JSON-LD validates; an embed works on an external test page; a contact email arrives with the spam controls verified.

### Plan

1. [x] Kickoff: this plan, the questions below, vendor checks.
2. [x] Settings page (ADM-15) and licences (RGT-01–03): site name, pen name, default licence, watermark text, slideshow interval, contact form on/off; a default licence per category; licence resolution (item > category, inherited > site; most restrictive wins); licence badge, credit line and footer on public pages; `rel="license"`.
3. [x] Search engines and sharing (PUB-14, RGT-04, RGT-06, D-93): titles and descriptions from each page's own content, canonical URLs, `noindex, follow` on filter/sort/shuffle variants, Open Graph and Twitter tags, schema.org JSON-LD (the item, its images with licence, `acquireLicensePage`, credit and copyright; breadcrumbs), `sitemap.xml` with images, `robots.txt` (production: search welcome, AI-training crawlers disallowed; staging: everything disallowed). The leak suite crawls the sitemap and JSON-LD.
4. [x] Slideshow (PUB-11): "Play slideshow" on every list, full screen, 3–15 s (default 6), pause/play, keyboard, videos play to the end.
       **Step 2 notes (2026-12-01, night):** Settings page in the admin menu: site name, pen name, default licence, watermark on/off and text (with {owner}/{domain} tokens, filled in when photos are made), slideshow seconds, contact on/off; every change audited; invalid values refuse the whole save. The public Worker reads only site name, pen name, default licence, slideshow seconds and the contact switch (PUBLIC_SETTING_KEYS); the watermark text never leaves the admin. Categories get a licence in their Edit panel; items already had an override. Licence resolution in `packages/core/src/licenses.ts` (shared): override, else the most restrictive of the categories' licences (each inherited down the tree, a category with none counting as the site default), else the site default. Item pages show "Photos © {year posted} {pen name} · {licence}" with `rel="license"`; the footer names the default licence ("All rights reserved unless otherwise noted" when that's the default). Also: `npm run check:licenses` (owner's idea, every npm package must be permissive or MPL-2.0; in CI). Tests: `licenses-settings.test.ts` (6).

**Step 3 notes:** descriptions from each page's own words (an item's caption cut at about 155 characters; without one, title, up to three public fields and its category); `noindex, follow` on any address with a query other than a page number, on search results and on the full-screen photo pages; canonical links keep the page number. Item pages carry schema.org JSON-LD: each photo as an ImageObject with `license` (the CC deed, or the Using my photos page for All rights reserved), `acquireLicensePage` (Using my photos; the contact form once built), `creditText` "Photo: {pen name} / {domain}", `creator` and `copyrightNotice`, plus a BreadcrumbList. The JSON is escaped so no text can close its block; the e2e checks still forbid any inline code and now also require every JSON-LD block to parse. `/sitemap.xml` (home, lists, public categories, public items with their largest image; `no-store` so a private item leaves at once) is crawled by the leak suite. `robots.txt` on production: search engines welcome (except /feed, /shuffle, /slideshow, /search, /embed/), eleven AI-training crawlers disallowed, the sitemap named; elsewhere everything disallowed (unchanged). The staging smoke test no longer depends on the site name. Tests: `public-seo.test.ts` (7).

**Step 4 notes:** `/slideshow` plays the list it was opened from (same address rules as the feed): every photo and video of each item in order, on a dark full-screen page. Without JavaScript the item's photos are stacked with previous/next item links; with it, one slide at a time at the Settings interval, videos muted unless "Sound on" and always to the end, Pause/Play, ←/→, Space, full screen where supported; the next item is fetched ahead from the same page and the address follows. "Play slideshow" sits beside "Surprise me" on the home, all-items, category and search pages. **Choice made without asking:** slides are every photo and video of each item, not only covers (an exhibition walk-through); easy to change. Tests: `slideshow.spec.ts` (4, three browsers).

5. [x] Static pages (PUB-12): About, Using my photos (RGT-05), Privacy (PRV-05), editable in the admin (restricted Markdown); footer links.
6. [x] Embeds (PUB-13) and hotlink protection (MED-11).
       **Step 5 notes:** `/about`, `/using-photos` and `/privacy`, linked in every page's footer, edited on the admin's new **Pages** page (migration 0013 `site_pages`; a saved page replaces the default, **Restore the default** goes back). Defaults are drafted from the spec with {owner}, {domain}, {license} and {licenseUrl} filled in; "Using my photos" has a second default for when the site default is All rights reserved. The Privacy default states only what's true today (no cookies, no tracking, no visitor IPs stored, Cloudflare and Backblaze named): **the contact form (step 8) and statistics (M6) must each add a section**. Not legal advice. Fixed on the way: the robots tag made a 404's bytes depend on its query string (caught by the local leak suite's "identical 404" check); the 404 page is now always `noindex`. Tests: `site-pages.test.ts` (4); the three pages and `/slideshow` joined the every-page-type e2e list.

**Step 6 notes:** `/embed/item/{slug}` (first photo, title, credit, licence, link back) and `/embed/category/{slug}` (six latest public items, link back): no scripts, no cookies, `noindex`, links open in a new tab. The public pipeline gives only `/embed/` responses `frame-ancestors *` without `X-Frame-Options`; everything else keeps `frame-ancestors 'none'` and `DENY`, and the admin can never be framed. Hotlink protection on `/media/`: no Referer, our own origin, or a known link-preview/search crawler; anything else 403, decided before the file is looked up, so it reveals nothing about private files. The admin shows the iframe code on public items and on each category's Fields & tags page. Tests: `embed-hotlink.test.ts` (3) and `embed.spec.ts` (the exit criterion, locally: a page on another origin frames both embeds and their photos load, while its direct `<img>` of our file is refused). Test-harness note: Chromium's Local Network Access check blocks a Playwright-faked page from framing localhost, so the "other website" is a real little server on another port. Also fixed: a timing race in the drag-and-drop test (the page's own reload could abort the next navigation).

**Step 7 design (written overnight, to build together; nothing built yet).** The watermark touches the live photo and video pipeline, which today only ever _adds_ files (shared with the importer and the inbox), so it waits for the owner's answer to question 2 and a session where the owner can try it.

- **Drawing:** `apps/admin/src/scripts/photos/process.ts` gains a `watermark` option: after a public size of 800 px or more (and the 1200 px share image) is scaled onto its canvas, the text is drawn bottom-right, small (about 2.2% of the width), white at about 55% opacity with a faint dark shadow so it reads on light and dark photos; the font is a small open-licence font shipped with the admin (which font is a decision for the owner), so every device draws it the same. Sizes under 800 px stay clean (MED-06). Videos: the same overlay drawn on each frame while the public file is re-encoded from the master (D-60), in `video/process.ts`.
- **Which text each file carries:** migration adds `media_variants.watermark_text` (null = none). The effective text for an item is: Settings on/off + text with {owner}/{domain} filled in, unless the item's override says on/off. A photo is _stale_ when any public variant ≥ 800 px carries a different text than the effective one.
- **New uploads:** the item editor, inbox assignment and importer pass the effective text to `processPhoto`; finalize records it per variant (and keeps `watermarked`).
- **Re-making (the job):** an admin page (Tools → Watermark) counts stale photos and videos and re-makes them on the owner's desktop: download the private master, make the public sizes with the current text, upload them through a new **replace** flow (begin with the master's size → parts → finalize swaps the variant rows in one batch and deletes the old public files), one photo at a time, resumable, with progress, safe to stop. Videos the same, slower. The public page never breaks: the old files serve until the swap.
- **Also:** MED-07's creator/copyright metadata uses the pen-name setting instead of the configured default (`env.OWNER_NAME`), so a pen-name change is picked up by the same re-make.
- **Tests:** unit (staleness, effective text, the swap), photo-pipeline e2e harness (a pixel check that the corner is marked on 800+ sizes and not on 400), leak suite (old public keys of re-made files answer 404).

**Step 7 notes (2026-12-02, D-100):** the owner picked the look from samples of their own photos (Inter, white on a faint dark pill; plain white text vanished on light paper). Core: `media/watermark.ts` (which files, layout), `admin/watermark.ts` (effective text, out-of-date list, photo re-make), video re-make in `admin/media.ts`; migration 0014 (`media.poster_time_s`, `media_uploads.replaces_media_id` with ON DELETE CASCADE added by hand, `media_variants.watermark_text`); `SITE_DOMAIN` admin config. Browser: `scripts/photos/watermark.ts` draws it (font shipped in `assets/fonts`, OFL.txt beside it) into photos, posters and, through Mediabunny's per-frame `process` hook, every frame of the public video; the item editor, inbox and importer draw it and report the text at finalize. Tools → Watermark (linked from Settings with the out-of-date count) re-makes photos and videos in the owner's browser. Tests: `admin-watermark.test.ts` (8), a video re-make test, and a photo-pipeline e2e pixel check in three browsers; a real photo run through the built pipeline matched the approved sample. **Not testable locally:** drawing on video frames (Playwright's browsers can't encode H.264), so the owner's first video re-make on staging is the check.

7. [x] Watermark (MED-06): burned into photo derivatives ≥ 800 px (and the share image) and into public videos (re-made from the masters, D-60); per-item override; a regeneration job in the admin (desktop, resumable, with progress).
8. [x] Contact form (§5.7): Turnstile on `/contact` only, honeypot, minimum time, rate limits, plain text with defanged links, `send_email` to the owner with Reply-To; "Request to use this photo" on every item; submissions stored 180 days.
       **Step 8 notes (2026-12-02, D-101):** `/contact` (and "Request to use this photo" under each item, and a footer link) when switched on in Settings and configured. Spam controls in `packages/core/src/public/contact.ts`: honeypot, signed time token, Turnstile verified server-side, 2-a-minute burst limit per visitor (rate-limit binding, nothing stored), daily circuit breaker (30 emailed, 100 stored). Plain text, defanged links, header-safe fields; the owner is emailed from `oddacious@` with Reply-To the visitor; never mail to the visitor. Admin **Messages** page (plain text, delete), nightly 180-day purge. The public pipeline lets only `/contact` take a POST, and only its CSP names Turnstile's origin. Privacy page default gained a contact-form and Turnstile section. Local dev uses Cloudflare's published Turnstile test keys. Tests: `contact.test.ts` (10, Turnstile's network check stubbed), CSP tests, `contact.spec.ts` (3 tests × 3 browsers, Turnstile script stubbed). **Owner task O-12** before it works on staging: the Turnstile widget and the two secrets (done 2026-12-02; a pass must now come from the site's own hostname, and the owner's test message arrived in Messages and by email).

**Step 8 follow-up (2026-12-02, D-102):** the Contact page forks ("What's this about?": a message, or using photos; the photo part shown by `:has()` styling only) and photo requests name the exact photos: "Ask to use this photo" on every photo (carousel, following the slide; full-size view) opens the form with the item's public photos to tick; a pasted link to the site's own item or photo page also works. New table `permission_request_media` and column `permission_requests.about` (migration 0015, hand-written: Drizzle's version rebuilt the table). Email lists the photos with links (the site's own links undefanged); Messages shows thumbnails. "Ask first" on the default Using my photos page now opens the photo choice. Tests: `contact.test.ts` 15 (fork, ticked photos, single-photo items, pasted links, private items read as unknown, `parsePhotoLink`), `contact.spec.ts` 5 × 3 browsers (fork visibility with axe, the photo ticked, the Ask links).

**Leak-suite stalls on staging, found and fixed (2026-12-02):** staging runs kept logging "retrying … (TimeoutError)" on random pages, with waits of about 4.5 minutes. The cause was the crawler, not the site: it lowercased each response once per forbidden marker (about 7,200 of them), so a multi-MB video blocked the crawler for minutes and the requests in flight with it looked stalled. Now each response is lowercased once. Evidence it wasn't the site: the Worker logged no cancelled requests, and 8 minutes of crawl-like traffic (2,189 requests) had no slow answers. A staging run now takes under 5 minutes with no retries.

9. [x] Tests, Help pages, leak-suite additions.
       **Step 9 notes (2026-12-02):** checked every M5 requirement against the tests; added what was missing. **Tests:** the credit line names the licence and links it (`rel="license"`) when it has a licence page, the default names it without a link, and the footer notice (RGT-03); the structured data carries an item's own licence (RGT-04); no right-click, drag or long-press blocking on the item page or the full-size view (RGT-07); embeds and the slideshow of anything non-public give the identical 404. The e2e seed gives one item a CC BY-NC licence. **Leak suite:** every item and category page found brings its embed along (embeds aren't linked from the site, so they were never crawled); new must-404s for the embeds of each hidden sentinel and the hidden toggle item, the hidden category's embed and slideshow; the contact form asked about hidden items (and the hidden toggle item) is scanned for them. **Also fixed:** each photo's structured data now names its own "Ask to use this photo" form as the place to get a licence (`acquireLicensePage`, RGT-04) while the contact form is open; Using my photos otherwise. **Help:** "The public site" now names the contact form and the footer pages, and lists contact messages among what visitors never see.
10. [x] Owner exit test on staging, and the M5 review.
        **Exit test (2026-12-02, passed):** licensable JSON-LD: Google's Rich Results Test (code pasted, since staging is behind Access) found one valid Image metadata and one valid Breadcrumbs on a real item. Embed: **deviation, owner agreed:** on staging an embed inside another website can't be shown, because the browser doesn't send the Access sign-in to a framed page, so Access redirects to its own sign-in page, which refuses to be framed (Access behaving correctly; our page never sees the request). Met instead by the automated test (`embed.spec.ts`: a real second origin frames both embeds and their photos load) and the owner opening the staging embed directly; the real external check moves to the M7 launch list. Contact: the email arrived (step 8); a photo request arrived with its thumbnail and photo links; the third quick message was refused by the burst limit.

### M5 review summary (2026-12-02; exit test passed; signed off by the owner 2026-12-02, including D-103 and D-104)

**Built (steps 2–9), all on staging (deployed from the owner's computer, D-76), each deploy smoke-tested and leak-crawled:**

- **Settings** (ADM-15): site name, pen name ("Oddacious", D-94), default licence, watermark on/off and text, slideshow speed, contact form on/off; every change audited.
- **Licences** (RGT-01–03, D-99): All rights reserved by default with a generous, revocable permission on "Using my photos"; a default licence per category, inherited down the tree, the most restrictive winning; credit line and licence under every item's photos, footer notice.
- **Search engines and sharing** (PUB-14, RGT-04, RGT-06, D-93, D-97): descriptions from each page's own words, canonical addresses, variants kept out of results, Open Graph tags, schema.org data for every photo (licence, credit, copyright, and where to ask: the photo's own request form), breadcrumbs, `sitemap.xml`, `robots.txt` that welcomes search and AI search but not AI training.
- **Slideshow** (PUB-11): any list, full screen, 3–15 s, pause/play, keyboard, videos play to the end.
- **The site's own pages** (PUB-12): About, Using my photos, Privacy, edited on the admin's Pages page (migration 0013).
- **Embeds and hotlink protection** (PUB-13, MED-11): an item or a category on another website, with the code in the admin; other websites can't show the photo files directly.
- **Watermark** (MED-06, D-100): burned into photos 800 px and up, the share image and public videos; per-item override; re-making old photos and videos from the admin (migration 0014). The owner re-made staging's and checked videos.
- **Contact form** (§5.7, D-96, D-101, D-102): asks "a message, or using photos?"; "Ask to use this photo" on every photo ticks it in the form; Turnstile (hostname checked), honeypot, minimum time, 2 a minute per visitor, a daily cap; stored in the admin's **Messages** with photo thumbnails, the owner emailed with links (migration 0015).
- **Help:** Settings, Pages and Messages pages; "The public site" covers embeds, the contact form and what visitors never see.
- Fixed along the way: the leak crawler's "stalls" (it blocked itself checking big videos), the crawler's retry not covering slow bodies, Turnstile's error 110200 (hostname missing from the widget), structured data still pointing "get a licence" at Using my photos.

**Tests:** 440 unit tests, 392 e2e tests in three browsers (7 skipped), the leak suite clean locally and on staging (latest staging crawl: 5,264 + 737 requests, no leaks, under 5 minutes). The leak suite now also crawls every embed and checks hidden items through embeds, slideshows and the contact form. Migrations 0013–0015 applied on staging.

**Deviations:**

- The external-website embed check is deferred to M7 (owner agreed): staging's Access sign-in can't reach a page framed by another site. Met meanwhile by the automated test with a real second origin.
- CON-03's "3 an hour per visitor" became a back-off per visitor on every message (D-103, below), and past 30 a day only the emails pause.
- The admin inbox is read-and-delete; replies from the site and the grants log are M6 (D-96).
- Deploys ran from the owner's computer (D-76); CodeQL, gitleaks and ZAP run on the first CI build after GitHub returns.

**Owner exit test:** passed 2026-12-02: Rich Results Test valid (Image metadata, Breadcrumbs); the staging embed opens directly; contact message, photo request and the burst limit all worked, with the emails.

**Follow-up after the exit test (2026-12-02, D-103, owner request):** the contact form slows each visitor down on its own: two messages a day free, then each further one waits twice as long (1 minute, 2, 4 … up to a day); an IPv6 visitor counts by its /64 network. Every attempt, sent or refused, is a security event (D-98's 12-month tier, brought forward for the contact form only; migration 0016 `security_events`), and the back-off reads its counts from those events. New admin **Security** page: "Limited right now" (who, until when, why) with **Lift limit**, and every attempt, newest first, or one visitor's. Past 30 a day only the emails pause (one notice); nobody is refused because of someone else (a far ceiling of 1,000 a day stays against floods). Visitors are never told how long they must wait or what the limits are: every limit answers the same "try again later" (owner's rule). Kept out of backups and the archive, deleted after 12 months, on the Privacy page (its "IP never stored" line corrected). M6's metrics get a rate-limit panel. Tests: 8 more in `contact.test.ts` (visitor key, schedule, one visitor not slowing another, who and why recorded, burst noted once a minute, Limited right now and Lift limit, 12-month deletion, never exported); the leak suite plants a security-log sentinel. Checked by hand on the local admin (list, history, Lift limit, phone width).

**Surprise me limits per visitor (2026-12-02, D-104, owner request):** spinning again and again is the point, so Surprise me now has its own, much looser limits, per visitor: no more than 3 in 5 seconds, 60 in 2 minutes or 300 in 10 minutes (sliding windows; refused tries don't count). Before, it shared search's one site-wide key (D-53), so one busy visitor could stop everyone's surprises. Cloudflare's rate-limit binding only counts per 10 or 60 seconds, so the counting is a small Durable Object per visitor (`ShuffleLimiter` in the public Worker) that keeps the times in memory and never writes to storage, so nothing about a visitor is kept (Cloudflare docs, read 2026-12-02: an object that never writes leaves nothing behind; idle objects aren't billed). Same generic "try again later" as every limit (D-103). Tests: 6 unit tests for the windows; e2e checks the refusal says nothing about the limits and that refusals don't count; the leak crawler spaces its shuffles 2.1 s apart and treats a shuffle still refused as a failure. Privacy page: says Surprise me and the contact form are counted in memory for a few minutes, without numbers. New infrastructure, no new package: one Durable Object class (within Workers Paid: 1 million requests a month included).

**Still for the owner:** pick the site name and write the About text if not done yet (O-09); if you saved your own "Using my photos" text before D-102, its "ask first" link still opens the plain contact form. At M7 on the production domain: Disallow AI Training (O-06), Search Console and Bing (O-07), a Turnstile hostname for the real domain, the external embed check. **Next:** the M6 kickoff (above).

### Vendor checks (2026-12-01)

- **AI-crawler blocking (§14 item 10), changed:** Cloudflare's **Block** option for AI bots now also blocks the mixed-use crawlers **Googlebot, Bingbot and Applebot**, which would stop search indexing (against D-93). The separate **Disallow AI Training** option adds robots.txt rules (for example `Google-Extended`) and keeps search crawling. So O-06 should use **Disallow AI Training**, not Block. Cloudflare's "managed robots.txt" is being replaced by "Bot Preference Sync". (Cloudflare blog: "Have it both ways", and the managed robots.txt docs.)
- **Google "Licensable" (§14 item 13):** either `license` or `acquireLicensePage` makes an image eligible; Google's examples also use `creditText`, `creator` and `copyrightNotice`. Markup is needed on every page where the image appears. Google's testing tools need a page they can reach, so on staging (behind Access) the check uses the Rich Results Test's **code** input (question 6).
- **Turnstile CSP:** `https://challenges.cloudflare.com` in `script-src` and `frame-src`, on `/contact` only (CON-07). Unchanged.
- **Email (§14 item 5):** a `send_email` binding delivers to **verified destination addresses**; those sends don't count against sending quotas. The contact form sends only to the owner, so the destination address must be verified in the Cloudflare dashboard (owner task below). The sender is an address on the onboarded domain (D-58).

### Questions for the owner (each has a recommendation; I build with it unless you say otherwise)

1. **Site name.** Pages still say "Collection Gallery" (a placeholder). It becomes a setting. **Recommendation:** you pick it; until then it stays the placeholder. ("Oddacious Treasures", to match the domain?)
2. **Watermark.** Text "© Insignificant Nobody · oddacioustreasures.com", small and semi-transparent in the bottom-right corner, on photos 800 px and up and on videos. Existing photos (763) and videos (79) are re-made by a job in the admin on your desktop (about 1–2 hours, safe to stop and resume). The text is drawn with a small open-licence font shipped with the admin, so it looks the same whichever device runs the job. **Recommendation:** yes to all.
3. **All Rights Reserved categories.** RGT-02 seeds **Books** with All Rights Reserved (covers are other people's artwork). Which other categories show third-party artwork (posters, comics, packaging, art prints, banknote designs)? **Recommendation:** Books now; you set others on each category's page (a licence setting appears there).
4. **AI crawlers (vendor change above). Decided 2026-12-02 (D-97): disallow training, allow AI search.** Use Cloudflare's **Disallow AI Training**, not **Block**, and list the AI-training crawlers in our own `robots.txt`; search engines stay welcome. **Recommendation:** approve (amends O-06 and RGT-06).
5. **Where contact messages go besides email.** §5.7 stores them (180 days) for the admin inbox, which is M6 (ADM-17, with the grants log). **Recommendation:** a simple inbox in M5 (read, delete), the grants log in M6.
6. **Exit tests behind Access.** Staging is behind Access, so Google can't fetch it and an outside website can't frame it. **Recommendation:** validate the Licensable markup by pasting a staging item page's HTML into Google's Rich Results Test (code tab), and test the embed from a test page on another origin whose browser carries the staging access token; the real-world checks repeat on production in M7.
7. **Contact address** (D-28): where should permission requests arrive? It can be the same address as your admin login. Stored as a secret, never in the code.
8. **Static page text.** I draft **Privacy** and **Using my photos** from the spec for you to edit (not legal advice). **About** is yours to write (O-09), with an optional portrait or hero image.

### Owner requests (2026-12-01, night): metrics and security logging

**Metrics → M6** (already planned there as ANL-01–06: views, likes, geography, dashboard). Added to M6's list: views per item and per category, likes, use of features (Surprise me, shuffle, slideshow, filters, search, embeds, "Request to use this photo"), plus anything the owner adds later. **Rate-limit panel** (owner, 2026-12-02, D-103): who is rate-limited right now, for how long, and why, with Lift limit; it takes over the "Limited right now" list on the admin Security page. Proposed extras: top referrer hosts, searches that found nothing (to see what people look for), 404s, and the share of visits from search engines (D-93). All aggregate, no cookies (INV-3), as ANL already requires.

**Security logs with IP addresses: decided 2026-12-02 (D-98; INV-3 amended): every-request detail 90 days, security events 12 months; designed and built with the telemetry (M6/M7).** Original proposal, kept for the record: The owner wants detailed logs to build abuse detections on, including IP addresses, for security only: never for marketing or sale (GDPR recital 49 recognises network and information security as a legitimate interest). Today invariant 3 and PRV-03/PRV-04 say raw IPs are never stored. Proposal for the owner to confirm (then recorded in §13, with the invariant amended):

- A separate **security log** (its own table or store), written only for security-relevant events: admin requests and their Access identity, refused requests (403/405/429), rate-limit hits, contact-form submissions and Turnstile results, hotlink refusals, unusual request patterns. Not ordinary page views: those stay in the IP-free analytics.
- Holds the IP, user agent, path and time; kept a fixed short time (proposal: **30 days**), then deleted automatically; never shown publicly, never joined to analytics, admin-only.
- The privacy policy says so plainly: what's logged, why (security), how long.
- Backups: either left out of the B2 backups (so the 30 days really ends) or kept only as long as the backup retention. **Recommendation:** left out.
- Where: **M7 (hardening)** sets up the log and the first detections; or a separate milestone after M7 if it grows. **Recommendation:** M7.

Until the owner confirms, nothing stores IPs (the invariant stands).

### To talk about later (owner, 2026-12-01)

- **Software licence vs content licence.** They are separate already: content uses the default licence in Settings (with category and item overrides), and the owner may switch it to All rights reserved; the repository has no licence file, so the code is all rights reserved by default. Whether to open-source the code (and under which licence) is a separate decision. Checked 2026-12-01 from the SBOM: every package the live site uses (165) is permissively licensed (MIT, BSD, Apache-2.0, ISC, BlueOak, CC0), so nothing obliges publishing the source; the MPL-2.0/LGPL ones are build or test tools, or mediabunny, which runs only in the owner's admin (MPL is file-level and we change none of its files). **M7 launch checklist:** ship a third-party notices file (generated from the SBOM) to keep the permissive licences' copyright notices.

### Owner tasks for M5

- **Turnstile:** create a widget for the staging public hostname; send me the site key, and put the secret key in as a Worker secret (I'll give the exact command).
- **Verify the contact address** as an Email destination in the Cloudflare dashboard (steps when we get to step 8).
- Answer the questions above; write the About text (O-09).
- At M7, on the production domain: AI crawlers set to **Disallow AI Training** (O-06, amended), Google Search Console and Bing Webmaster Tools (O-07, D-93); show an item and a category embed on a real other website and check they load (M5 exit criterion, deferred from staging because Access blocks framed pages).

## M3 Organization & discovery (signed off 2026-12-01)

**Scope (§12):** PUB-02/03 layouts, filters and sorts; ADM-07 to ADM-12 (tags, custom fields, bulk, admin filters, wishlist, parting); PUB-09/10 Surprise me and shuffle. **Exit criteria:** all ACs pass; the leak suite covers the new fields.

**Decided:** the twelve M3 questions (answered 2026-11-29, `docs/M3-QUESTIONS.md`) are D-78 to D-86; the name rules from the same day are D-77; the kickoff questions A and B are in D-79 and D-87.

**Answered 2026-12-01:** A, several values: yes, a "several values" option on text fields (in D-79). B, private notes: yes, a built-in admin-only Notes box on every item (D-87).

**Not needed from the owner:** no accounts, DNS or payments. Optional: once step 3 is live, set up your fields (which categories use "Author", "Weight (g)" and so on) in the new editor.

**Cost:** within the included D1 reads and Worker requests even at 5,000 items (filters and the shuffle read one list per request; admin search scans at most a few thousand rows). No new paid feature.

### Plan (one local branch per step while GitHub is down; each deploys to staging per D-76 and gets a leak-suite run)

1. [x] Kickoff docs: D-77 to D-87, this plan (2026-12-01).
2. [x] Custom field data (migration 0009, 2026-12-01): fields defined once with a retired flag; `category_fields` (category picks a field, inherited by subcategories); number (decimal), date (day, month or year precision) and several values for text fields (D-79); the private `items.notes` column (D-87); field values in revision snapshots; leak sentinels for an admin field, a retired public field, a value that no longer applies and the notes column. Staging holds only the leak suite's one test field, so the table can be rebuilt safely.
3. [x] Field editor (ADM-08, D-78/79; 2026-12-01): define, rename, retire, change type (only when every value converts), make public (confirm with a count); each category picks its fields and their order. Item editor shows each applicable field once; values that no longer apply are kept, hidden, private. Spreadsheet (IMP-06) gains one column per field, and the M2 rename case is fixed (renaming `x` to `y` and adding a new `x` in one batch must create the new item).
4. [x] Public custom fields (2026-12-01): on the item page and in the public search index (PUB-04, PUB-08), re-indexed when a field changes visibility, is retired or a category's picks change. Leak suite: admin, retired and no-longer-applying values never appear.
5. [x] Tag manager (ADM-07, D-84; 2026-12-01): rename (old address redirects), merge (in each item's history), trash for 30 days with the daily purge; hashtag rules follow renames and merges. Reworked after the owner's exit test (D-90): one Rename box that offers to combine with a tag that has the name, Unused tags removed outright, Find a tag, and tag suggestions and "Did you mean…?" in the item editor. Then **suggested tags per category** (D-91, migration 0012): a list on each category's Fields & tags page, shown as one-click buttons on its items (subcategories inherit) in the editor and the review queue; never applied on their own. Leak sentinel: a suggestion on the public test category. Tests: `admin-category-tags.test.ts` (6). Then **tags A–Z everywhere** (D-92, `tag-order.ts`; tests in `tag-order.test.ts`), and the bulk "Remove a tag" dropdown lists only the ticked items' tags. Fix (owner report): on pages without the save bar (Categories, Fields & tags), an action no longer saves other forms along with it; if another form has unsaved typing, the owner is asked by name before a reload would lose it, and saying no opens that form. In the item editor a failing section is opened so its message shows. Test: `independent-forms.spec.ts`.
6. [x] Admin list (ADM-10/11/12, D-80, D-85; 2026-12-01): every filter and sort from D-85, admin text search (a plain admin-only query, no second search index), the "missing alt text" report (ADM-03), the wishlist section and "I got it", open to parting.
7. [x] Bulk actions (ADM-09, D-85; 2026-12-01): add and remove tags and categories, set status, watermark and licence overrides (saved, effective in M5), trash; ticked items only, 50 per request.
8. [x] Public views (PUB-02, D-81; 2026-12-01): List and Masonry next to Feed and Grid; lazy images with no layout shift.
9. [x] Public filters and sorts (PUB-03, D-82; 2026-12-01): several categories (any) and tags (all), posted month range, public choice and number fields; the sorts including category grouping and "best match" on search; the tag list; all in the address.
10. [x] Surprise me and shuffle (PUB-09/10, D-83; 2026-12-01): `/shuffle/{code}`, seeded order over the scope's public URL names, no-JS path, rate limit, never cached, the spin.
11. [x] Desktop drag-and-drop for categories and photos (D-86; 2026-12-01); the buttons stay as the keyboard path.
12. [x] Tests (2026-12-01; built step by step): every AC as an automated test where feasible; e2e and axe for the new views, filters and admin screens; the leak suite covers every new field, list, filter option, tag-list entry and shuffle order (exit criterion).
13. [x] Documentation (D-88, owner request 2026-12-01; done 2026-12-01): the owner's handbook in `docs/guide/` (plain-language how-tos for everything in the admin), shown in the admin under **Help** with contents, links and a search box; M3 features documented with each step, then one pass for M1, M2 and M4. Plus a maintainer guide in the repo (how it fits together, run/test/deploy including D-76, an index of runbooks and decisions).
14. [x] Owner exit test on staging (2026-12-01: fields, filters, views, shuffle, bulk, tags; the tag test led to D-90–D-92 and the forms fix); M3 review below, signed off 2026-12-01.

**Step 2 notes (2026-12-01):** migration 0009 is hand-written: D1 enforces foreign keys during migrations and dropping `field_definitions` would cascade into the values, so both tables are copied aside, dropped dependent-first and rebuilt. Tried on old-style data (two categories with the same field key): every field, pick and value kept, the clashing key got the field id appended, `foreign_key_check` clean. Values now RESTRICT deleting their field (D-78 in the database). Revision snapshots stay version 1 with optional `notes` and `fieldValues`, so older revisions still load; restoring one from before M3 leaves notes and values alone. Notes are in the item editor (Private records), revisions and the spreadsheet (`notes` column). Leak sentinels: a notes marker, an admin field with two values, a retired public field and a public field the item's categories don't pick. Owner override (2026-12-01): M3 started before the M2 exit test, which can run any time.

**Step 3 notes (2026-12-01):** **Fields** page (menu): define a field (name, type, choices, several values); its page renames it, changes its type (refused with examples unless every value converts; values rewritten in the new form), edits choices (a choice in use can't be removed), makes it public behind a confirmation naming how many public items will show it (the count is re-checked on the server), retires or brings it back, and deletes it only while it holds no values. **Categories → Fields** per category: pick, order (↑/↓, also the keyboard path for D-86) and remove; inherited picks are listed. **Item editor → Fields** card: each applicable field once, inputs by type (several-value fields get one box per value plus an empty one; yes/no and choices are menus), "N values from fields that no longer apply are kept" note; saving categories now reloads the page so the card follows them. Values are stored canonically (numbers as plain decimals, `1,234.50` → `1234.5`; dates as YYYY, YYYY-MM or YYYY-MM-DD; yes/no as 1/0; links normalized, http(s) only). **Spreadsheet:** one `field:<key>` column per live field (several values "; "-separated), applied after the row's categories so a row can add a category and fill its fields; unknown, retired or non-applying fields are errors in the preview. **M2 rename case fixed:** a row without an ID reusing a URL name another row of the batch gives up, or any old (redirecting) URL name, is now an error in the preview instead of quietly updating the renamed item. Checked in the browser on the local admin: create, pick, bad value message, save, history entry, the public-count button. Tests: `admin-fields.test.ts` (15). **Beeping:** the seeded test video's audio was a tone and WebKit on Windows ignores `volume`, so the clip was rewrapped with silent AAC frames (`tests/e2e/fixtures/make-silent-video.ts`); the shared e2e `test` also sets every media element to volume 0.

**Step 4 notes (2026-12-01):** item pages show a short list of facts (`.item-fields`) with only fields that are public, live and apply to the item, in the editor's order (yes/no as Yes/No; links as host and path, `rel=nofollow noopener noreferrer`; long text keeps its line breaks). Migration 0010 rebuilds the FTS5 `search_index` with a `fields` column (an FTS table can't gain a column) and refills it; the column holds the same public, live, applicable values (no yes/no) and is weighted like tags. Re-indexed in the same batch when a field changes visibility, is retired or restored, a type change rewrites values, a category's picks change (every item under it) and, as before, when an item's values or categories change. The e2e seed has two public meteorite fields (one inherited by Pallasites), an admin-only field whose name and value are leak markers, and a notes marker; the leak crawler also searches "retired", "unpicked" and "notes". Tests: `public-fields.test.ts` (3: order and filtering; every hiding change removes it from search at once; type change), an e2e test on the real item page and search. Fixed in passing: the backup restore's search-index rebuild had its own copy of the row SQL and missed the fields column; both now use one definition (`SEARCH_ROW_SELECT` in `db/search.ts`), with a test that a rebuild gives exactly the live rows.

**Step 5 notes (2026-12-01):** **Tags** page (menu): rename (the tag keeps its id, so items are untouched; the old address is kept in the new `tag_redirects` table, used by the tag filters in step 9), merge into another tag (in chunks of 50 items, each item gets a history entry and an audit line; running it again finishes an interrupted merge; the merged tag's addresses redirect to the target), delete to the trash (migration 0011: `tags.deleted_at`), restore, delete permanently; the daily job purges tags 30 days in the trash. Hashtag rules follow renames and merges. A trashed tag shows nowhere: item pages, search, the editor, the spreadsheet and revision restores; editing an item's tags keeps its links to trashed tags so a restore puts them back, and typing a trashed tag's name is refused with "restore it first". Leak sentinel: a trashed tag on the public test item. Checked in the browser (rename). Tests: `admin-tags.test.ts` (6). **Note:** while GitHub is down, I check each step on the local admin and deploy it to staging (D-76); the shell here ignores `set -e`, so check scripts now chain with `&&`.

**Step 6 notes (2026-12-01):** the item list has a "Search, filter and sort" panel (a plain GET form, so every filtered list is a link; `admin/item-list.ts`): admin search over title, description, notes, original caption, URL name, every field value, tag and category names (`instr`, so `%` and `_` are plain text; never the public index); category with subcategories, tag, open to parting (also a "Parting" badge), missing alt text / photo / category (the ADM-03 report), purchase price and date ranges, posted range by year or month, one custom field (contains, or has any value); sorts by last changed, created, posted, title, price, purchase date, either way, empty values last; the page count shows the total. Values that don't make sense in the address are ignored, never an error. **"I got it"** on a wishlist item (`admin/wishlist.ts`, D-80) makes a new draft with the title, description, notes, categories, tags and applying field values, no photos, and moves the wishlist entry to the trash; it then opens the new draft. Notes are copied too (D-80 predates the Notes box). Tests: `admin-item-list.test.ts` (7). Checked in the browser on the local admin.

**Step 7 notes (2026-12-01):** the bulk bar is one "Choose an action" menu: publish, make private, back to draft, add or remove a category, add or remove a tag (with the existing tags offered as you type), set the watermark or the licence (saved now; a note says they take effect when M5 builds them), move to trash. Ticked items only, 50 per request; each item succeeds or fails on its own and the message lists what was skipped and why (no photo, no category, a public item's last category, a trashed tag). Removing a public item's last category is refused for that item. Tests: `admin-bulk.test.ts` (5). Checked in the browser (tick, add a tag).

**Step 8 notes (2026-12-01):** the view switch has Feed, Grid, List and Masonry on all items, categories and search (`?view=`; defaults unchanged). **List:** small cover, title, posted date, category names (cards now carry them). **Masonry:** native `display: grid-lanes` where supported; elsewhere `scripts/masonry.ts` makes an 8 px-row grid and sets each card's `data-span` from its height, which the stylesheet turns into a span (128 generated rules), so pages carry no style attributes (the e2e page check requires none; an earlier version set `element.style` and was caught by it); without either, plain CSS columns. Covers keep the height their width/height attributes reserve (no `aspect-ratio` override), so nothing jumps. Checked in the browser at desktop and phone width. Tests: the new views are in the every-page check (headers, axe, privacy, no inline styles), plus "masonry cards never overlap and read left to right" and the list view's date and categories.

**Step 9 notes (2026-12-01):** a "Filter and sort" panel (a plain GET form; `components/FilterPanel.astro`) on all items, category and search pages: categories (any of them, subcategories included; on a category page its subcategories), tags (all of them; used on public items, most used first, top 20 then "More tags", with a small search box from `scripts/filters.ts`), posted months, public choice fields (values in use) and number fields (a range), sort (newest, oldest, title A–Z/Z–A, by category; "best match" on search). All in the address (`cat`, `tag`, `from`, `to`, `f.<key>`, `f.<key>.min/.max`, `sort`), carried into item links, the feed and positions, so a filtered list's feed stays in that list. Field filters use the same rule as the item page (public, live, applies to the item), so filtering can never reveal a hidden value. Sort by category orders by the category tree inside the query (a recursive key, no list of values sent); positions for any sort come from one `ROW_NUMBER()` query. An old tag address answers 301 with the renamed tag (D-84; the seed renames "Space rock"). Tests: `public-filters.test.ts` (5) and three e2e tests.

**Step 10 notes (2026-12-01):** "Surprise me" on the home page and every list (it shuffles that list, filters included) goes to `/shuffle`, which picks a random 8-character code and redirects to `/shuffle/{code}?n=1`, which redirects to the item page in shuffle mode (`?shuffle=&n=`). The order is a seeded Fisher–Yates over the scope's public items, sorted by id first (`core/public/shuffle.ts`): the same code always gives the same order (reload, shared link), no repeats until the scope is shown, then a fresh order that never starts with the last item shown (a unit test caught an edge case with two items: rounds are now computed in sequence against the order actually shown). The item page shows "Another surprise" (`n+1`), and its feed walks the same order. Both routes are rate-limited (the shared limiter, key `shuffle`) and `no-store`; nothing is stored, no cookies. The spin is a half-second flicker through covers already on the page, skipped under reduced motion (`scripts/surprise.ts`). The leak crawler no longer follows `/shuffle` links (each makes a new code; "Another surprise" counts up forever) and instead walks a fixed code for 20 picks over everything and over the leak-test category. Tests: `public-shuffle.test.ts` (6), two e2e tests, the shuffle-mode item page in the every-page check.

**Step 11 notes (2026-12-01):** with a mouse (precise pointer, no touch), category rows and an item's photos can be dragged into a new order; a row only moves among its siblings, and on drop the new order is saved through the same calls as the ↑/↓ buttons (other edited cards are saved first, then the page reloads). With touch nothing is draggable; the buttons stay everywhere and are the keyboard path (D-86). Code in `scripts/api.ts` ("drag and drop"). Checked in the browser (categories dragged and back, photos draggable). Test: `drag-order.spec.ts`, which serves the real built admin script with the admin security headers, drags categories and photos and checks the saved orders, a drop in place saves nothing, and nothing is draggable on the iPhone project.

**Step 12 notes (2026-12-01):** the tests were written with each step (see the step notes). Coverage of the exit criterion ("the leak suite covers the new fields"): sentinels for notes, an admin multi-value field, a retired public field, a no-longer-applying public field and a trashed tag on the public test item; the crawler scans every list page with its filter panel and tag list, walks a fixed shuffle code, and searches for every marker; unit tests check that a private or non-applying field value can't be filtered for or offered. Totals at the end of step 11: 377 unit tests, 293 e2e tests in three browsers, both leak phases clean locally and on staging.

**Step 13 notes (2026-12-01):** the owner's handbook is 14 pages in `docs/guide/` (all milestones so far, not just M3), shown in the admin under **Help** (`/help`: contents and a search box; `/help/{page}`), rendered with the restricted Markdown renderer, which gained an optional `linkBase` so links between pages work (public text passes none). Pages link as `page.md`, which works on GitHub and in the app. `scripts/check-help.ts` (part of `npm run lint`) fails on a missing title, a broken link, a page missing from the contents, or Markdown the renderer can't show. The maintainer guide is `docs/MAINTAINING.md`.

### M3 review summary (2026-12-01; exit test passed; signed off by the owner)

**Built (steps 2–13), all on staging (deployed from the owner's computer, D-76), each deploy smoke-tested and leak-crawled:**

- **Custom fields** (D-78, D-79): defined once, picked per category (inherited down the tree), seven types, several values for text, public or private (public needs a confirmed count), retire instead of delete, type changes only when every value converts, values in history and the spreadsheet; public fields on item pages, in search and as filters, never showing values that don't apply.
- **Private notes** on every item (D-87).
- **Tag manager** (D-84, D-90): one Rename box (a taken name asks to combine; the typed name wins), old addresses redirect, combining is in every item's history, trash for 30 days (unused tags removed outright), rules follow; the item editor suggests existing tags and asks "Did you mean…?". Tags are case-insensitive (matched by address).
- **Suggested tags per category** (D-91): one-click buttons in the item editor and the review queue, inherited by subcategories, never applied on their own.
- **Tags A–Z everywhere**, ignoring capitals and accents (D-92); the bulk "Remove a tag" list shows only the ticked items' tags.
- **Admin list** (D-85): search over everything, filters for category, tag, parting, missing alt text/photo/category, price, dates and any field; six sorts; **"I got it"** for wishlist items (D-80); **bulk actions** for status, categories, tags, watermark, licence, trash.
- **Public site:** Feed, Grid, **List** and **Masonry** views (D-81); **filters and sorts** in the address (D-82); **Surprise me** and shuffle mode with a code in the address, no repeats, no cookies (D-83).
- **Desktop drag-and-drop** for categories and photos (D-86).
- **Help in the admin** with the owner's handbook (14 pages, searchable) and a maintainer guide (D-88).
- Fixed along the way: D1's 100-value limit (admin list 500), the M2 spreadsheet rename case, the restore's search rebuild missing the fields column, a backup retry for R2 listings, the test video's beeping, and (from the exit test) renaming back over an empty tag, old tag links shadowing a new tag, and a hidden "another section couldn't be saved" error on the Categories page (only the item editor now saves other sections; elsewhere the owner is asked by name).

**Tests:** 393 unit tests, 323 e2e tests in three browsers, the leak suite clean locally and on staging (latest staging crawl: 4,675 + 536 requests, no leaks). Migrations 0009–0012 applied on staging.

**Deviations:** M3 was built before the M2 exit test (owner's call, 2026-12-01); deploys ran from the owner's computer (D-76) because GitHub is suspended, so CodeQL, gitleaks and ZAP will run on the first CI build after it returns. Notes are copied by "I got it" (D-80 predates notes). Masonry uses stylesheet rules per row span (no style attributes).

**Owner exit test:** passed 2026-12-01. **Still open:** the M2 exit test (re-run the import for the videos, CSV round trip, archive), and CI (CodeQL, gitleaks, ZAP) once GitHub is back. **Next:** the owner signs off M3, then the M5 kickoff (M4 is done); D-93 adds search-engine work to M5.

## M2 Import / export (signed off 2026-12-01)

Kickoff approved 2026-11-27 with the recommended answers (D-69 to D-72): import into staging now and move to production at M7 with the restore tooling; the import runs in the admin on the owner's desktop, resumable and idempotent; videos over 120 s imported as their first 120 s and flagged; Instagram's downsized photos imported as they are; Claude drafts the import plan file (reading the remaining captions with the stop-and-ask rule) and the owner reviews it. D-42 and D-62 settled the caption, hashtag, title and review rules earlier.

**Exit criteria (§12):** the owner's real Instagram export imports as drafts with no duplicates on re-run; CSV round trip works; full archive downloads.

### Plan (one PR per step; each goes through CI and staging)

1. [x] Kickoff docs: D-69 to D-72, this plan.
2. [x] Import plan file: format in the repo (`@cg/core/import`, `packages/core/src/import/plan.ts`: matched by Instagram timestamp; import / skip / maybe-skip, title with confidence, note, duplicate group, caption edits); content drafted by Claude 2026-11-27 for all 453 posts (438 import, 13 maybe-skip, 2 skip; all 79 videos ≤ 60.2 s) and kept next to the export, never in the repo; owner reviewing the sheet.
3. [x] Data (migration 0007, only new columns and a new table): `items.import_key` (unique; `ig:<timestamp>:<SHA-256 of the first file as stored>`), `media.source_hash`, `hashtag_rules` (hashtag → category and/or tag, lower case, dropped with its category); the leak suite forbids every import key and source hash, and its sentinels carry marker values (set by UPDATE so staging gets them too). Unit tests for the constraints.
4. [x] Importer in the admin (`/import`, 2026-11-27): the export zip is read piece by piece (central directory, ZIP64, CRC-checked; `@cg/core/import`), so a multi-gigabyte export never has to fit in memory; `posts_N.json` and `reels.json` read for captions, timestamps and media paths only; each post → `POST /api/import/items` (new draft through the normal create path with its import key and the plan's review flags in `items.import_review`, migration 0008; or the existing draft to resume; or left alone if trashed) → each file it doesn't have yet through the photo or video pipeline, finalized with its source hash; the reel's `.srt` becomes its captions; captions cleaned (D-42/D-62) and Markdown-escaped; plan skips honoured; trial run of the first N posts; wake lock; stop between files; per-post report. Tried locally with a made-up export: 3 drafts + 1 skip, re-run added nothing, a deleted file was added back on the next run, device data in the JSON never stored. Checked against the real export (stats only): 453 posts + 1 reel, 835 files, no problems.
5. [x] Review screens (2026-11-27): **Review** (`/review`, in the menu with a count) shows unreviewed imported drafts one at a time, newest first, with "Everything / Needs a look / Repeats" views: the plan's flags (maybe-skip, title confidence, note, @handles removed, the other posts of the same object), photos, title, caption, categories, tags with one-click hashtag suggestions; Publish & next / Save & next / Skip / Not an item (trash). A blocked publish stays on the draft and says why; a reviewed draft leaves the queue (`import_review.reviewed`). **Hashtag rules** (`/review/hashtags`): hashtags from imported posts by use, each mappable to a category and/or tag, applied to imported drafts in batches of 25 (adds only). **Bulk actions** in the item list: select, then publish / add a category / trash (up to 50 per request; each item succeeds or fails on its own, with the reason); the list now pages (100 per page). Tried locally end to end.
6. [x] CSV/JSON export and import with dry-run preview (IMP-06, D-71; 2026-11-27): **Spreadsheet** (`/items/sheet`, linked from the item list and the import page). Download every item not in the trash as CSV (UTF-8 with a byte-order mark for Excel) or JSON, with every field including the private ones; categories as their slug path (`meteorites/pallasites`), tags by name, lists separated by `; `. Cells starting with `=`, `+`, `-`, `@`, tab or carriage return get a `'` in front, removed again on load, so the round trip is exact. Loading a file: the browser reads it (whole-file problems such as the same item twice are caught before anything is sent), the server previews each row (matched by `id`, else `slug`, else a new draft) and lists exactly what would change; **Apply** then saves those rows through the normal item functions (revisions, audit log, search index, publish rules), each row on its own. Rules: only the columns in the file are applied, an empty cell clears the field, categories must already exist, items in the trash are never touched, `import_key` and the dates are read-only, a row can only go public if the item already has a photo. Preview requests carry up to 50 rows; apply requests up to 10, because saving a row takes about 18 D1 queries and a request may make at most 1,000 (measured: 50 rows came to 902; a unit test now keeps a full batch well under the limit). The leak suite checks the export and the page don't exist on the public host.
7. [x] Full archive download, streamed by the admin Worker (IMP-07, D-72, D-73; 2026-11-28): **Archive** page (`/archive`, linked from the item list and the Spreadsheet page). The whole private bucket (photo and video masters, caption sources, documents, inbox photos, anything unreferenced) plus `database.json` (the backup's export), `manifest.json` and a README, as zip files built while they download (fflate, files stored as they are, backpressure so nothing piles up in memory). Files are named by what they belong to (`items/<url name>/01-photo.jpg`, `trash/items/…`, `inbox/`, `other/`). fflate has no ZIP64, so parts are at most 2 GB (one part today: 12 files, 65 MB on staging); every link carries the snapshot time and a fingerprint of the file list, and a part is refused if files were deleted for good in between. Each download goes in the audit log. Checksums run at about 600 MB/s, so a full part is a few seconds of CPU. Tests read every part back with the importer's CRC-checking zip reader; the leak suite checks the page and the download don't exist on the public host.
8. [x] Tests (2026-11-28): caption cleaning, mis-encoding repair, hashtags, idempotency, CSV escaping and the zip reader were already covered by core unit tests from steps 2 to 7; the leak suite covers import keys, source hashes, the hashtag-rule sentinel and the spreadsheet and archive routes. New: **e2e import with a small made-up export** (`tests/e2e/import.spec.ts`: the real built import script under the real admin CSP and Trusted Types, server calls stubbed to the API's contract): a carousel with a mis-encoded caption, hashtags and an @handle, a plan skip, a maybe-skip, a file missing from the zip, a private message that must never be read; checks the cleaned caption, review flags and import keys sent, every uploaded photo through the server's verifier with no metadata, a re-run adding nothing, a half-imported post completed, a trashed draft left alone, and a run without a plan. **e2e spreadsheet** (`tests/e2e/sheet.spec.ts`): previews in batches of 50, saves in batches of 10, formula protection removed. Found and fixed: Zod's speed-up check (`Function('')`) on the import page tripped the admin's Trusted Types policy (blocked correctly, Zod fell back, but every load logged a policy violation); Zod is now set to `jitless` before any schema is created (`packages/core/src/import/zod-jitless.ts`). Videos aren't in the import e2e (Playwright's browsers can't encode H.264); the uploader tests and the owner's run cover them.
9. [x] Owner exit test on staging (2026-12-01: re-run added the 77 missing videos and no items; CSV round trip; full archive 1.03 GB checked) and the M2 review below.
   - Found in the owner's run (2026-11-28): every video failed the browser's final check with `has_metadata: box "cslg"`. The owner's browser's H.264 encoder uses B-frames (reordered frames), so Mediabunny writes a `cslg` box (composition-to-decode timing: five numbers). The MP4 check, shared by the browser and the server, didn't know it. It is now allowed only at its exact standard size, with no flags (tests: a B-frame file passes; flags, an unknown version or extra bytes are refused). The import report now shows the check's own reason after the plain message. Photos imported normally; the failed videos are added by re-running the import.
   - Checked locally while staging is unreachable (2026-11-29, owner in Firefox, with the 20-post trial): **CSV round trip passed** (a title, tags, a category and a status changed in the file; the preview showed exactly those four changes; applied and visible on the items) and **archive download passed** (README, manifest, database, one folder per item with its photos and videos).
   - Found in the archive check: the owner's videos were **blocky for seconds at a time**. Cause: Firefox's H.264 encoder (Firefox 161, Windows) puts most of a clip's data into the first one or two seconds, then starves the next several (ant colony clip: about 960 KB in second 1, then 35 to 50 KB a second, roughly a quarter of the original). No encoder setting avoids it (constant bitrate, real-time mode, quantizer, keyframe interval, software or hardware all tested in the owner's Firefox); Edge 158 encodes the same clip evenly. Fix (D-75): in Firefox the uploader uses **twice the bitrate, in constant mode**, still under the 100 MB file cap. The owner checked six of their Instagram videos (4 to 60 s) made this way in Firefox and judged them all fine. Tests: `packages/core/test/encoders.test.ts`. The trial's three videos on this computer were made before the fix; staging got none from the import (they all failed the old check), so nothing there needs redoing.
   - **Code review of all of M2 (2026-11-29, while GitHub is suspended; two independent reviewers, server and browser):** no leak to the public site (the public data layer selects named columns only; no M2 column reaches it, the search index or the tags of private items) and every new route is behind the Access check. Fixed:
     - **The importer reads only the export's posts and their media** (privacy): media paths must be inside `media/` (no other folder, no `..`); post lists are read only from `your_instagram_activity/media/` (the real export also has an unrelated `logged_information/…/reels.json`, which was being opened); a file is found by its exact path or under one extra top folder, nothing looser. So a changed or tampered export can't make it upload a private message's photo.
     - **Plan caption edits that match nothing are flagged** (they remove names): counted, shown in the import report and on the review screen ("check the caption for names"), and the post goes into "Needs a look". Edits written with Windows line breaks now match.
     - A reel's subtitles are matched by file name, or only when the folder holds exactly one video and one `.srt`; a subtitle upload that fails says how to add it in the editor (a re-run wouldn't retry it). One malformed JSON file is reported instead of stopping the check; the plan file has a size limit and its own error message.
     - **The spreadsheet preview checks everything the save checks** (tag and category counts, the editor's field limits, dates that don't exist such as 2024-02-30, which `Date.parse` would have rolled over to 1 March), so a row can't fail half way through being applied; if one ever does after creating an item, the message gives the new item's ID. **Rows with a missing or extra comma are refused** instead of clearing fields.
     - **Items in the trash are never edited**: the guard is inside the item update, category and tag functions, so a review page left open in another tab (or a bulk "add category") can't change a trashed draft.
     - **Hashtag rules can't get stuck**: a draft that already has 50 tags or categories is skipped and counted, and the run carries on.
     - **Archive file names**: two names differing only in case get different paths (Windows and macOS would unpack one over the other); no trailing dots or device names (CON, NUL…); inbox paths cleaned like the others; the part fingerprint covers each file's path, and the refusal says "deleted, renamed or moved".
     - **Video check: every allowed box must be exactly the length its fields say** (M4 code): sample tables, edit lists, sample groups, `avcC`, `esds` (one ES descriptor, no URL), headers; `url ` must mean "in this file"; `colr` only the plain `nclx` form (no ICC profile); the encoder-name padding and `hdlr` reserved bytes must be zero. Nothing the uploader makes was affected (every video in the owner's archive and the seed video pass), but before this a crafted upload could hide bytes after an allowed box's fields.
     - The zip reader checks that each entry's own header names the same file as the directory; the spreadsheet page refuses files over 20 MB and encodes item links.
     - Tests for each (304 unit tests; WebKit e2e: 154 passed, 4 skipped).
   - **Review follow-ups, fixed the same day:**
     - **Admin request bodies** are counted as they arrive and stopped as soon as they go over the limit (`readBody`). This covers JSON and the photo, video and caption uploads, and a chunked body without a declared length.
     - **The database export stops with a clear error past 24 MB** (`ExportTooLargeError`), long before a Worker's 128 MB runs out. That's the nightly backup and the archive, and today's database is well under 1 MB. The archive builds it before the download starts, so you'd get a plain message, not a broken zip. A streamed export would be needed if it ever gets there.
     - **Tag names can't contain `;`**, because it separates tags in the spreadsheet.
     - **Hashtags keep their emoji and combining marks** (`#ant🐜hill`, Hindi), and a keycap `#️⃣` isn't a hashtag. An @handle right after an emoji is still removed.
     - **The full-width `＝ ＋ － ＠` are protected in CSV** like `= + - @`.
     - **A finish request after a dropped connection.** When an upload's finish is retried and the server answers "not found", the work may already have been done. The message now says it may have been added (the importer: run again, it skips what's there), instead of "Nothing was added", which could lead to a duplicate.
     - **Tests:** 313 unit tests. e2e now runs **all three browser projects locally**, because Chromium was installed for Playwright on 2026-11-29: 230 passed, 7 skipped (79 tests × Chromium, WebKit, iPhone WebKit).
   - **Repository backup restore test (2026-11-29).** The OneDrive git bundle was cloned into an empty folder: same latest commit, same 314 files. `npm ci`, typecheck and the 304 unit tests of that commit all passed. So if GitHub never came back, the full history and a working project could be rebuilt from OneDrive alone. Refreshed after each commit.
   - **Name rules (2026-11-29, from the owner's question "are inputs sanitized?"):**
     - **The gap:** a tag with no A–Z letter or digit (emoji, Hindi) got no web address and was silently dropped.
     - **Tags now:** words in Latin-alphabet languages (owner): letters with accents, digits, spaces and `- ' ’ & . / ( ) +`, with at least one letter or digit. Anything else is refused with a message.
     - **Titles, category names and tags:** Unicode-normalized (NFC), spaces squeezed, and invisible characters refused (zero-width spaces, text-direction overrides, soft hyphens; the emoji joiner is allowed). Titles made from an Instagram caption turn its invisible separators into spaces.
     - **Unchanged:** output is still made harmless wherever it's used (escaped HTML, SQL parameters, restricted Markdown, CSV formula protection, CSP). This is what actually stops injection.
     - **Tests:** 315 unit tests.
   - **Still a follow-up:** within one spreadsheet batch, renaming item A from `x` to `y` and adding a new row with URL name `x` updates A. The preview shows this.

**Blocked (2026-11-28): GitHub suspended the `oddacious-collection` account** right after step 8 was pushed (PR #52). GitHub gave no reason and sent no email; the owner can't sign in and has appealed through the "Unable to sign in" support form. The repository 404s publicly, and CI, deploys, the scheduled scans and the weekly `backup:verify` Action are stopped. Not affected: staging (steps 1 to 7) and the nightly backup Worker to B2, which run on Cloudflare (D-47). Step 8 is on the local `m2-tests` branch; CI's checks were run locally instead (all except CodeQL, gitleaks and the Chromium e2e project, which need GitHub or a Chromium download) and it waits for CI and merge once the account is back. Step 8 changes only tests and a console warning, so the exit test can run on staging as it is.

The suspension also locked the owner out of admin and all of staging, because GitHub was the only Access login method. **D-74 (owner decision 2026-11-29):** Google is added as a second login method, same single-email policy, passkey and 2-Step Verification on the Google account; setup steps are in `docs/runbooks/access-setup.md` ("Second login method: Google"). Docs only, no code change; committed locally on `m2-tests`. The owner postponed the dashboard steps (2026-11-29), so staging stays unreachable until GitHub is back or they're done.

**Backup alert (2026-12-01):** the 16:15 UTC staging run failed with an R2 error while listing `media-private` ("internal error … (10001)", a Cloudflare-side hiccup; nothing was lost or deleted). The 21:15 UTC run, watched live, was clean: today's daily and monthly database copies were already in B2, and all 765 media files were backed up with 0 pending. Fix, local until GitHub is back: the backup job now retries an R2 listing up to 4 times (1 s, 2 s, 4 s), like the B2 calls. If it keeps failing, the run still fails and emails. Test added; 316 unit tests pass.

**Admin item list 500 (2026-12-01):** after signing in with Google (D-74 works), staging `/items` failed with "too many SQL variables". D1 allows at most 100 values in one SQL statement, and the list's 100 items plus 3 more went over. Tests never had more than 100 of anything, so they missed it. A search found five more places that would fail the same way: an item's photo list (100 photos plus removed ones), removing or restoring more than ~100 inbox photos at once, and the daily purges of removed photos, removed inbox photos and stale uploads (200 at a time). Fix, local until GitHub is back: `IN (...)` lists are split into slices of 90 (`MAX_IN_LIST`, `slices()` in `db-util.ts`), and the daily purges take 90 a day. Public pages show at most 24 items and were not affected. New `admin-d1-limits.test.ts` uses more than 100 of each; all 6 tests failed on the old code with the staging error. 322 unit tests and 230 browser tests pass.

**Deployed to staging from the owner's computer (2026-12-01, D-76).** The owner chose not to keep waiting for GitHub. Everything on `m2-tests` up to this note is live on staging: the video import fix, the D1 limit fix, the backup retry and the rest of M2 step 8 onwards. Before the deploy: lint, typecheck, 322 unit tests, `leak:local` (both phases, no leaks), staging build and bundle check. No new migrations. After the deploy: each Worker confirmed it runs this deploy, the admin Worker kept `ADMIN_EMAIL` and its four settings, `smoke:staging` passed, and `leak:staging` passed both phases (4,449 requests, 6,613 forbidden strings, 4,163 must-404 URLs, no leaks). CodeQL, gitleaks and ZAP run on the first CI build after GitHub returns. **Owner next:** re-run the staging import to add the videos that failed on 2026-11-28, then the rest of the M2 exit test.

### Owner tasks for M2

- [x] Keep the original Instagram export zip (in Downloads: the 2026-11-23 export).
- [ ] Review the import plan file (step 2), especially uncertain titles.
- [ ] Run the import from the desktop on staging (step 9), then the exit test.
- [ ] Add Google as a second Access login method (D-74, `docs/runbooks/access-setup.md`), so staging can be reached while GitHub is suspended. Postponed by the owner (2026-11-29).

### M2 review summary (2026-12-01: exit test passed on staging; signed off by the owner)

**Where it stands:** all the code is done, reviewed and on staging (deployed from the owner's computer, D-76; Google login, D-74). All three exit criteria are met on staging (2026-12-01). Only CI (CodeQL, gitleaks, ZAP) waits for GitHub.

**Built** (steps 1 to 8: PRs #44 to #51 merged; step 8 and everything since is on the local `m2-tests` branch until GitHub is back):

- **Instagram importer** (`/import`):
  - It reads the export zip in the browser, piece by piece, so a multi-gigabyte export never has to fit in memory.
  - Only the posts' captions, dates and media are read. It never reads messages, comments, location or camera data, and only files inside the export's `media/` folder.
  - Every photo and video goes through the same checks as a normal upload, and all metadata is stripped.
  - Posts become drafts, titled from the import plan. A re-run adds only what's missing, leaves trashed drafts alone, and can be a trial of the first N posts.
- **Review screens** (`/review`):
  - Imported drafts are shown one at a time, with the plan's notes, hashtag suggestions and repeats.
  - Hashtag rules map a hashtag to a category or tag.
  - The item list has bulk actions: publish, add a category, and trash.
- **Spreadsheet** (`/items/sheet`): every item as CSV or JSON, private fields included. You edit it, load it back, and see a preview of exactly what will change before anything is saved.
- **Full archive** (`/archive`): every original file, caption file and document, plus the database, as zip parts of at most 2 GB, built while they download.
- **Hardening from the code review:**
  - Admin requests are cut off as soon as they go over their size limit.
  - The database export stops with a clear message past 24 MB. Today's database is under 1 MB.
  - Tag names are Latin-alphabet words. Titles, category names and tags refuse invisible characters. Anything refused gets a message; nothing is dropped silently.

**Exit criteria:** all three met on staging (2026-12-01).

| Criterion                                                          | Evidence                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The owner's real export imports as drafts, no duplicates on re-run | Photos: the full export on staging (2026-11-28) and a 20-post trial locally. Re-runs: the e2e test (adds nothing, completes a half-imported post), the local trial, and **the owner's staging re-run (2026-12-01): 0 items created, 77 missing videos added (79 of 79 now), 763 photos unchanged, 452 imported items with 452 distinct import keys.** |
| CSV round trip works                                               | Owner, locally (2026-11-29) and on staging: changes previewed exactly and applied. Unit and e2e tests.                                                                                                                                                                                                                                                |
| Full archive downloads                                             | Owner, locally (2026-11-29), and **on staging (2026-12-01): one 1.03 GB zip, CRC check clean, 763 photos + 79 videos matching the manifest, database with all 464 items (457 + 7 leak-test items).** Unit tests read every part back with a CRC-checking reader.                                                                                      |

**Tests** (run locally on 2026-11-29, because CI needs GitHub):

- lint, typecheck, build and the bundle check pass;
- 315 unit tests pass, including the privacy-leak suite, which now forbids every import key, source hash and hashtag-rule value, and checks that the spreadsheet and archive don't exist on the public host;
- e2e in all three browser projects (Chromium, WebKit, iPhone WebKit): 230 passed, 7 skipped.

**Still to do once GitHub is back:**

- CI on the last commits, including CodeQL and gitleaks, which only run on GitHub; then merge.
- The staging deploy, smoke test and ZAP scan.
- The staging re-run that adds the videos (exit criterion 1).

**Deviations:** D-69 to D-75 in §13:

- The import goes into staging now and moves to production at M7 (D-69).
- How the import runs: in the browser, resumable and plan-driven (D-70).
- Spreadsheet rules (D-71); archive format and parts (D-72, D-73).
- Google as a second admin login: written up, postponed (D-74).
- Firefox gets twice the video bitrate (D-75).

**Found and fixed along the way:**

- **B-frame videos:** some browsers' videos were refused because of the `cslg` box.
- **Firefox videos:** blocky (D-75).
- **Zod and Trusted Types:** Zod's speed-up check tripped Trusted Types.
- **Code review:** two independent reviews of all of M2 found no leak to the public site. Their findings are fixed, two of them privacy-related: the importer could be pointed at files outside the posts, and unmatched caption edits could leave names in.
- **Video check (M4 code):** a crafted upload could have hidden bytes after an allowed box. Nothing the uploader makes was affected.
- **Silent tag drop:** a tag with no A–Z letter or digit was thrown away without a word. It's now refused with a message.

**Known limits** (none of these block M2):

- In one spreadsheet batch, renaming item A from `x` to `y` and adding a new row named `x` updates A instead of creating a new item. The preview shows this before anything is saved. I suggest fixing it in M3, alongside the other list work.
- Past 24 MB, the database export would need to be streamed. That's thousands of items away.
- The import e2e test has no videos, because Playwright's browsers can't encode H.264. The uploader tests and your real run cover them.

**What happened during M2:** GitHub suspended the account on 2026-11-28, which stopped CI and deploys and locked you out of staging. Nothing was lost:

- the nightly backup to Backblaze kept running on Cloudflare;
- the code is committed locally and in a git bundle on OneDrive;
- a restore test rebuilt a working project from the bundle alone.

**New dependency:** `fflate` (zip reading and writing, D-72).

**Decisions for you at the review:**

- **Keep Google as a second login once GitHub is back (D-74)?** **Owner: yes (2026-12-01).**
- **The spreadsheet rename case above:** **Owner: fix it in M3 (2026-12-01),** in step 3 with the spreadsheet changes.

**Owner follow-ups:**

- When GitHub is back: Claude pushes, CI runs, the PR is merged, staging deploys.
- Then re-run the staging import, in any browser, to add the videos, and check that the report shows no new posts.
- Review this summary.
- If you haven't finished it: the import plan review (step 2).
- ~~Answer the M3 questions~~ Done 2026-11-29: all twelve answered in `docs/M3-QUESTIONS.md`; they go into §13 at the M3 kickoff.
- Optional: the Google login (D-74).
- Dependabot PR #30 and this week's small package updates, which Dependabot will propose once GitHub is back.

**Carried into later milestones:**

- **M3:** the twelve answered questions, including the shuffle code in the address, which amends PUB-09.
- **M7:** move the real collection from staging to production with the restore tooling (D-69).

**Next:** M3, after the M2 review.

## Design milestone (complete 2026-11-27; before M2, owner request)

Owner decisions 2026-11-26/27 (D-68): neutral grey in light mode with a charcoal header and footer (slate: "looks like a default page"; sage: "a bit sickly"), charcoal in dark mode, following the device setting; photos carry the colour, one cool accent, a touch of bronze under titles; rounded cards, matted photos, pill buttons at least 44 px; device serif titles.

1. [x] Public site restyled with the new colour, type and shape tokens (`apps/public/src/styles/global.css`); two cards per row on phones; axe checks every public page in dark mode too.
2. [x] Owner looks at it on staging with real photos (phone and desktop, light and dark); adjustments. Round 1 (2026-11-26): charcoal approved; slate replaced by sage. Round 2 (2026-11-27): sage replaced by neutral grey with the charcoal header.
3. [x] Admin restyled with the same look (2026-11-27): grey/charcoal, charcoal top bar in both modes, serif page titles, rounded cards, pill buttons with a charcoal (dark: near-white) main button, white fields with a stronger outline; status colours keep their meanings. axe run by hand on the main admin screens in light and dark (the e2e admin runs behind Access, so automated admin checks need a test harness first).
4. [ ] Optional, **deferred** (owner undecided on a font, 2026-11-27): a self-hosted serif (open licence) if the device serifs look too different across phones and computers. When wanted: show the same title in a few free serifs side by side; the file is checked against its published hash and listed in the SBOM.

## M4 Video (complete 2026-11-26; built before M2, D-59)

Kickoff 2026-11-25. The owner approved D-59 to D-62: M4 before M2, videos up to 120 s with trimming, a private master plus the public file, chunked uploads, playback in every current browser (H.264 + AAC MP4), Mediabunny for video processing, and the Instagram import plan (built in M2).

**Exit criteria (§12, D-59):**

- A 120 s iPhone clip uploads from the phone.
- It plays muted; the sound preference carries to the next video; it plays in Safari, Chrome, Edge, Firefox and DuckDuckGo.
- No location or other metadata in any stored file.
- Range requests work in Safari.

### Plan (one PR per step; each goes through CI and staging)

1. [x] Kickoff docs: D-59 to D-62, this plan.
2. [x] Device test page in the staging admin (`/tools/video-check`), run by the owner 2026-11-25: iPhone Safari reads its HEVC 1080p camera clips and converts 166 s in 25 s, stripping Apple's `meta`/`keys`/`ilst` boxes and extra tracks; the iOS photo picker hands over a shrunk 360×480 copy unless Options → Format → Current (the setting sticks); the owner's desktop is Firefox 159: H.264 fine, no HEVC decoding (camera clips go up from the phone, or Chrome/Edge), no AAC encoder (AAC sound copied, D-64). Fixes found: screen wake lock on admin (D-63), copy AAC sound (D-64).
3. [x] Server: chunked upload into R2 multipart (8 MiB chunks; `media_upload_chunks`, migration 0005); chunk 0 (the header) checked completely before storing (`media/mp4.ts`: top level exactly ftyp/moov/mdat, allow-listed boxes, zero timestamps, plain-text names, one H.264 + at most one AAC track, ≤120 s, ≤1080p, samples tiling `mdat` exactly so no hidden bytes); declared size/duration/sound must match; poster files checked like photos; finalize completes the files and adds a `video` media row with `video`/`poster`/`og` variants; Range serving (from M1) with the visibility rule; stale uploads aborted. Backups stream files over 16 MiB to B2 with the SHA-1 at the end (video masters don't fit a Worker's memory).
4. [x] Uploader (item editor, "Add a video"): reads the file on the device (size, length, sound; can't-read message for HEVC in Firefox; warning for iOS shrunk copies), poster chosen with a slider and live frame preview, or from six quick picks (canvases, no `blob:` media); "Set start here" / "Set end here" trim by eye, with a note if the poster falls outside the trim, start/end trim (2:00 max; trimming the start re-makes the sound, refused with a clear message where the browser has no AAC encoder), "Remove sound" (MED-09); makes the master and the public file (bitrate scaled to picture size and never above the source, ≤95 MB, rotation baked in, no tags, zero timestamps), checks both with the server's MP4 check, makes the poster images with the photo pipeline, uploads in chunks with retries, screen kept awake. Tried locally end to end (end trim with sound copied; start trim with sound re-made). Video thumbnails and length shown in the editor's list.
   - [x] Step 4b: captions per video (MED-12, D-65): a .txt (typed by hand: `0:01 - 0:03`, the words, an empty line), .vtt or .srt file added, replaced, downloaded or removed in the editor; the file as uploaded stays private; the public copy is rebuilt as plain WebVTT (no comments, styles, identifiers or unknown tags; migration 0006 adds the `captions` file role). Video downloads now save as .mp4 (they were mislabelled .jpg).
5. [x] Public player (PUB-06, D-66): videos join the item carousel as their poster ("▶ 0:20" badge) linking to the full-screen view, where the browser's own player plays them with captions (the no-JavaScript route). `scripts/video.ts` plays the video most on screen in place (muted, looping), pauses it when it leaves the screen, the tab is hidden or another starts, and respects a visitor's pause; "Sound on" carries to the next videos for the rest of the visit (page memory only); a pool of three shared players also unlocks sound on iPhone from that one tap; no autoplay with reduced motion or Save-Data (tap plays in place). Cards, covers and link previews use the poster. Tested in WebKit desktop and iPhone emulation with a 2 s seeded clip (`tests/e2e/fixtures/seed-video.mp4`, synthetic, made with the uploader): plays muted only on screen, sound carries to the next item's video, only one plays, a paused video stays paused, reduced motion, full-screen fallback. The seed adds a public video with captions (whose private NOTE must never appear) and a private video (sentinel), and the leak crawler now follows the player's `data-video`/`data-captions` files. Still to check on a real iPhone: sound carrying to the next video (step 7).
6. [x] Tests: refusals (too long, too large, wrong type, not fast start, metadata, hidden bytes, wrong sizes: unit tests since step 3; a non-video file gets "can’t be read as a video" in the uploader); **location never stored**: a unit test refuses every place an iPhone or camera writes location (Apple `meta`/`keys`/`ilst` ISO 6709 key, `udta/©xyz`, inside tracks), and on 2026-11-26 a clip carrying Apple-format location, a title and a 2020 date went through the real uploader (built-in browser) and both stored files had none of it, no metadata boxes and a fast-start layout. CI browsers can’t run the conversion (Playwright’s WebKit on Windows has no WebCodecs, its Chromium no H.264), so the server and the uploader’s own self-check enforce it on every upload; a real iPhone clip with location on is optional (the owner keeps location off). Playback rules (TST-06) in WebKit desktop and iPhone emulation; leak suite covers video files and captions (step 5).
7. [x] Owner exit test on iPhone (2026-11-26: upload, muted autoplay, sound carried to the next video without another tap); M4 review below.

### Owner tasks for M4

- [x] Run the device test page on the iPhone and the desktop browser (step 2, done 2026-11-25).
- [x] Exit test: a 2-minute iPhone clip, uploaded from the phone (2026-11-26).
- [x] Play a public video once in Firefox on the desktop (owner, 2026-11-26: it worked).

### M4 review summary (2026-11-26)

**Built** (steps 1 to 7 above, PRs #32 to #38):

- **Uploader:** videos up to 2 minutes are converted on the owner's device to H.264 + AAC MP4. A poster and the trim are picked with a slider, and sound can be removed. Uploads go in resumable 8 MiB chunks and are checked completely by the server before anything is stored.
- **Captions:** a `.txt`, `.vtt` or `.srt` file per video. The public copy is rebuilt, so comments never get out.
- **Public player:** muted autoplay of the video on screen, one at a time. "Sound on" lasts for the visit, including on iPhone. The full-screen view works without JavaScript.
- **Backups:** large files stream to Backblaze, and video masters are backed up like photo masters.

**Exit criteria:** all met.

| Criterion                                                   | Evidence                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A 120 s iPhone clip uploads from the phone                  | Owner exit test 2026-11-26 (staging)                                                                                                                                                                                                                                                         |
| Plays muted; the sound preference carries to the next video | Owner exit test on iPhone 2026-11-26 (the second video played with sound without another tap); WebKit e2e tests (desktop and iPhone emulation)                                                                                                                                               |
| Plays in Safari, Chrome, Edge, Firefox and DuckDuckGo       | One format every current browser plays (H.264 + AAC MP4, D-60). Seen playing on iPhone Safari (owner), in WebKit (e2e tests) and in Chromium (built-in browser; Chrome, Edge and DuckDuckGo on Windows use the same engine, DuckDuckGo on iPhone uses Safari's). Firefox: owner check below. |
| No location or other metadata in any stored file            | Every stored video file passes the server's header check, which refuses any metadata box (unit tests include every place an iPhone writes location); a location-tagged clip through the real uploader came out clean (step 6)                                                                |
| Range requests work in Safari                               | Unit tests (206 / 416 / suffix ranges); iPhone Safari playback, which needs them                                                                                                                                                                                                             |

**Deviations:** D-59 to D-66 in §13:

- M4 was built before M2 (D-59).
- Videos are kept as a private master plus the public file, uploaded in chunks (D-60).
- Mediabunny handles video in the browser (D-61).
- The Instagram import plan is settled, for M2 (D-62).
- The screen is kept awake on admin only (D-63).
- AAC sound is copied unchanged, with no WebAssembly fallback (D-64). In Firefox, trimming the start of a video with sound asks to remove the sound or to use another browser.
- Captions are rebuilt for the public site and accept hand-written `.txt` (D-65, owner request).
- The player uses a pool of three shared players (D-66).

**Found and fixed along the way:**

- **Firefox:** Mediabunny's AAC fallback was blocked by our CSP (D-64).
- **iPhone picker:** the iOS photo picker sends a shrunk copy unless Format is set to Current. The editor now warns about it.
- **Timestamps:** Mediabunny writes the current time unless told not to.
- **Downloads:** "Download original" saved videos as `.jpg`.
- **Screen readers:** the video link's spoken name didn't include its visible length.

**New dependency:** `mediabunny` (admin browser code only, see the table below).

**Owner follow-ups:**

- Review this summary.
- Open a public video once in **Firefox on your desktop**: it should play like on the iPhone. That's the one browser in the exit criteria nobody has watched a video in yet.
- Optional: a real iPhone clip with location turned on. Location stays off on your phone, so this is only a final confirmation.
- Dependabot PR #30 (astro-cloudflare group) is still open.

**Carried into later milestones:**

- **M5:** the watermark, by re-making public videos from their masters (MED-06).
- **M7:** moving media to its own host, which needs CORS plus `crossorigin` for the player and captions (D-66). A second caption language, if ever wanted.

**Next:** SBOM and scheduled security scans (owner request), then the design milestone, then M2 Import / export.

### Owner requests (2026-11-25), placed by Claude: SBOM and scheduled scans right after M4 (small, and the bot builds on them); design milestone after that, before M2; the IR/appsec bot after M2, folded into M7 hardening if it fits better there

- **Design milestone** (after M4, before M2): the owner sends 3–5 sites they like; Claude proposes 2–3 design directions as mockups with real items; the chosen one is built as design tokens and components (self-hosted open-licence fonts, PRV-02; dark mode; accessibility checked).
- [x] **SBOM** (D-67, 2026-11-26): CycloneDX from `npm sbom` plus every pinned Action and the ZAP image (`scripts/sbom.ts`), on every staging deploy, kept 90 days as a run artifact. Fonts join it when the design milestone adds them.
- [x] **Scheduled scans** (D-67, 2026-11-26): weekly CodeQL, ZAP against staging (`zap-staging.yml`, also after each deploy) and an OSV scan of the lockfile (`osv-scan.yml`; reviewed exceptions with an expiry in `osv-scanner.toml`), plus a weekly heartbeat that switches every scheduled workflow back on and fails if one was paused or is overdue. How-to: `docs/runbooks/security-scans.md`.
- **IR / appsec bot** (after the SBOM): a scheduled Claude agent reads vulnerability feeds (OSV, GitHub advisories, CISA KEV, vendor notices), checks impact against the SBOM, and opens a GitHub issue with a response plan (detect, assess, contain, eradicate, recover, post-mortem), optionally a fix PR for review. Read access plus issue creation only; feed content treated as data. Cost estimate before building.

## M1 Core gallery (complete 2026-11-25)

Kickoff 2026-11-23. The owner approved decisions D-42 to D-49 (D-49: the owner is named only by a pen name, currently Insignificant Nobody), the D-21/D-22/D-26 amendments, and this plan.

**Exit criteria (§12):**

- The owner photographs an item on iPhone, publishes it, and sees it publicly.
- Toggling it private removes it everywhere within 60 s.
- TST-02 passes.
- The restore drill succeeds.

### Plan (one PR per step; each goes through CI and staging)

1. [x] Kickoff docs: decisions D-42 to D-48, the D-22 correction, the threat model and this plan.
2. [x] Data model, all of §4 (unit tests 80 → 106):
   - migrations, including the admin-only `source_caption` and hashtag suggestions (D-42);
   - ULIDs, slugs with redirects, revision snapshots, audit log, Zod schemas;
   - public and admin data-access layers.
3. [x] Admin items (unit tests 106 → 115; reorder/move via buttons, D-50):
   - create, edit, publish, Public/Private toggle;
   - trash with restore and 30-day auto-purge;
   - revision history with diff and restore;
   - category tree (cycle-safe, multi-category, CNT-01 to 03);
   - assigning tags.
4. [x] Photo pipeline (MED-01 to 05, 07, 13; D-51, D-52; unit tests 116 → 169, e2e 22 → 25 per browser):
   - on-device processing in the admin: real file type sniffed (SVG, GIF, video refused with a clear message), decoded with orientation applied, redrawn from pixels (all metadata left behind), JPEG master at 4608 px / 16 MP or less, WebP 400–2048 (libwebp WASM) plus a 1200 px JPEG for Open Graph; HEIC works where Safari decodes it, elsewhere a clear message (D-48);
   - upload through the admin Worker, one request per file, retried on network errors; each file verified **before** it is stored (type, structure, no trailing data, no metadata, exact size, limits); creator/copyright added by the server from the pen name; finalize attaches everything in one batch with a revision and audit entry;
   - editor: add photos (camera or library on iPhone), thumbnails, alt text, make cover, ↑/↓, remove (restorable 30 days), download the private master; cover thumbnails in the item list;
   - daily cron also purges photos removed > 30 days and uploads unfinished > 24 h;
   - admin CSP adds `'wasm-unsafe-eval'` only (D-44); migration `0002_media_uploads`.
5. [x] Public site (PUB-01/04/05/07/08/15, MED-10; D-53, D-54; unit tests 169 → 183, e2e 25 → 44 per browser):
   - home (collections with covers, recently posted), all items, category pages (breadcrumbs, subcategories, items including subcategories with a toggle), paging;
   - item page with a swipeable photo carousel (arrows, ←/→, counter) and a full-screen photo view; restricted Markdown descriptions; category trails and tags;
   - vertical feed: neighbouring items load as you scroll (2 ahead), the URL follows the item on screen, ↑/↓ and on-screen buttons, Back returns to the list; plain links without JavaScript (1.8 KB of JS, gzipped);
   - search (FTS5 index of public data only, kept in sync in the same batch as every admin change; words-only queries; rate-limited, D-53);
   - photo files served only for public items, with Range and conditional requests (MED-10);
   - identical 404 for every non-public or unknown item, category or photo; old slugs 301; canonical URLs and basic Open Graph;
   - local seed data with sentinels (`npm run db:seed:local`), used by CI e2e.

**5b. [x] Photo inbox** (D-55, owner request 2026-11-24; unit tests 183 → 188, e2e 51 → 53 per browser):

- Inbox page: bulk upload (same pipeline and checks), grid of waiting photos, tap to pick in order (numbered; #1 becomes the cover), "Create draft…" dialog (title + category, remembered for the next draft), Remove (30-day restore);
- "Add from the inbox" in the item editor; "Recently used" list; inbox count in the admin nav; daily cron purges removed inbox photos;
- privacy: inbox photos live in their own table, which no public query reads; core and e2e tests confirm none of their files are reachable publicly.

6. [x] Privacy-leak suite (TST-02, D-56): sentinel seed (`tests/leak/sentinels.sql`) covering every admin-only column, hidden items of each kind, private photos, an inbox photo and a private old slug; a crawler over every page, photo, search and feed fragment, also checking all private storage keys and internal IDs from the database; two phases with items flipped private ↔ public; a self-check that proves it catches a planted leak. Runs in CI as a deploy gate (`npm run leak:local`) and against staging after every deploy (`npm run leak:staging`).
7. [x] Backups (D-47, D-58), live on staging 2026-11-25 (first daily, monthly and full photo copies verified by `backup:verify`):
   - backup Worker `cg-backup-staging` (routeless, hourly cron): database export to B2 once a day (`daily/`, locked 30 days) and once a month (`monthly/`, locked 365 days); `media-private` synced to a versioned bucket (locked 365 days; deleted originals hidden, kept a year); SSE-B2; the job key can't delete; email alert on failure (Cloudflare Email Sending);
   - `npm run backup:verify` (newest export fresh and readable, monthly copy present, every private original in the backup) plus a weekly GitHub workflow, gated on `BACKUPS_ENABLED`;
   - `npm run db:export` / `db:restore` (round trip tested: export, wipe, restore, identical);
   - runbooks: backup-setup, restore-db (with troubleshooting for alert emails), restore-media, emergency-purge, rotate-secrets (BAK-07);
   - B2 calls retry timeouts and busy answers (408, 429, 5xx: a 524 stopped the first run); one photo that still fails no longer stops the others, and the run then alerts. Uses B2 native API v4 (keys limited to two buckets need it).
8. [x] Restore drill (BAK-08), the owner's iPhone exit test, and the M1 review (2026-11-25):
   - `npm run restore:drill` + `restore-drill.yml` (on demand and quarterly): newest B2 export into a scratch staging D1 database, compared row for row; every backed-up private file downloaded and checked (SHA-1, photo size); scratch database deleted. Runbook `docs/runbooks/restore-drill.md`;
   - the trial run found that D1's remote import doesn't keep deferred foreign keys across a file: the restore SQL now loads parents first and fills forward links (category parents, covers) in afterwards, and checks `PRAGMA foreign_key_check`.
   - full drill passed on GitHub 2026-11-25 (23/23 tables identical, 9/9 private files intact);
   - leak suite on staging now ends with both toggle items private, so between runs the only public test item is "Leak test public item" (owner request).

### M1 review summary (2026-11-25)

**Built** (steps 1 to 8 above, PRs #14 to #29): the full data model; admin items with trash, revisions and the category tree; the on-device photo pipeline (all metadata stripped, verified on arrival) and the photo inbox; the public site (home, collections, categories, item pages with carousel, vertical feed, search, Open Graph, 404s); the privacy-leak suite as a deploy gate and a post-deploy staging check; off-site backups to Backblaze with Object Lock, failure emails, a weekly check and a quarterly restore drill. Unit tests 80 → 198; e2e on Chromium and WebKit with axe.

**Exit criteria:** all met.

| Criterion                                                        | Evidence                                                                                      |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Owner photographs an item on iPhone, publishes, sees it publicly | Owner exit test 2026-11-25                                                                    |
| Toggling private removes it everywhere ≤ 60 s                    | Owner exit test; leak suite phase B (no edge caching in M1, D-45, so removal is immediate)    |
| TST-02 passes                                                    | Leak suite green locally (deploy gate) and on staging after every deploy                      |
| Restore drill succeeds                                           | GitHub run 45711747467: 23/23 tables identical, 9/9 private files intact (`restore-drill.md`) |

**Deviations:** D-42 to D-58 in §13. The notable ones: buttons instead of drag-and-drop for categories (D-50); verify each photo on arrival (D-51); one shared search rate-limit key (D-53); the photo inbox (D-55, owner request); prices in US dollars only (D-57); backup alerts by Cloudflare Email Sending, B2 API v4 (D-58).

**Found and fixed along the way:** the first backup run stopped on a Backblaze timeout (retries added); restoring onto a real D1 database would have failed on foreign keys (restore SQL reordered). Both were caught by the checks built in this milestone.

**Owner follow-ups:**

- review this summary;
- Dependabot PR #30 (astro-cloudflare group) to triage;
- desktop HEIC conversion (deferred, after using the inbox for a while);
- the quarterly restore drill runs by itself (2 Jan/Apr/Jul/Oct); GitHub emails if it fails.

**Carried into later milestones:** search rate-limit pricing to recheck before launch (D-53); public photo regeneration after a media restore (M5, `restore-media.md`); tag rename/merge, filters and sorts (M3).

**Next:** M2 Import / export (IMP-01 to 07): the Instagram export imported as drafts, CSV round trip, full archive download.

### Owner feedback

- 2026-11-24, after trying uploads on staging: creating categories meant leaving the item (and losing unsaved edits). Fixed: "+ New category" inside the item editor creates the category, ticks it and saves without a reload; admin pages now warn before leaving with unsaved changes.
- 2026-11-24: upload progress said "Uploading 1 of 7" (unclear). Now each step and file is named, and an error says where it stopped.
- 2026-11-24: moving a photo, saving one section or publishing reloaded the page, which hit the unsaved-changes warning when another section had edits (and left stale "Make cover" buttons). Now every reload or exit first saves all edited sections; the editor has a save bar (what is unsaved, Save, Save and close); Publish returns to the item list with a link to the public page; the cover photo has a badge.
- 2026-11-24, public site: browsing started from thumbnail grids, so the carousel and feed were easy to miss; categories were awkward to reach. Now lists (category pages, all items) open as the vertical feed with a Feed | Grid switch in the URL (search defaults to Grid; home keeps its overview plus "Scroll through everything"); a Collections index in the header; subcategories as compact buttons; clearer photo arrows; previous/next item as a small ▲ n / N ▼ pill. Category search/filters, more layouts and sorts stay in M3 (PUB-02/03).

### Owner tasks for M1

Claude gives click-by-click steps when each is needed.

- [x] O-05 (done 2026-11-25): Backblaze B2 account (steps: `docs/runbooks/backup-setup.md` parts A1 to A3, then B):
  - TOTP 2FA, SMS fallback off, backup codes offline;
  - two staging buckets with Object Lock and encryption;
  - job key (write-and-lock, no delete), read-only verify key, break-glass key kept offline.
- [x] O-06 (part, moved to M1; done 2026-11-25): onboard the domain to Cloudflare Email Sending for backup alerts (D-58; Email Routing stays off). Steps: `docs/runbooks/backup-setup.md` part A4.
- [x] Exit test on iPhone (2026-11-25): photographed, published, seen publicly, made private and gone from the public site.

### Not in M1

- Tag rename/merge, filters, sorts and layouts (M3); desktop drag-and-drop for categories as an extra (M3 polish, D-50).
- Video (M4).
- Watermark and licensing (M5).
- Search engines (M5, D-93): sitemap, per-page titles and descriptions, canonical URLs, JSON-LD; owner verifies the domain with Google and Bing.
- Edge caching and the domain move (M7, D-45).

### Done (M0)

- **Repo scaffold**: npm workspaces: `apps/public` and `apps/admin` (Astro 7, SSR on Workers), and `packages/core` (shared config, headers, errors, Access validation, Drizzle schema, public data-access layer). TypeScript strict (plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).
- **Bindings** (ARC-03): public → `DB`, `MEDIA_PUBLIC`; admin → `DB`, `MEDIA_PUBLIC`, `MEDIA_PRIVATE`. Local and staging environments in each `wrangler.jsonc`. `preview_urls: false` everywhere; production `workers_dev: false`.
- **Drizzle + D1**: `settings` table, migration `0000_init.sql`, `db:generate` / `db:migrate:*` scripts. CI applies staging migrations before deploy (OPS-03).
- **Security headers** (SEC-07): one shared policy applied by both Workers and via the generated `_headers` for public static assets. Admin adds Trusted Types and `no-store`. Non-production and admin get `noindex`.
- **Admin auth** (SEC-03): every request, including static assets, passes Access JWT validation (RS256, JWKS, iss/aud/exp, owner email) and fails closed. CSRF check on writes (SEC-04).
- **Public pipeline**: GET/HEAD only, strips any `Set-Cookie`, generic errors.
- **Tests**:
  - 80 Workers-runtime unit tests: TST-03 forged-token matrix, CSRF, config, headers, public DAL.
  - 22 Playwright e2e tests × 3 browsers (Chromium, desktop WebKit, iPhone WebKit): TST-03 against the built admin, TST-04 on every public route type, axe, no cookies/storage/third-party requests, no CSP violations.
- **Guards**:
  - ESLint import boundary (public code → only `@cg/core/public|config|headers|errors`).
  - `npm run check:bundle`: the public bundle has no admin code, the dev bypass isn't shipped, and there are no inline scripts.
- **CI** (`.github/workflows/ci.yml`):
  - Lint, typecheck, unit tests, build, bundle check, `npm audit`, e2e, gitleaks.
  - Staging deploy + smoke test + ZAP baseline. These are gated on the `STAGING_ENABLED` repository variable until Cloudflare is set up.
  - CodeQL workflow. Dependabot (npm + Actions, 7-day cooldown).
- **Docs**: threat model, ASVS 5.0 L2 checklist skeleton, token register, Access runbook; decisions D-20 to D-37 added to §13.
- **Staging resources** (created 2026-11-13): D1 `cg-staging` (migrated to `0000_init`), R2 `cg-media-public-staging` and `cg-media-private-staging`. Workers `cg-public-staging` and `cg-admin-staging` are deployed with `workers_dev` off (no public URL; both return 404).
- **CI is green** on `main` (lint, typecheck, unit, build, e2e, gitleaks, CodeQL).

### Resume point (where we paused)

Owner: Access setup per `docs/runbooks/access-setup.md` — done 2026-11-22.

- [x] R2 enabled; `workers.dev` subdomain chosen (kept out of the repo, D-37)
- [x] `wrangler login` on the owner's machine
- [x] Both staging Workers protected with Worker-level Access, all traffic
- [x] **A.** Team-wide login methods: delete One-time PIN. Keep the team-wide Cloudflare method; just don't allow it on the apps.
- [x] **B.** On each staging app: login methods = GitHub only, Instant Auth on, session 24 h; replace the default "Cloudflare account" policy with Allow → Emails → owner's GitHub primary email; copy the **admin** app's AUD tag.
- [x] **C.** Service token `ci-staging` (1 year) and a Service Auth policy on the **public** app only.
- [x] **D.** `npx.cmd wrangler secret put ADMIN_EMAIL --name cg-admin-staging`
- [x] **E.** Cloudflare API token (account-owned `ci-staging-deploy`): Workers Scripts Edit + D1 Edit, expires 2027-11-22.
- [x] **F.** GitHub environment `staging` (deployment branches: `main` only), with secrets `CLOUDFLARE_API_TOKEN`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`.
- [x] **G.** Team domain and admin AUD collected (the AUD was read from Access's login redirect: the dashboard didn't show it for Worker-level Access apps).

Then Claude:

1. [x] Staging values stored as GitHub `staging` **secrets** (not variables: Actions logs are public, D-37), with log masking in the workflow.
2. [x] `env.staging.workers_dev: true` in both configs. Both `workers.dev` URLs verified to redirect signed-out visitors to Access (2026-11-22).
3. [x] Push, `STAGING_ENABLED=true`, first CI staging deploy. The first attempt (2026-11-22) found two bugs (see Incidents). After the fix, run 45098773201 was all green: the deploy was verified on `cg-public-staging` / `cg-admin-staging`, the smoke test passed, and the ZAP baseline had 0 FAIL, 65 PASS and 3 WARN (cache-control ×2 rules, COEP missing; triage in M1). No account values appear in the logs.
4. [x] Owner sign-in check (2026-11-22). The owner's GitHub login reaches the admin and public hello-world pages. Two things were found on the way:
   - The admin app still had Cloudflare's default "Cloudflare account members" policy instead of the owner's email (fixed; runbook updated).
   - GitHub's passkey step 404s in the owner's private browser window. That's a GitHub/browser issue (nothing reached our Workers); a normal window works.
5. [x] Branch protection (2026-11-22): repository ruleset `main` (D-38). Squash merges only; branches deleted after merge.
6. [x] M0 review summary (below).

### M0 review summary

**Built:** everything listed under "Done (M0)": the two-Worker scaffold, the shared core, Access JWT validation, security headers, tests and CI/CD.

**Exit criteria:** all met:

- hello-world public and admin pages on staging, behind Access;
- TST-03 and TST-04 pass locally, in CI and against real staging;
- CI is green, including the staging deploy, smoke test and ZAP baseline (0 FAIL).

**Deviations:** D-20 to D-38 in §13. The notable ones are:

- staging on `workers.dev` (D-21);
- account-identifying values kept out of the repo and out of the public logs (D-37);
- `npm audit` instead of OSV-Scanner (D-36);
- PRs with 0 required approvals (D-38).

**Incident:** the 2026-11-22 wrong-Worker deploy (below), now prevented by a guard and a post-deploy check.

**Owner follow-ups:**

- review this summary;
- renew the CI tokens before 2027-11-22;
- triage the 3 open Dependabot PRs (they now merge through the PR workflow);
- ~~register the domain before M1 ends~~ **done 2026-11-22** (O-04).
  - Registered with Cloudflare Registrar.
  - Verified from outside: DNSSEC active (DS published); CAA allows Let's Encrypt, Google Trust Services and SSL.com (plus Cloudflare's auto-added backup CAs); SPF `-all` and DMARC `p=reject` (no mail sent yet; M5 revisits).
  - Registrar lock and auto-renew checked by the owner.
  - The domain goes into config/env as `{{DOMAIN}}` when staging moves to it (first step of M1).

**Carried into M1:** ZAP warnings (cache-control ×2, COEP); a token-expiry warning in CI; `backup:verify` (BAK-08).

### M0 exit criteria

| Criterion                                       | State                                                             |
| ----------------------------------------------- | ----------------------------------------------------------------- |
| Hello-world public + admin on staging           | ✅ CI-deployed behind Access; owner sign-in verified (2026-11-22) |
| Admin rejects unauthenticated requests (TST-03) | ✅ locally + CI + staging smoke test                              |
| Headers test passes (TST-04)                    | ✅ locally + CI + staging smoke test                              |
| CI green                                        | ✅ (2026-11-22, incl. staging deploy + ZAP)                       |

### Security review (2026-11-22, after M0)

Two independent reviews (application code; CI, supply chain and GitHub settings) plus live checks of Cloudflare, DNS and the owner's dashboards. Nothing was exploitable; staging was fully behind Access throughout. Fixes:

- **GitHub settings** (D-40): secret scanning and push protection, private vulnerability reporting (the README already promised it), Dependabot security updates, Actions allowlist with SHA pinning, approval for all outside contributors' workflow runs, no admin bypass on `staging`.
- **Deploy integrity:** the deploy job bundle-checks the exact staging build; `deploy-staging.ts` re-runs the bundle check and verifies the public `_headers` is the staging policy; builds refuse a non-production `NODE_ENV`.
- **Dev-only behaviour confined** (D-41): the admin bypass and the public Report-Only CSP also require a loopback host. Top-level Wrangler configs renamed `cg-<app>-local`.
- **Secrets in CI:** the Cloudflare token reaches only the migrate and deploy steps. The ZAP report is published only if redaction succeeds and now also redacts the admin host and team domain. The service-token headers are scoped to the staging host, and the scan fails if it didn't get past Access. Wrangler telemetry off.
- **Admin:** rejects Access tokens older than 24 h (SEC-02) and non-application tokens; strips any app `Set-Cookie` (SEC-08).
- **Tests:** smoke now checks a static asset's headers, that `/_headers` isn't served, and an exact 405. E2E expects an exact 405 and checks `/_headers`. Unit tests 72 → 80.
- **Recorded:** D-39 (separate production credentials by M7), D-37 is defence in depth only.
- **Owner checks:** one service token, Access policies and login methods correct, no other apps, Workers, members or stray API tokens.

### Recurring maintenance

- Quarterly: update the pinned ZAP image digest in `ci.yml` (Dependabot can't), and check the gitleaks version gitleaks-action downloads.
- Before 2027-11-22: renew `ci-staging-deploy` and the `ci-staging` service token (`docs/security/tokens.md`).
- During long breaks: `npx.cmd wrangler logout` on the owner's machine.
- Quarterly (automatic): restore drill, 2 Jan/Apr/Jul/Oct (`restore-drill.yml`); weekly (automatic): `backup:verify`. GitHub emails on failure; record each drill in `docs/runbooks/restore-drill.md`.

### Incidents

- **2026-11-22: first CI staging deploy went to the wrong Workers.** The deploy job's `CLOUDFLARE_ENV=staging` reached `wrangler deploy` on the already-flattened staging config. Wrangler then appended a second `-staging`, creating new Workers `cg-public-staging-staging` and `cg-admin-staging-staging` on `workers.dev` without Access.
  - The public one served the placeholder hello-world page to anyone for about 4 minutes. No private data existed.
  - The admin one failed closed (500: no `ADMIN_EMAIL`).
  - Both were deleted, and `STAGING_ENABLED` was set to false.
  - The smoke test passed only because it hit the real (old) Workers.
  - **Fixes:** `scripts/deploy-staging.ts` now refuses unless the build is the staging config for `cg-<app>-staging`, strips `CLOUDFLARE_ENV`, passes `--name` explicitly, and then verifies (via a per-deploy message) that the expected Worker is running this deploy.
  - Also: Access doesn't issue a session cookie to service tokens, so the ZAP job now sends the service-token headers via ZAP replacer rules.

- **2026-11-22: ZAP report possibly published unredacted.** The first version of the ZAP step redacted `report.md` in place with errors ignored (`|| true`), but ZAP writes the file as its container user, so the redaction almost certainly failed. Runs 45098773201 and 45104646227 then appended the report to their public job summaries.
  - Those scans were fully authenticated, so the report lists alert names and public-staging URLs. The worst case is the staging public hostname (behind Access, and already inferable, see D-37). ZAP's summary report has no request headers, so no token.
  - The hardened version (PR #6) withheld the report and failed instead, which is how this was found.
  - **Fix:** `redact.py` now writes the redacted text to a new file and never edits ZAP's.
  - Owner decision: delete those two runs' records.

### Deviations from the spec

All are recorded in `docs/REQUIREMENTS.md` §13 as D-20 to D-37. The main ones:

- Staging runs on `workers.dev` until the domain exists (D-21).
- Staging serves media from the public host (D-25).
- `ADMIN_EMAIL` is split from the contact-form address (D-28).
- `npm audit` is used instead of OSV-Scanner (D-36).
- Photo files are verified as each one arrives, before storage, rather than only at finalize (stricter; D-51). Removing a single photo is soft with a 30-day restore (D-51).
- Search is rate-limited with one shared key per location instead of per visitor (D-53). Categories without public items are hidden (D-54).
- Backup alerts use Cloudflare Email Sending instead of Email Routing (D-58). The first alert arrived about two hours after the run, so the weekly `backup:verify` stays the check of record.

### Known advisories (accepted, dev-only, below the high/critical CI gate)

- `esbuild <=0.24.2` (moderate, GHSA-67mh-4wv8-2f99): pulled in by `drizzle-kit`'s `@esbuild-kit/*`. It affects esbuild's dev server, which we never run. Re-check when drizzle-kit drops `@esbuild-kit`.
- ~~`minimatch`~~ resolved 2026-11-22 by Dependabot PRs #7 and #11 (minimatch 11).

**Dependency updates merged 2026-11-22** (each verified on staging: deploy, smoke, ZAP 0 FAIL): jose 6.2.17 (#3); astro 7.4.12, @astrojs/cloudflare 14.4.8, wrangler 4.162.0, @cloudflare/vitest-plugin 1.8.2, workers-types (#8); @types/node 26 (matches the Node 26 runtime), Playwright 1.65.1, eslint 10.15, prettier 3.10.1 (#7); typescript-eslint 8.73.0 (#11). `npm audit`: only the 4 moderate esbuild/drizzle-kit findings above remain.

### Dependencies (exact-pinned; one-line justification each)

| Package                                                                             | Where                                                                 | Why                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `astro`                                                                             | apps                                                                  | Settled framework (D-02)                                                                                                                                                                             |
| `@astrojs/cloudflare`                                                               | apps                                                                  | Official Workers adapter for Astro                                                                                                                                                                   |
| `@cg/core`                                                                          | apps                                                                  | Internal shared package (ARC-02)                                                                                                                                                                     |
| `zod`                                                                               | core                                                                  | Validation at trust boundaries (SEC-05, settled stack)                                                                                                                                               |
| `jose`                                                                              | core                                                                  | Standard, dependency-free JWT/JWKS verification for SEC-03 (Web Crypto, works in Workers)                                                                                                            |
| `drizzle-orm`                                                                       | core                                                                  | Settled ORM, parameterised queries                                                                                                                                                                   |
| `drizzle-kit` (dev)                                                                 | core                                                                  | Generates forward-only SQL migrations (OPS-03). Its transitive `@esbuild-kit/*` deps are old but dev-only, never shipped                                                                             |
| `wrangler` (dev)                                                                    | root, apps                                                            | Cloudflare CLI: dev, deploy, D1 migrations, types                                                                                                                                                    |
| `typescript` (dev)                                                                  | root, apps                                                            | Strict typing; held at 6.0 for tool compatibility (D-33)                                                                                                                                             |
| `@astrojs/check` (dev)                                                              | apps                                                                  | Typechecks `.astro` files                                                                                                                                                                            |
| `vitest` (dev)                                                                      | core                                                                  | Unit/integration tests (TST-01)                                                                                                                                                                      |
| `@cloudflare/vitest-plugin` (dev)                                                   | core                                                                  | Runs tests inside workerd (TST-01, D-34)                                                                                                                                                             |
| `@cloudflare/workers-types` (dev)                                                   | core, apps                                                            | Workers runtime types                                                                                                                                                                                |
| `@playwright/test` (dev)                                                            | root                                                                  | E2E across Chromium + WebKit (TST-01)                                                                                                                                                                |
| `@axe-core/playwright` (dev)                                                        | root                                                                  | Accessibility checks in CI (NFR-03)                                                                                                                                                                  |
| `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-plugin-astro`, `globals` (dev) | root                                                                  | Linting incl. the INV-1 import boundary                                                                                                                                                              |
| `prettier`, `prettier-plugin-astro` (dev)                                           | root                                                                  | Formatting                                                                                                                                                                                           |
| `@types/node` (dev)                                                                 | root                                                                  | Types for build/test scripts                                                                                                                                                                         |
| `@jsquash/webp`                                                                     | admin (browser only)                                                  | WebP encoding on the device (D-44): Safari can't encode WebP from a canvas. libwebp compiled to WASM, Apache-2.0, widely used; brings `wasm-feature-detect` (SIMD check). Never in the public bundle |
| `ghcr.io/google/osv-scanner` (container image)                                      | CI                                                                    | Weekly dependency scan against OSV (D-67). Google's official OSV-Scanner, Apache-2.0, pinned by digest (v2.7.1); run like the ZAP image, so no new Action is allowed                                 |
| `fflate` 0.8.3                                                                      | core (admin browser: reads the export zip; the archive zip in step 7) | Zip reading and writing (D-72). MIT, no dependencies, small, widely used                                                                                                                             |
| `mediabunny`                                                                        | admin (browser only)                                                  | Video reading, conversion to H.264 + AAC MP4, trimming and poster frames with WebCodecs (D-61). MPL-2.0, zero dependencies, ~8 M weekly downloads.                                                   |
