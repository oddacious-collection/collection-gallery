# M3 questions for the owner (answered, 2026-11-29)

M3 is "Organization & discovery" (§12):

- **Public:** layouts, filters and sorting (PUB-02, PUB-03); "Surprise me" and shuffle (PUB-09, PUB-10).
- **Admin:** tags, custom fields, bulk actions, admin filters, wishlist and "open to parting with" (ADM-07 to ADM-12).

These are the points where the requirements leave a real choice. Please answer them at the M2 review, before M3 starts.

**All twelve are answered (2026-11-29).** Each came with a recommendation, so "yes to the recommendation" was a fine answer. Your answers become decisions in §13. Nothing here changes a settled decision.

**What exists already.** The database has tables for custom fields: seven types, private by default. Nothing reads or writes them yet. Tags can be added to and removed from an item. Bulk actions can publish, add a category and trash. The public lists have the Feed and Grid views, with newest first.

## 1. What happens to custom field values when things change?

**Requirements:** ADM-08, CNT-04/05, "nothing is lost", "private never leaks".

**The question.** What should happen to the values a field holds when:

- you delete the field;
- you change its type;
- you make a private field public;
- you take an item out of the category the field belongs to?

**Why it matters.**

- As built, deleting a field definition silently deletes every value in it. Values aren't in revision history either. Both break "nothing is lost by accident".
- Making a field public instantly publishes every value it already holds.

**Recommended:**

- **Deleting:** a field that holds values can only be **retired**. It's hidden, its values are kept, and it's never shown publicly.
- **Revisions:** values are added to revision history.
- **Making a field public:** asks you to confirm, and shows how many items will start showing it.
- **Changing type:** allowed only when every value converts cleanly.
- **Values that no longer apply** to an item are kept, hidden, and never shown publicly.

## 2. What kinds of values do your fields need?

**Requirements:** ADM-08, §4.4.

**The question.** Do any of your fields need:

- several values (several authors, for example)?
- a unit (g, mm)?
- decimals?
- just a year, or a year and month?
- BC dates, "c. 1850", or ranges like "336–323 BC"?

**Why it matters.** The "date" type in the spec is a full calendar date. It can't hold "1923", "c. 1850" or "336 BC". Filtering and sorting depend on the exact type.

**Recommended:**

- **Numbers:** decimals allowed, with an optional unit shown after the number.
- **Dates:** a full date, a year and month, or a year.
- **BC dates, "circa" and ranges:** use a text field.
- **Choice lists:** a "select" stays single-choice.
- **Several values:** a text field, with the values separated by "; ".

## 3. Same field name in two categories

**Requirements:** CNT-04, ADM-08.

**The question.** An item can be in two categories that both define a field with the same name, for example "Year" on Books and on Coins. Should it get one field or two?

**Why it matters.** The item would show two "Year" boxes, possibly of different types.

**Recommended:** two separate fields, each shown under its category's name. The field editor warns you when you create a name that already exists in a category above or below in the tree.

## 4. Photos on wishlist items

**Requirements:** ADM-11, D-11.

**The question.** Will wishlist items have photos? If so, will they be your own, or pictures from dealers or auction listings?

**Why it matters.** Turning a wishlist item into an owned item makes it publishable. Someone else's photo would then go public with your copyright notice and watermark on it.

**Recommended:**

- Turning a wishlist item into an owned one makes it a **draft**, never public straight away.
- Photos added while it was on the wishlist are marked **"reference only"**. They can't be published until you replace them, or confirm each one is yours.
- A wishlist item doesn't need a photo.

## 5. Ways of viewing a list

**Requirements:** PUB-02, PUB-07.

**The question.** Which views should visitors have, and which should each kind of page start with? And how should "masonry" (bricks of different heights) read?

**Why it matters.** PUB-02 lists grid, list and masonry. You also chose the vertical Feed as the default for categories and "all items" (2026-11-24). Masonry can be built two ways:

- **without a script:** items read down each column, so the newest aren't across the top;
- **with a small script:** items read left to right.

**Recommended:**

- **Four views:** Feed, Grid, List and Masonry.
- **Defaults stay as they are today:** Feed for categories and all items, Grid for search.
- **List** shows a small cover, the title, the date and the categories.
- **Masonry** reads left to right using a small script, and nothing jumps while it loads. Without the script it falls back to columns.

