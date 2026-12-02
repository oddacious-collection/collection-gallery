# Spreadsheet and archive

## The spreadsheet

**Items → "Download or edit everything as a spreadsheet"** gives you every item (not in the trash) as a CSV file for Excel or Numbers, or as JSON. Every field is there, private ones included, so keep the file safe.

To make bulk edits:

1. Download the CSV.
2. Edit it. Delete columns you aren't changing: only the columns in the file are applied.
3. Upload it on the same page. You get a **preview** of exactly what would change, row by row, with anything wrong explained.
4. **Apply** the changes. Each row succeeds or fails on its own, and every change goes into the items' history.

Notes on columns:

- “id” or “slug” (URL name) matches existing items; a row with neither makes a new item (it needs a “title”).
- “categories” are written as paths, such as “meteorites/pallasites”; “tags” by name. Separate several with “; ”.
- “notes”: your private notes.
- “field:…”: one column per field, such as “field:weight-g”. Separate several values with “; ”. A field only takes a value if the item's categories use it (adding the category in the same row is fine).
- An empty cell in a column you kept **clears** that value.
- A new row can't reuse a URL name that another item used before (old addresses keep forwarding to that item).
- Spreadsheet formulas in cells are made harmless, so a cell starting with “=” is just text.

## The full archive

**Items → "download a full archive"** builds a zip of **everything**: the database as JSON, every original photo and video, caption files and documents, with readable folder names. Very large collections come in parts of up to 2 GB. Downloading starts at once while it's built.

This is your own complete copy, separate from the nightly backups (see [Backups and safety](backups-and-safety.md)).
