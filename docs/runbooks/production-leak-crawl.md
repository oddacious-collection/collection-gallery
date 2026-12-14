# The production leak crawl (D-116, D-128, D-180, D-192)

`npm run leak:production` is the last check of INV-1 ("private never leaks"),
done on the real site with the real collection.

## When it runs (D-180)

**Only when you ask** (owner, 2026-12-10: "turn off privacy crawls, from here
on out we're going to run them when I ask for them to be run"). CI's
production deploy no longer crawls, and there is no weekly run. Claude starts
one when you ask for it:

- **Production:** GitHub → Actions → Production leak crawl → Run workflow
  (branch `main`), or `gh workflow run leak-production.yml --ref main`.
- **Staging:** GitHub → Actions → CI → Run workflow on `main` with
  `staging_crawl` ticked, or
  `gh workflow run ci.yml --ref main -f staging_crawl=true`. It deploys
  `main` to staging, then crawls it. Tick `train_final` as well to crawl
  staging before production is offered.
- **At launch:** launch runbook step B3, anonymously.

What still runs on its own: the local leak suite (`leak:local`, with planted
test rows) on every pull request and merge that changes anything that ships
(D-178), before anything can deploy; and your approval of each production
deploy.

**The trade-off you chose (2026-12-10):** a leak that gets past the local
suite, for example one that only shows with production's real data, or your
own edits in the admin (publishing a draft, renaming a tag), stays live until
you ask for a crawl. Claude recommended keeping the weekly production crawl
(it costs you no waiting); you decided against it ("nope, turn them off,
I'll tell you when to run them").

## What it does

Production never holds the leak suite's test rows (D-56), so it can't look for
planted markers. Instead it:

1. **Checks it can see the site.** The home page must be the site's own (not
   Access's sign-in page), fetched anonymously like any visitor. Then a
   **self-check**: it pretends the
   home page's title is private and the home page should be hidden, and both
   must be reported, or the crawler is broken.
2. **Reads production's own private facts from D1, read-only.** About 50
   single `SELECT` statements (`tests/leak/production-facts.ts`; anything
   else is refused by the code). It reads: the storage keys of private files
   (originals, captions, hidden items' photos, inbox photos, documents);
   import keys, file hashes, reply token hashes and like secrets; internal
   IDs; the titles, slugs, old slugs and descriptions of every item that
   isn't public (drafts, private, wishlist, trash); categories and tags with
   no public item; and admin-only text: notes, Instagram captions, collector
   records, document names, grants, messages and their senders, admin-only
   fields, your admin address and the IP addresses in the security log.
3. **Crawls the public site and the media host** like the staging suite: every
   page, link, photo, feed fragment, the sitemap, a few searches (including a
   random handful of hidden items' titles each run) and "Surprise me". It
   fails if any private value appears anywhere, if a hidden item, hidden
   category, old slug or private file answers anything but the identical 404,
   if the admin-only addresses exist on the public host, or if the site sets
   a cookie.

**Hidden addresses are sampled; private text never is (D-192).** Each run
checks:

- 40 hidden items, with all four of each one's addresses;
- 100 hidden or removed photos;
- 10 private originals, captions or documents.

Every kind of hidden thing present (draft, private, wishlist, trashed, a
removed photo) is always among them, and so is every address with unusual
characters; the rest is random, so each run checks different ones. All
hidden categories and admin-only addresses are checked every time. Why
that's enough: whether a hidden thing is served is decided by the same one
or two database queries whatever the item, and only _why_ it is hidden can
change the answer. The public site has no access at all to the private
storage where originals live (`check:bundle` checks that on every build).
And every private value, every photo's storage key included, is still
looked for on every page. The log names the sample's seed.

**It goes slowly on purpose (Train 8).** Since Train 8 the public site has
two limits that would stop any fast visitor, the crawl included:

- Cloudflare's rate-limiting rule: more than 200 requests in 10 seconds
  from one address is blocked for 10 seconds;
- the site's own limit on pages it has to build fresh: more than 120 a
  minute per visitor gets "try again later".

So the crawl sends at most 12 requests a second in all, and at most 1.8 a
second for anything but photo files (on its first pass almost every page
it asks for is built fresh). If it still gets a "try again later" (429),
everything waits about a minute and that request is tried again, twice. A
429 is never a pass and never a leak; if it persists, that check fails as
"could not be checked". The staging crawl keeps to 12 a second (staging's
own limit is set high); the local suite isn't paced.

**Server errors are not leaks (D-192).** If the site answers with a server
error or doesn't answer in time, the crawler waits (about 2, 5, then 10
seconds), tries again and slows itself down. A check that still can't be
done fails as "could not be checked", counted apart from possible leaks. A
hidden address that answers normally (200) or redirects is never retried:
that is what a leak looks like. A not-found page that looks different is
compared with a made-up address of the same kind fetched at that moment,
and fails only if it keeps differing.

**Text is matched in pieces** ("segments"): a note or description is cut at
line breaks and at the characters a web page or Markdown may change (`& < > " '`
`* _ # [ ]` and so on), and each piece of 12 or more characters (6 or more for
titles, names, addresses and labels) is looked for, up to its first 48
characters. A shortened or reformatted copy is still found.

**What it deliberately skips:**

- Text that also appears in the public content (a hidden item titled like a
  public one, a note quoting a public description). The log counts these as
  "skipped as also public text".
- Numbers and dates (prices, values, purchase dates): short numbers turn up by
  chance on any page. The sentinel suite (`leak:local` before every deploy,
  `leak:staging` after it) proves those code paths instead.
- Private words (titles, names, notes) in the site's bundled code under
  `/_astro/`: it is built without the database, and minified code is full of
  everyday words. Keys, hashes and IDs are still looked for there (D-130).
- robots.txt's own fixed text: anything added to it is still checked (D-130).

**What the log shows:** labels and counts only, never values, because GitHub
logs are public. For example `hidden item title #3` or `master key #120`.

With today's empty production database it finds nothing private to look for,
says so, and still checks the self-check, the admin-only addresses, cookies
and the basic pages. It becomes the real gate once step 6 moves the
collection in.

## Cost and side effects

- No money: D1 reads (about 50 queries) and one crawl, all inside the free
  allowances. Time: about 15 seconds of reading (4 queries at a time) plus the
  crawl. On 2026-12-11 it made 10,293 requests in 2.3 minutes, 7,649 of them
  hidden addresses. With sampling (D-192), expect about 2,600 requests; at
  Train 8's pace (1.8 pages a second, above) that is **about 20–25
  minutes**. The job allows 60. The log ends with the time taken. `--full`
  checks every hidden address, as before: at that pace about 40 minutes
  (the ~1,700 hidden-item addresses count as pages; photo files only need
  the 12 a second), still inside the job's 60.
- **It shows up in the security log.** The crawl is one visitor asking for
  thousands of pages and hidden addresses, so the hourly detections will
  report it (very heavy use, maybe bulk downloading: about 2 findings) in
  the next daily email; its not-found answers are summarised, not logged
  one by one. Those findings come from a GitHub address after a crawl you
  asked for: a receipt that the crawl ran, with no exemption on purpose
  (D-135).
- It writes nothing to the content database. Its requests are noted in the
  request log like anyone's.

## When it fails

A failure means private data **may be visible to anyone right now**.

1. **Read the failure lines** in the job log. Each names where (a page or a
   label) and what (a label such as `item note #2`), or which address didn't
   answer 404. The summary splits them into **possible leaks** and checks
   that **could not be checked** (the site kept erroring), and a "Site
   health" line counts the server errors seen.
   - _Only "could not be checked" failures:_ nothing private was found; the
     site was struggling (2026-12-11: 358 such failures under the crawl's
     own load, all fine 25 minutes later). Run it again later. If the same
     addresses keep erroring, that is a bug in the site to fix, but not a
     leak.
2. **Rule out the harmless causes first:**
   - _A change you made in the admin during the run_ (you published an item
     while the crawl ran, so its title was "hidden" when read). Re-run the
     job; if it passes, that was it.
   - _A coincidence:_ a private piece of text that happens to be on the site
     for another reason (for example a hidden item titled exactly like a
     word in the site's menus). To see which value a label stands for, run
     the crawl on your own computer, never in CI:

     ```powershell
     $env:CLOUDFLARE_ACCOUNT_ID = Read-Host 'Cloudflare account ID'
     npm.cmd run leak:production -- --explain
     ```

     It uses your own `wrangler login` to read D1 and prints, for each
     failure, the value behind the label. Rename the private text, or tell
     Claude (a coincidence can be skipped by adding its kind to the
     "public text" rules, never by printing it in the repository).

3. **If it is a real leak, contain it first:**
   - **Fastest (5 minutes): put the public hosts behind Access.** Follow
     "Closing the public site in an emergency" in
     [`security-scans.md`](security-scans.md). Everyone but you is then
     turned away. While it's closed, CI's production checks fail; that's
     expected until it reopens (D-141).
   - **Or roll the public Worker back** to the version before the deploy:
     `npx.cmd wrangler rollback --config apps/public/wrangler.jsonc --env production`
     (check `npx.cmd wrangler rollback --help` first; it asks which version).
   - **How fast it stops showing (Train 8, D-195):**
     - Closing behind Access: at once.
     - A rollback or a fixing deploy: at once, because stored copies are
       labelled with the Worker version that made them and a different
       version never serves them.
     - Fixing the data in the admin (hiding the item, editing the text):
       within about 15 seconds, because every public change moves the
       change counter.
     - To force everything fresh without a deploy:
       `npx.cmd wrangler d1 execute cg-production --remote --command "UPDATE public_version SET version = max(version + 1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) WHERE id = 1"`
       (about 15 seconds).
     - A visitor's own browser may still show a photo it already loaded,
       for up to a day (D-119 (7)).
4. **Then fix it** with a test that would have caught it (a sentinel in
   `tests/leak/sentinels.sql` for the column that leaked), and record what
   happened in PROGRESS.

Claude reports a failed run to you; GitHub doesn't email you about runs
started by hand.

## Running it by hand

**In GitHub (usual):** Actions → Production leak crawl → Run workflow, branch
`main`. About 20–25 minutes expected (Train 8's pace); no approval needed.

**Every hidden address, or the same sample again:** in GitHub, tick
**full** when you click Run workflow (or
`gh workflow run leak-production.yml --ref main -f full=true`) to check
every hidden address and private file, as before D-192: worth it after a
big import or a change to how hiding works. On your computer, `-- --full`
does the same, and `-- --seed N` (with the seed a run's log printed)
checks exactly the same sample again, for example after fixing a failure.

**On your computer** (for `--explain`, or while GitHub is down):
`npm run leak:production` needs `CLOUDFLARE_ACCOUNT_ID`; in
CI also `CLOUDFLARE_API_TOKEN` (locally your `wrangler login` is used). The
origins come from `apps/public/wrangler.jsonc`. The commands are under "When
it fails", step 2.

## Setting up the crawl environment (you, once, about 15 minutes; done)

The crawl can't use the `production` environment: that one needs your
approval each time, and its Cloudflare token can deploy. So it gets its own
environment, `production-crawl`, with no reviewer, holding a token that can
only **read** the database, like `production-backups` (D-126 (7)).

1. **A read-only Cloudflare token.** Cloudflare dashboard → Manage Account →
   Account API Tokens → Create Token → Custom token:
   - Name: `ci-production-crawl-read`
   - Permissions: **Account → D1 → Read**. Nothing else.
   - Account resources: your account. TTL: one year from today.

   Copy the token when it is shown (it is shown once).

2. **GitHub → the repository → Settings → Environments → New environment**,
   name `production-crawl`. **Deployment branches and tags:** "Selected
   branches and tags" → add `main`. **No required reviewers.** Then add these
   environment secrets:

   | Secret                  | Value                                                                    |
   | ----------------------- | ------------------------------------------------------------------------ |
   | `CLOUDFLARE_API_TOKEN`  | the token from step 1                                                    |
   | `CLOUDFLARE_ACCOUNT_ID` | your account ID (Cloudflare dashboard → account home → Account ID)       |
   | `ACCESS_TEAM_DOMAIN`    | the same team domain as in `production` (only used to hide it from logs) |

3. **Try it:** Actions → Production leak crawl → Run workflow, branch `main`.
   It should pass in about 20–25 minutes. If it stops at "Is the production-crawl
   environment set up?", a secret is missing. If Wrangler refuses the token
   (an authentication error), tell Claude: Cloudflare's documentation says
   D1 Read is enough to read, but only a real run proves it.

Before launch this environment also held an Access service token
(`ci-production-crawl`) to get past `cg-prelaunch`; it was removed from
GitHub on launch day (B10), and the crawl has been anonymous since (D-141).

**Launch day (2026-12-09):** the first anonymous run by hand (run 48237700148) passed: 7,527 requests, no leaks, 3.5 minutes.