## 6. How filters combine

**Requirements:** PUB-03, PUB-07, PUB-08.

**The questions:**

- When a visitor picks two tags, must items have both, or either one?
- Can a visitor pick more than one category at once?
- Is the date range by day, month or year?
- Should visitors also be able to filter by your public custom fields?

**Recommended:**

- **Tags:** an item must have all the chosen tags.
- **Categories:** one at a time, including its subcategories.
- **Date range:** month to month.
- **Search results:** filters work there too, and search adds a "best match" sort.
- **The tag list:** shows only tags used on public items, the most-used first, with a search box.
- **Custom fields:** no filters in M3. If you want them later, they'd be added only for fields you mark "filterable". That way a private field like "condition" can never become a public filter.

## 7. The "category" sort

**Requirements:** PUB-03.

**The question.** What should sorting by category do?

**Why it matters.** An item can be in several categories, so "sort by category" has no single meaning.

**Recommended:**

- Group items by category in the order of your category tree, newest first within each group.
- On a category page, group them by its subcategories.
- An item in several categories appears under the first one.
- Or drop this sort if you don't need it.

## 8. Shuffle and "Surprise me": reloads, shared links, no JavaScript

**Requirements:** PUB-09, PUB-10; no cookies or storage on the public site.

**The question.** What should happen when a visitor reloads or shares the page while shuffling? What should happen without JavaScript? And what should the "spin" look like?

**Why it matters.** The shuffled order lives only in the page's memory, so a reload starts over. Without JavaScript, "no repeats" isn't possible.

**Recommended:**

- **Reload:** starts a fresh shuffle. Nothing goes in the address, so a shared link carries no code that could identify the visitor.
- **A shared link:** opens that item in the normal newest-first list.
- **Without JavaScript:** "Surprise me" is a plain link to a random item. Repeats are possible, and it's rate-limited and never cached.
- **When every item has been shown:** it reshuffles, without repeating the last item straight away.
- **The spin:** a half-second flicker through a few cover thumbnails, skipped if the visitor's device asks for reduced motion.

## 9. Deleting, merging and renaming tags

**Requirements:** ADM-07, "nothing is lost", D-62.

**The questions:**

- Should deleting or merging a tag be undoable?
- Should old tag links keep working after a rename?

**Why it matters.**

- Deleting or merging a tag changes many items at once.
- Your hashtag rules refer to tags by name, so after a rename, running a rule again would quietly bring the old tag back.

**Recommended:**

- **Deleting** shows how many items it affects, and the tag goes to the trash for 30 days, like items.
- **A merge** is recorded in each item's history.
- **Renames and merges** update your hashtag rules automatically.
- **An old tag link** redirects to the new one.

## 10. Admin filters in M3

**Requirements:** ADM-10, ADM-13.

**The question.** Should the admin "filter by value" use purchase price only in M3, with "current estimated value" added in M6?

**Why it matters.** Estimated values come from valuations, and the valuation editor is built in M6. In M3 that filter would always be empty.

**Recommended:**

- **M3 filters:**
  - text search over everything, including private notes and original captions (an admin-only search, never the public one);
  - status, kind, trash, "open to parting with";
  - category and tag;
  - missing alt text, no photo, no category;
  - purchase price and purchase date ranges, and the date it was posted;
  - any custom field.
- **M3 sorts:** updated, created, posted, title, price and purchase date.
- **Arriving in M6:** estimated value, views and likes.

## 11. Bulk actions

**Requirements:** ADM-09.

**The questions:**

- Should a bulk action be able to apply to "all N items matching this filter", and not just the ticked ones on the page?
- The bulk watermark and licence settings would be saved now, but have no visible effect until M5, when watermarks and licences are built. Is that acceptable?

**Recommended:**

- **Yes to "all matching".** It works in batches of 50 with a progress bar. Each item succeeds or fails on its own, with history and the audit log as today.
- **Watermark and licence settings:** saved now, with a note on screen that they "take effect when watermarks and licences go live".

## 12. Drag-and-drop on desktop

**Requirements:** D-50.

