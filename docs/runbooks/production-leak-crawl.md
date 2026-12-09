# The production leak crawl (D-116, D-128, D-136)

`npm run leak:production` is the last check of INV-1 ("private never leaks"),
done on the real site with the real collection.

## When it runs (D-136, D-139)

- **After a production deploy that changes what the public site reads or
  shows.** CI's `deploy-production` job compares the deploy with the last
  commit deployed to production. If anything changed under `apps/public/`,
  `packages/core/` (except its admin and mail code), `tests/leak/` or
  `scripts/leak-`, the crawl runs right after the smoke test. If not, it is
  skipped. **Images and fonts alone don't count (D-139):** if every such file
  is an `.ico`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.avif`, `.gif`, `.woff` or
  `.woff2` under `apps/public/public/` (a new site icon, say), it is skipped.
  One template, `_headers`, script, style or SVG among them and it runs. The
  step "Does this deploy touch the public site?" says which, in one line. If
  no earlier production deploy can be found, or the comparison fails, it
  runs. Staging's crawl follows the same rule (the same script,
  `.github/scripts/public-scope.sh`).
- **Every Monday at 08:13 UTC**, from the workflow `Production leak crawl`
  (`.github/workflows/leak-production.yml`). This covers the deploys that
  skipped it and your own edits in production (publishing a draft, renaming
  a tag), which no deploy crawls. It needs no approval: see "Setting up the
  weekly crawl" below.
- **By hand, whenever you like:** GitHub → Actions → Production leak crawl →
  Run workflow (branch `main`). For example, after a big batch of edits in
  the admin, or once an admin-only deploy is live.
- **At launch:** launch runbook step B3, anonymously.

The cheap local leak suite (`leak:local`, with planted test rows) still runs
on every pull request and every merge, before anything can deploy. The
staging crawl runs when a merge changes the public site (D-111, D-112).

**The trade-off you accepted (2026-12-07):** a leak that got past the local
suite in a deploy classed as not touching the public site could stay live
until the next weekly crawl, at most a week.

## What it does

Production never holds the leak suite's test rows (D-56), so it can't look for
planted markers. Instead it:

1. **Checks it can see the site.** The home page must be the site's own (not
   Access's sign-in page); before launch it gets through `cg-prelaunch` with
   the `ci-production` service token. Then a **self-check**: it pretends the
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
  allowances. Time: about 1 minute of reading plus the crawl (with the
  collection in, about 8,200 requests: 18 to 22 minutes before D-138's
  speed-up, expected under 10 after it; the log ends with the time taken).
- **It shows up in the security log.** The crawl is one visitor asking for
  thousands of pages and hidden addresses, so the hourly detections will
  report it (very heavy use, maybe bulk downloading: about 2 findings) in
  the next daily email; its not-found answers are summarised, not logged
  one by one. Those findings come from a GitHub address within an hour
  after a production deploy you approved, or on Monday morning from the
  weekly run: a receipt that the crawl ran, with no exemption on purpose
  (D-135).
- It writes nothing to the content database. Its requests are noted in the
  request log like anyone's.

## When it fails

A failure after launch means private data **may be visible to anyone right
now**. Before launch (`cg-prelaunch` still in place) only you and the service
token can see the site, so there is time to fix forward.

1. **Read the failure lines** in the job log. Each names where (a page or a
   label) and what (a label such as `item note #2`), or which address didn't
   answer 404.
