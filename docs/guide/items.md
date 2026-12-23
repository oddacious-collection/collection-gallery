# Items

An item is one thing in your collection (or on your wishlist): its photos, title, description, categories, tags and fields.

## Creating an item

1. Choose **New item** in the menu.
2. Give it a title. You can change everything later.
3. Add photos (see [Photos and videos](photos-and-videos.md)), at least one category (see [Categories](categories.md)) and, if you like, tags and fields.

A new item starts as a **draft**: only you can see it.

## Draft, private or public

- **Draft**: work in progress; only you see it.
- **Private**: finished, but kept to yourself; only you see it.
- **Public**: everyone can see it on the public site.

To publish, an item needs at least one **photo** and at least one **category**. The editor lists anything missing. Before you publish, it reminds you to check the photos for faces, addresses, receipts or other personal details, and to fill in alt text. **Approve, add to queue** next to it lets the site publish the item later by itself: see [The posting queue](posting-queue.md).

Making an item private (or moving it to the trash) removes it from the public site at once: its page, lists, search, link previews and its photos.

**Publish**, **Make private**, **Back to draft** and **Save and close** take you back to the list you opened the item from: Drafts if you came from Drafts, or the item list with the same search, filters, sort and page; also Browse, the review scroll or the review queue. A note at the top confirms what changed (with a link to the public page after publishing). The link at the top of the editor goes back there too.

## Details

- **Title** and **description**: the description can use simple formatting, such as **bold**, _italic_, lists and links.
- **URL name**: the item's address on the public site. If you change it, the old address keeps working and forwards to the new one.
- **Posted**: the date shown publicly, and the one lists sort by. It is set when you first publish on this site, and you can change it.
- **Originally posted**: when the item was first posted somewhere else. For items brought in from Instagram it is the Instagram post's date. It stays private: only its year shows publicly, in the credit line under the photos (_Photo © 2014 …_). Leave it empty for things you never posted elsewhere.
- **Licence** and **watermark**: per-item choices; they take effect when watermarks and licences go live.

## Private records

These are never shown publicly:

- **Purchase price** (in US dollars) and **purchase date**.
- **Open to parting with**: see [Wishlist and parting](wishlist.md).
- **Notes**: anything you want to remember. Notes are searchable in the admin and kept in the item's history.

## Collector records

The **Collector records** card, under Details, keeps the paperwork side of an item. None of it is ever shown publicly.

- **Valuations**: a date, a value in US dollars, where it came from (an appraiser, an auction record, a price guide) and a note. Keep adding them over the years: the **latest by date** is the item's **current estimate**, shown in the item list (where you can also filter and sort by it).
- **Provenance**: the item's story as a timeline: acquired, gifted, appraised, restored, exhibited or other, with a date, who it was from, to or by, and a description. Old records are often vague, so the date can be just a year (1987) or a year and month (1987-05).
- **Documents**: receipts, certificates, letters. PDF, JPEG, PNG or WebP files up to 25 MB each, attached to the item in general or to one provenance event. PDFs are kept exactly as they are. Pictures lose their hidden details (such as where and when a photo was taken) before they are stored; a photo taken sideways keeps only the note that turns it the right way up. Documents are only ever downloaded, never opened in the page.

Each entry has **Edit** and **Delete**. A deleted valuation or provenance event stays in the item's history, and restoring an earlier version brings it back. A document goes to the trash for 30 days instead (**In the trash**, under the documents), then is deleted for good. Every change is recorded in the audit log.

## Looking up a book by ISBN

For a book, open **Look up a book** (above Fields), type the ISBN from the back cover or the copyright page (10 or 13 digits, with or without hyphens; on an iPhone the camera's Live Text can copy it), and press **Look up**. The site asks Open Library (openlibrary.org, a free public catalogue) and shows the title, authors, publisher and year it found. Open Library is sometimes wrong, especially for older books (an author linked to the wrong person, say), so check it: correct anything in its box, untick anything you don't want (several authors are separated with a semicolon), choose which category the book fields belong on (a category called Books comes first), and press **Fill in**.

- The first time, this makes four **public** fields, **Authors** (several values), **Publisher**, **Year** and **ISBN**, and adds them to that category, so every book under it gets them. Later lookups reuse them. You can rename them or make them private on the [Fields](fields.md) page.
- Covers are never added: they belong to their publishers. Photograph your own copy instead.
- If Open Library doesn't know the ISBN, or can't be reached, nothing changes; type the details yourself.
- Open Library sees the ISBN and the site's public address, never yours.

## Looking up an older book by title

Books from before about 1970 have no ISBN. In the same **Look up a book** box, under **No ISBN? By title and author**, type the title (and, if you like, the author; a surname is enough) and press **Search**. Or type the **Library of Congress number** from the copyright page (like 63-16185); it is searched on its own.

Open Library shows up to five suggestions, each with its authors, the year it was first published, how many editions it knows and a few of their publishers, and a link to its page on Open Library. **Its details for older books vary** (it has credited a book to the wrong author before), so treat them as suggestions. Press **Use this one** on the one that matches your copy: the same box as the ISBN lookup opens, to correct, untick and **Fill in**. Nothing is filled in until you press Fill in.

- **Year** starts as the year the book was _first_ published: change it to your copy's year if it is a later printing.
- **Publisher** starts empty, because Open Library lists the publishers of every edition, in no particular order. Type your copy's.
- Open Library sees only what you typed and the site's public address, never yours.

## Fields

The **Fields** card shows the fields that this item's categories use. See [Fields](fields.md).

## History

Every save is kept. **History** (at the bottom of an item's page) lists each change: what changed, when. You can **restore** an older version; that brings back its text, categories, tags, fields, valuations and provenance, but never changes whether the item is public. Restoring is itself saved in the history, so you can always go back.

## The trash

**Move to trash** hides an item everywhere at once. It stays in **Trash** for 30 days: **Restore** puts it back as it was. After 30 days it's deleted for good (your nightly backups keep copies for longer; see [Backups and safety](backups-and-safety.md)). **Delete permanently** in the trash deletes it at once.