**The question.** Do you want drag-and-drop for reordering categories and photos on desktop, or are the ↑/↓ buttons enough?

**Why it matters.** D-50 left it as an optional extra for M3.

**Recommended:** skip it unless the buttons annoy you on a computer.

## Checked and clear (no question needed)

- **Wishlist and "open to parting with" are never public.** A database rule already refuses a public wishlist item. Every new list, count, filter option and random pick goes through the one public-visibility rule.
- **"Surprise me" doesn't reveal private information.** Its list uses items' public URL names, never internal IDs, because the internal IDs contain the private creation time.
- **Layout, filters and sort live in the page address,** as the current views do. No cookies or storage are needed.
- **Public custom fields will be shown on the item page and in search.** That wasn't built in M1 because there was no field editor yet.
- **The leak suite gets new checks** for every new field and list. That's M3's exit criterion.
- **Cost:** everything stays within the included D1 reads, even for 5,000 items. Nothing needs a paid add-on.

## Owner answers (2026-11-29)

The owner's rule: **no reply means the recommendation is accepted.** These become §13 decisions at the M3 kickoff.

**Accepted as recommended (no reply):**

- **1:** retire fields, never delete them; values in revision history; confirm before making a field public; type changes only when every value converts; values that no longer apply are kept, hidden and private.
- **7:** sort by category groups items by the category tree.
- **9:** tags go to the trash for 30 days; merges recorded in history; rules follow renames; old tag links redirect.

**Answered:**

- **2 (field value types):**
  - No date ranges.
  - Units: the owner writes the unit, so it goes in the field's name, e.g. "Weight (g)". Numbers stay sortable.
  - Several values: a book can have several authors.
  - No dedicated "age of the object" field. Eras (contemporary, vintage, antique, antiquity) can be tags.
- **3 (same name in two categories):** one box, not two. It's the same item. **Accepted (2026-11-29):** fields are defined once and shared, each category picks which fields apply, and an item shows each field once.
- **4 (wishlist photos):** a photo only if the owner wants one, and someone else's photo must never reach a post. The owner suggested making a new post and deleting the wishlist entry. **Accepted (2026-11-29):** "I got it" makes a new draft with the text and fields copied but **no photos**, and moves the wishlist entry to the trash.
- **5 (views):** all four: Feed, Grid, List and Masonry. The defaults stay as they are.
- **6 (filters):**
  - Visitors can pick several categories; an item matches if it's in any of them.
  - **Accepted (2026-11-29):**
    - **Two tags** mean "both": picking more narrows the list.
    - **The posted-date range** stays, as PUB-03 asks, month to month.
    - **Public custom fields** can be filtered when they have a list of choices or are numbers. Private fields are never offered.
- **8 (shuffle):** the random pick works without JavaScript, from the server. The owner asked whether simple cookies would be better for "no repeats".
  - _Recommended: no cookies._ They would break the "no cookies on the public site" rule (invariant 3), and could need a cookie notice.
  - _Recommended instead:_ a **shuffle code in the address**, e.g. `/shuffle/k7q2?n=5`. Each "Shuffle" press picks a new random code, and the server works out the same shuffled order from it every time. So there are no repeats until everything has been shown, even after a reload and even without JavaScript. Nothing is stored anywhere. The code identifies a shuffle, not a visitor, and a shared link shows the recipient the same order.
  - **Owner decision (2026-11-29): the shuffle code in the address.** This amends PUB-09's "in memory only" and is recorded in §13 at the M3 kickoff. No cookies.
- **Tags (2026-11-29):** words in Latin-alphabet languages only, no emoji, no Hindi. This has been built: tag names allow Latin letters with accents, digits, spaces and `- ' ’ & . / ( ) +`, and need a letter or digit. Anything else is refused with a message, never dropped silently. Titles, category names and tags refuse invisible characters.
- **10 (admin value filters):** both. Filter by purchase price from M3; estimated value joins it in M6, when estimates can be entered.
- **11 (bulk):**
  - Bulk actions apply to the ticked items only; there's no "all matching" option.
  - Renaming a category or tag updates it everywhere. Items link to it, so this already holds.
- **12 (drag and drop):** both, so drag-and-drop on desktop as well as the ↑/↓ buttons. It must work with a keyboard too.
