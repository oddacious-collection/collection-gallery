# Tags

Tags are loose labels that cut across categories, such as **Iron**, **Signed** or **Antique**. Visitors can browse and filter by them.

## Adding tags to an item

On the item's page, type tags in the **Tags** card, separated by commas, and save. A new tag is created the first time you use it.

A new tag gets a capital at the start of each word, except short joining words (a, an, and, of, the, in, on, for, by, to, or) unless they come first: **stone tools** becomes **Stone Tools**, **rocks of the moon** becomes **Rocks of the Moon**. Capitals are only ever added, never taken away, so **NASA** or **iPhone** stay as you typed them. Typing an existing tag in other capitals (**stone tools** when **Stone Tools** exists) just uses that tag.

While you type, existing tags that match appear as buttons under the box: click one to use it. If a tag you typed would be new but looks like one you already have (for example **meteorite** when **meteorites** exists, or a one-letter typo), you'll see **Did you mean…?** with the existing tag to click instead. Nothing is saved until you press **Save tags**.

Tag names are words in Latin-alphabet languages: letters (accents are fine), digits, spaces, hyphens, apostrophes, ampersands, full stops, slashes, brackets and plus signs. Emoji and other scripts are refused with a message, never dropped silently.

If the item's categories suggest tags, they appear as one-click buttons under the box; see below. Imported Instagram drafts also show their old hashtags as one-click suggestions. See [Instagram import and review](import.md).

Those hashtag suggestions follow the Tags page: a hashtag whose tag you renamed or combined is offered under the tag's name now (so **#stonetools** is offered as **Stone Tools** after you rename it). A hashtag whose tag is in the trash is offered too: clicking it brings the tag back (see below). Typing an old name yourself still makes a new tag with that name.

## Suggested tags for a category

On **Categories**, a category's **Cover, fields & tags** page has a **Suggested tags** box. Type the tags that suit most of its items, separated by commas, and save. Then every item in that category, or in one of its subcategories, shows them under its Tags box as buttons: one click adds the tag and saves. In the review queue the buttons follow the categories you tick.

- A subcategory also shows its parent categories' suggestions.
- A suggestion doesn't create a tag: the tag appears on the Tags page once it's on an item.
- Renaming or combining a tag updates suggestions. A tag in the trash isn't suggested until you restore it. Deleting a tag for good also removes it from suggestions.
- To give **every** item in a category a tag at once, use the Items list instead: filter by the category, tick **Select all on this page**, and choose **Add tag**.

## Suggest tags (AI)

Under the Tags box, in the item editor and in the review queue, **Suggest tags** asks an AI for a first guess at the item's tags and category. The AI first works out what the object is, from the photo, the title and the description, then suggests the words a collector or visitor would search for: what it is, its class, what it's made of, where it's from. After a few seconds you see buttons: click a tag to add it to the Tags box, or a category to tick it. Nothing is saved until you save, and nothing is ever added without your click.

- **Tags:** up to 8. It reuses your existing tags' and the **Tag guide**'s spelling whenever one fits. It may also suggest a tag you don't have yet: that button says **new tag**, and the tag is only made when you save. New names get the same checks and capitals as a tag you type, so odd characters or over-long names are never offered. A tag in the trash says **restores from trash**: adding it brings the tag back onto its old items too, as when you type its name (see Deleting, below). It leaves out what the item already has, and names that only repeat a category.
- **Categories:** only categories you already have, at most 2. It picks the most specific one, since the parents are implied. It never makes a category.
- **What it sends:** the title and description as they are in the form (unsaved edits count), your tag guide, your tag and category names, and the photo (below), to Cloudflare's AI service (Workers AI). **Your notes and private records are never sent.** Cloudflare doesn't train on it or keep it after answering.
- **Include photo:** ticked whenever the item has a photo. It sends a small copy of the cover photo (the smallest one the site stores), which is how the AI can tell what the object is. Untick it to use the text alone.
- **When it can't answer** (the service is down, or the limits below are reached), it says _Suggestions aren't available right now_ and everything else works as usual.
- **Limits:** at most 20 suggestions a minute and 300 a day, so a stuck button can't run up a bill. The Tags page shows how many were used today. Cloudflare's free daily allowance covers about 120 suggestions a day; past that they cost about 9 cents per hundred.

## The tag guide

On the **Tags** page, the **Tag guide** lists the tags you want Suggest tags to use with care. Each has a **group** (kind of object, flavour, theme, or class name) and a one-line **meaning**, such as _Fluorescent: glows under ultraviolet light._ The AI follows the meanings and uses the guide's spelling, so a clear meaning gives better suggestions; it helps you remember what each tag is for, too. The guide steers the suggestions but doesn't limit them: the AI may also suggest your other tags, or new ones.

- **Add** an entry with the form at the bottom of the section. An entry doesn't need the tag to exist yet: the tag is made when you first add it to an item.
- **Change** an entry's group or meaning, or **Remove from guide** (the tag itself and its items are unchanged).
- Class names (such as meteorite classes) may be suggested whenever the AI can tell the class, from the photo or what it knows, even if the text doesn't name it.
- Renaming or combining a tag updates its entry. A tag in the trash isn't suggested until you restore it. Deleting a tag for good removes its entry.

## Order

Tags are always listed A–Z, ignoring capitals and accents, with numbers in number order (C2 before C10): on items, on the Tags page, in suggestions and dropdowns, and on the public site. The public filter shows the 20 most-used tags first and the rest under **More tags**, each part A–Z.

## The Tags page

**Tags** in the menu lists every tag with how many items use it. Type in **Find a tag** to narrow the list. Click **Change** on a tag to rename or delete it.

### Renaming, and combining two tags

Type the new name in **Rename to** and press **Rename**.

- If no other tag has that name, the tag is simply renamed. Every item keeps it, and old links to the tag forward to the new name.
- If another tag already has that name, you're asked whether to **combine** them, with how many items each one has. Say yes and every item of both tags gets the name **as you typed it** (so you can also add capitals this way), and the tag you started from goes away. Each item's history records the change. Say no and nothing changes.
- New names get the capitals rule above. Capitals are only added, so renaming **Meteorite** to **meteorite** leaves it as **Meteorite**.
- If a tag with that name is in the trash, restore it first (below), then try again.

After each change, a line at the top of the page says what happened, for example _Combined: "meteorite" is gone and 5 items now show "Meteorites"._

Your hashtag rules follow renames and combines automatically.

### Deleting

- A tag marked **Unused** isn't on any item (not even one in the trash). **Remove** deletes it at once; its name is free to use again.
- Any other tag: **Delete** moves it to the trash for 30 days. It disappears from every item and from the public site. **Restore** puts it back on all its items. After 30 days it's gone for good.

Using a trashed tag's name on an item (typing it, clicking a suggestion, or **Add tag** on the Items list) brings the tag back from the trash, the same as **Restore**: it returns to all its old items too. A note after saving says so, for example _Restored "Iron" from the trash (it's back on 3 other items too)._ To start afresh with that name instead, first **Delete permanently** the old tag in the trash; the name is then free for a new tag.
