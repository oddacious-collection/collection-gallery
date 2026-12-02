# Backups and safety

## What is backed up

- **Every night**, the whole database is copied to Backblaze (a second company, separate from Cloudflare). Daily copies are kept for 30 days and monthly copies for a year. They're locked, so they can't be deleted early, even by mistake.
- **Every hour**, new original photos and videos are copied there too, and kept for a year after you delete them.
- Once a week an automatic check confirms the latest backups are there and complete, and every few months a full restore is rehearsed. (The weekly check runs on GitHub, so it pauses while GitHub is unavailable; the backups themselves keep running.)

## If a backup alert arrives

An email "backup FAILED" means one run didn't finish. Nothing is deleted when that happens: the backup job can't delete anything. It runs again an hour later; one alert on its own is usually a passing hiccup at Cloudflare or Backblaze. If alerts keep coming, pass them on to whoever maintains the site; the message says where to look.

## Ways to get things back

From quickest to biggest:

1. **Undo an edit**: restore an older version from the item's **History**. See [Items](items.md).
2. **Undo a delete**: items, photos, inbox photos and tags wait in the trash for **30 days**.
3. **Your own copy**: download the full archive at any time. See [Spreadsheet and archive](spreadsheet-and-archive.md).
4. **A restore from backup**: for anything older or bigger; ask whoever maintains the site.

## Signing in safely

Keep your passkeys (on your phone and computer) and your GitHub and Google recovery codes somewhere safe and offline. Either account is enough to sign in, so protect both with a passkey.
