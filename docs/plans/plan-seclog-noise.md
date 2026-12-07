# Plan: security log noise (Train 0, before launch)

Status: **AGREED, 2026-12-06**. Owner answers:

- **Q1:** accept about 2 findings per production deploy from our own crawl after launch; no secret header.
- **Q2:** old Scanning and Enumeration findings expire on their own.

For the M7 builder. Builds on the inbox entry "Security log: stop logging and alerting on internet background noise" (same folder, `backlog-inbox.md`); this file supersedes its "Agreed direction" where they differ, and says why. Code read on `main` at 8a05280.

## Why

The Security page and the daily digest fill with findings that tell the owner nothing: a site that serves nothing at `/wp-admin` or at a hidden item's address answers 404, and that's the site working. Today the noise is our own tools (the production leak crawl on every deploy; Lighthouse). After launch, internet background scanning and search engines following old links will add the same kinds. Nothing here is urgent or costs money (see "The budget question"), but it repeats on every deploy, so it goes in before launch.

## What changes

1. **Drop findings (b) `scanning` and (c) `enumeration`** (`packages/core/src/admin/request-log.ts`): their branches in `runDetections`, the `notFound`, `probes` and `missingItems` entries in `DETECTION_LIMITS`, the matching columns in `hourCounts`, their digest lines, and the "Scanning" / "Trying hidden or missing items" text in `docs/guide/security.md`. **Keep their labels in `FINDING_WORDS`** so findings already stored still display (they expire after 12 months; question 2).

2. **One high-signal check in their place: "Attack path answered".** A request whose path matches `PROBE_PATTERNS` and gets a **2xx or 304** answer is a real misconfiguration (a `/.env` or `/.git` that exists). New finding kind `probe_answered`, emailed **at once** like the admin alerts, not left for the digest.
   - **Marked when written, not matched hourly.** `logRequest` (`packages/core/src/seclog.ts`) already builds each row; it sets `rule` to `probe` (refused or not found) or `probe_answered` (2xx/304) when the path matches, unless a refusing rule is already set. The pattern list and matcher move from `request-log.ts` to `seclog.ts` (shared, imports nothing admin-only), and `request-log.ts` imports them.
   - **Why:** the hourly query already binds 69 of D1's 100 parameters (the 31 patterns twice, plus 7: R-11). A third use would pass 100 and fail at run time. With the mark written on the row, the hourly query binds no patterns at all, which also settles R-11.
   - **A `probe_answered` row always gets written**, past the logging allowance and past the summarizing in (3), so it can never be hidden in a summary.
   - The finding is made by the admin's hourly run (the public Worker has no mail binding), so "at once" means within the hour, like the other hourly detections.

3. **Junk 404s become summary rows** (readability of the Security page after launch; the cost is already small).
   - Requests marked `probe` (attack path, refused or not found) are never written one by one: they're counted in the Worker's memory and written as one summary row a minute per visitor, exactly like today's overflow (`OVERFLOW_RULE`), with its own rule (`probe_summary`) so the Security page can say "N attack-path requests, e.g. /wp-login.php" (keep one sample path).
   - Ordinary 404s: **the first 10 per visitor per minute are written as rows** (so a broken link a real visitor followed can still be found); after that they're summarized the same way (`not_found_summary`).
   - Reuse the existing `summary` rate-limit binding with distinct keys (`probe:` and `404:` prefixes); no Wrangler change. The in-memory counts follow the overflow map's rules (bounded size; an undercount when Cloudflare recycles an instance, already accepted in D-118 (3)).

4. **Verified crawlers.** A request with Cloudflare's verified-bot category set (the `bot` column, from `request.cf.verifiedBotCategory`) makes **no finding of any kind except `probe_answered`**, and doesn't count toward (d) bulk downloading or "very heavy use". It's still rate-limited and still logged like anyone. A user agent merely _claiming_ to be Googlebot is an ordinary visitor. **Can't be checked before launch:** no crawler gets past `cg-prelaunch`, so the column is empty in production today. After launch, look at the column after a week (on the "Later" list).

5. **Unchanged:** (a) admin from a new place / without Access; (d) bulk downloading and very heavy use (for everyone except verified crawlers); (e) third-tier limit blocks and the contact ceiling.

6. **Dropped from the inbox entry: the Access service-token exemption** (no findings for requests carrying a valid CI service-token assertion). It would only work until launch day, when `cg-prelaunch` goes and the crawl becomes anonymous. After launch each production deploy's crawl leaves about 2 findings (very heavy use, maybe bulk downloading). Recommendation: accept them as a receipt that the crawl ran. The alternative, a secret "this is our crawl" header, is a detection off-switch that an attacker could use if it leaked (question 1).

## The budget question (inbox "open question"), answered from the code

- **D1 rows:** the logging allowance (120 a minute per visitor on the public Worker) caps what one visitor writes. A whole production crawl (about 8,200 requests in 6 minutes from one runner) writes about 720 rows plus 6 summary rows, about 2,200 row writes with the two indexes. Workers Paid includes 50 million a month.
- **Workers Logs:** `logEvent` fires only when a row can't be written (`request_not_logged`), not per request.
- **So what was "used up" is the per-visitor logging allowance itself**, which is the design working ("beyond the logging allowance"). No paid limit is near. If the owner saw a specific meter in the Cloudflare dashboard, they can say which, but nothing here suggests money.

## Tests (Vitest in workerd)

- A burst of 404s from one visitor: the first 10 a minute become rows, the rest one summary row; no finding.
- Attack-path 404s: no rows one by one, one `probe_summary` row a minute with the count and a sample; no finding.
- An attack path answered 200 (and 304): its own row even past the allowance; a `probe_answered` finding; the email goes out.
- A verified-bot visitor past the bulk and heavy-use thresholds: no finding; the same visitor hitting an answered attack path: a finding.
- **Route guard:** none of the public site's real routes (home, items, item, category, feed, slideshow, search, embed, media, contact, about, privacy, using-photos, sitemap, robots) matches `PROBE_PATTERNS`, so a future route can't trigger a false alarm. (Note `/admin` and `/login` are in the list; the public host serves neither.)
- R-11: the hourly query's bound parameters stay under 100 (now a handful).
- Old `scanning` and `enumeration` findings still render on the Security page.

**Leak suite:** not needed (D-111: this changes what the log keeps, not what the public site reads or shows). The production deploy runs the crawl anyway.

## Docs

- `docs/guide/security.md`: what each remaining finding means; summary rows; verified crawlers.
- §13: a decision amending D-118 (4) and (3) (the coordinator assigns the number).
- PROGRESS: replace the "Security log tuning" backlog entry with R-10 only ("after about 4 weeks of real traffic"), since R-11 is done here.

## Size, cost, risk

- **Size:** about 1 day with tests (the inbox said half a day; the marking change and the extra tests add a few hours).
- **Money:** none; slightly fewer rows written.
- **Moving parts:** none new (no binding, no migration, no secret).
- **What can break:** a real scan going unnoticed. Guard: the attack-path check now looks for exactly what matters (an answer that shouldn't exist), the bulk and heavy-use detections stay, and summary rows keep the counts and a sample. A wrong mark could hide an attack path in a summary; the "answered" rows bypass summarizing, and the tests cover both.
