# Restore photos and documents (BAK-07)

What is backed up: every object in **`media-private`** (photo masters,
documents, inbox originals), hourly, into the B2 bucket
`oddacioustreasures-com-staging-media-backups` under `media-private/<key>`.
Deleted originals stay as hidden prior versions for 365 days.

Public photo sizes (`media-public`) are **not** backed up: they are made
from the masters (BAK-03).

**Before any restore, check the spending caps:** Backblaze → **Caps & Alerts** first. A restore downloads every file it
restores, and once a daily cap is reached Backblaze refuses more until
midnight UTC (the tools then say "cap is reached"; Backblaze's code is
`download_cap_exceeded`). Since 2026-12-06 each cap is $1 a day, which covers
a full restore of today's collection (about 1 GB) with room to spare; for
anything much bigger, raise the download cap before starting and set it back
afterwards.

## One file

1. Find the key: the admin's **Download original** link shows the photo; the
   key is `media.original_key` in the database.
2. In Backblaze, open the media bucket, browse to `media-private/<key>`
   (tick **Show hidden files** if it was deleted), download it.
3. Put it back:

   ```powershell
   npx.cmd wrangler r2 object put cg-media-private-staging/<key> --file <downloaded file> --remote
   ```

## Many files or the whole bucket (M7 step 6, D-120)

`npm run restore:media` (`scripts/restore-media.ts`) copies the backup into
an R2 bucket and checks every file against the SHA-1 Backblaze recorded when
it was uploaded; R2 itself refuses an upload whose bytes don't match. It
only **adds** files that are missing: it never overwrites or deletes, so it
is safe to run again, and an interrupted run carries on where it stopped. It
refuses any bucket with "public" in its name. It prints counts only.

Needs: `wrangler login` (R2 is reached as you, no R2 key) and a read-only
Backblaze key in `B2_VERIFY_KEY_ID` / `B2_VERIFY_APP_KEY` (load them with a
loader script, never type them on the command line).

```powershell
npm run restore:media -- --to cg-media-private-staging --dry-run
npm run restore:media -- --to cg-media-private-staging
```

- `--dry-run` says how many files would be restored, and changes nothing.
- `--only <file>`: only the keys listed (one per line), e.g. the files a
  moved database points to.
- `--from <b2 bucket>`: another backup bucket (default: staging's).
- `--scratch`: the **media half of the restore drill**. Creates
  `cg-restore-scratch-<time>`, restores everything into it, checks every
  file again byte for byte, then empties and deletes it (`--keep` keeps it).
  The live buckets are never touched.

What the counts mean: **restored** (copied and checked), **already there**
(same SHA-1 as the backup), **conflicts** (a file of that name is there but
differs: left alone, look at it by hand), **corrupt in backup** (Backblaze's
copy didn't match its recorded SHA-1 twice: run Backup verify), **failed**
(network or R2 errors: run it again). The run ends with "complete" only if
every selected file is in the bucket and matches.

## If `media-public` is lost (or on a new site)

Public files are never restored: they are made again from the masters.
Admin → **Tools → Watermark → Rebuild every public file**. It re-makes every
photo and video (the trash included, and video captions) in your browser,
one at a time; you can stop and **Carry on** later, and it remembers where it
got to (the start time is kept in Settings, per environment). Keep the tab
open while it runs. Photos waiting in the **inbox** keep their public sizes
where they are: assign them to an item (or remove them) first.