2. **Rule out the harmless causes first:**
   - _A change you made in the admin during the run_ (you published an item
     while the crawl ran, so its title was "hidden" when read). Re-run the
     job; if it passes, that was it.
   - _A coincidence:_ a private piece of text that happens to be on the site
     for another reason (for example a hidden item titled exactly like a
     word in the site's menus). To see which value a label stands for, run
     the crawl on your own computer, never in CI:

     ```powershell
     $env:CF_ACCESS_CLIENT_ID = Read-Host 'ci-production Client ID'
     $env:CF_ACCESS_CLIENT_SECRET = Read-Host 'ci-production Client Secret'
     $env:CLOUDFLARE_ACCOUNT_ID = Read-Host 'Cloudflare account ID'
     npm.cmd run leak:production -- --explain
     ```

     It uses your own `wrangler login` to read D1 and prints, for each
     failure, the value behind the label. Rename the private text, or tell
     Claude (a coincidence can be skipped by adding its kind to the
     "public text" rules, never by printing it in the repository).

3. **If it is a real leak after launch, contain it first:**
   - **Fastest (2 minutes): put the public hosts back behind Access.**
     Zero Trust → Access controls → Applications → add back an application
     like `cg-prelaunch` over the apex, `www` and media hostnames (see
     `production-setup.md`, part D). Everyone but you is then turned away.
   - **Or roll the public Worker back** to the version before the deploy:
     `npx.cmd wrangler rollback --config apps/public/wrangler.jsonc --env production`
     (check `npx.cmd wrangler rollback --help` first; it asks which version).
   - Pages are kept at the edge for at most 60 seconds (D-113 (6)), so the
     leak stops showing within a minute of either.
4. **Then fix it** with a test that would have caught it (a sentinel in
   `tests/leak/sentinels.sql` for the column that leaked), and record what
   happened in PROGRESS.

A failed **weekly** run reaches you the way the other weekly checks do:
GitHub emails you that the scheduled run failed. If the workflow is ever
paused or stops running, Monday's schedule heartbeat fails and emails you.

## Running it by hand

**In GitHub (usual):** Actions → Production leak crawl → Run workflow, branch
`main`. Under 10 minutes expected (D-138); no approval needed.

**On your computer** (for `--explain`, or while GitHub is down):
`npm run leak:production` needs `CF_ACCESS_CLIENT_ID` and
`CF_ACCESS_CLIENT_SECRET` (a service token allowed through `cg-prelaunch`;
not needed once `PRODUCTION_LAUNCHED=true`) and `CLOUDFLARE_ACCOUNT_ID`; in
CI also `CLOUDFLARE_API_TOKEN` (locally your `wrangler login` is used). The
origins come from `apps/public/wrangler.jsonc`. The commands are under "When
it fails", step 2.

## Setting up the weekly crawl (you, once, about 15 minutes)

The weekly run can't use the `production` environment: that one needs your
approval each time, and its Cloudflare token can deploy. So it gets its own
environment, `production-crawl`, with no reviewer, holding a token that can
only **read** the database, like `production-backups` (D-126 (7)).

1. **A read-only Cloudflare token.** Cloudflare dashboard → Manage Account →
   Account API Tokens → Create Token → Custom token:
   - Name: `ci-production-crawl-read`
   - Permissions: **Account → D1 → Read**. Nothing else.
   - Account resources: your account. TTL: one year from today.

   Copy the token when it is shown (it is shown once).

2. **Its own Access service token** (before launch only; the one CI's
   deploys use can't be copied, Cloudflare showed its secret only once).
   Zero Trust → Access controls → Service credentials → Service tokens →
   Create: name `ci-production-crawl`, duration one year. Copy the Client ID
   and Client Secret. Then Access controls → Applications → `cg-prelaunch` →
   its Service Auth policy → add `ci-production-crawl` next to
   `ci-production`. Not `cg-admin`.
3. **GitHub → the repository → Settings → Environments → New environment**,
   name `production-crawl`. **Deployment branches and tags:** "Selected
   branches and tags" → add `main`. **No required reviewers.** Then add these
   environment secrets:

   | Secret                    | Value                                                                    |
   | ------------------------- | ------------------------------------------------------------------------ |
   | `CLOUDFLARE_API_TOKEN`    | the token from step 1                                                    |
   | `CLOUDFLARE_ACCOUNT_ID`   | your account ID (Cloudflare dashboard → account home → Account ID)       |
   | `CF_ACCESS_CLIENT_ID`     | from step 2                                                              |
   | `CF_ACCESS_CLIENT_SECRET` | from step 2                                                              |
   | `ACCESS_TEAM_DOMAIN`      | the same team domain as in `production` (only used to hide it from logs) |

4. **Try it:** Actions → Production leak crawl → Run workflow, branch `main`.
   It should pass in under about 10 minutes. If it stops at "Is the production-crawl
   environment set up?", a secret is missing. If Wrangler refuses the token
   (an authentication error), tell Claude: Cloudflare's documentation says
   D1 Read is enough to read, but only a real run proves it.

**On launch day** (launch runbook B10): delete the `ci-production-crawl`
service token too, and remove `CF_ACCESS_CLIENT_ID` and `_SECRET` from
`production-crawl`. The read-only Cloudflare token stays.
