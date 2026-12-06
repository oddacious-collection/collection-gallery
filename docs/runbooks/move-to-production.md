# Moving the collection into production (M7 step 6, D-129)

Production starts empty. This moves the collection's **content** from
staging into it once, before launch (D-69, D-113 (13)). It is also the
disaster-recovery path for "staging has it, production lost it".

**What moves:** items (drafts, private and trash included), photos and
videos, categories, tags, fields, hashtag rules, collector records,
documents, grants, settings, pages, revision history and the audit log
(D-120), import keys. **What stays on staging:** contact messages and
replies, analytics, security events, like data, unfinished uploads, the
privacy suite's test rows (D-56), staging's "messages seen" date and its
rebuild marker, and anything you mark "drop".

## Before

1. **Decide keep or drop.** Staging admin → Tools → What will move →
   download the spreadsheet. Write `drop` in the first column of anything
   that must not move (test valuations, test items…); `keep` or leave it
   empty for the rest. Save it outside the repository.
2. **Stop editing staging.** From the move on, edit only in production's
   admin: staging changes are not carried over.
3. **Backblaze download cap.** The media restore downloads about 1 GB
   (staging's backups). Backblaze → Caps & Alerts: make sure the daily
   download cap allows it (the default was used up by 1 GB on 2026-12-04).
4. **Run the plan** (reads staging and production, writes only a scratch
   folder in your temp directory, deleted at the end):

   ```powershell
   npm run move:production -- --drop C:\path\to\marked.csv
   ```

   It prints a table: for every table, staging's rows, the test rows left
   out, staging-only settings, your drops, and what will move. It stops if
   production already has content, if the schemas differ, if any test
   marker would be left, or if a real row mentions a test marker.

## The move

```powershell
npm run move:production -- --drop C:\path\to\marked.csv --write --keys-out $env:TEMP\cg-move-keys.txt
```

1. Takes a **Time Travel bookmark** of production's database and prints it
   with the command that undoes the move.
2. Loads the checked scratch database into production in one import, then
   checks production the same way: every table's rows equal the plan
   ("arrived" column), links intact, no test marker anywhere.
3. Writes the list of private files production now points to.

Then the files (signed in with `wrangler login`; the read-only Backblaze key
loaded as in `restore-media.md`):

```powershell
npm run restore:media -- --to cg-media-private-production --only $env:TEMP\cg-move-keys.txt --dry-run
npm run restore:media -- --to cg-media-private-production --only $env:TEMP\cg-move-keys.txt
```

It must end with "complete". Then **production admin → Tools → Watermark →
Rebuild every public file** (in your browser, keep the tab open; "Carry on"
resumes). Delete the keys file afterwards.

## After

```powershell
npm run move:production -- --verify
```

No test marker anywhere, links intact, every private file in
`cg-media-private-production` and every public file in
`cg-media-public-production`. Then the production smoke test and **the
production leak crawl** (`leak:production`, D-128) must pass on the moved
data: approve a production deploy, or re-run the last one's "Deploy to
production" job. Open a few items behind `cg-prelaunch` to see the photos.

## If something goes wrong

- **The import failed or the result is wrong:** undo with the printed
  bookmark (`npx wrangler d1 time-travel restore cg-production
--bookmark=…`), then fix and run again. Files restored to the private
  bucket can stay: the next restore skips them, and nothing points to them.
- **A drop is refused:** a category is still used by a kept item, or a
  parent category is kept while its child is dropped. Fix the sheet.
- **A file is missing after the media restore:** run it again (it only adds
  what's missing). If Backblaze lacks a file, `backup:verify` on staging.
- **The leak crawl fails:** production is still behind `cg-prelaunch`, so
  nobody else can see it. Follow `production-leak-crawl.md`.
