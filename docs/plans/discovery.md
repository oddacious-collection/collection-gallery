# Plan: discovery ("More like this" and "Something completely different")

Status: **built** (D-156, D-157, D-173). **"Something completely different" was
removed on 2026-12-21** (D-211): it did nearly the same as Surprise me, which is
now in the bar on every page. The rest of this plan stands.

## Why

Most visitors will land on a single item, from a shared link, a search result
or an embed, not on the home page. What the bottom of that page offers decides
whether they leave or keep browsing. The owner and Claude agreed (2026-12-07)
to rank the ways of getting around like this:

1. **Two doors at the end of every item:**
   - **More like this**, for "I like this kind of thing".
   - **Something completely different**, for the cabinet-of-curiosities
     surprise.
2. **Categories as the backbone**, kept broad and shown as photo tiles.
3. **No A–Z directory for visitors.** The admin gets its own browser instead
   (separate backlog item).

Categories describe the subject. Tags describe the kind of object (Models,
Dishware, Wearables) and its flavour (Weird, Replica). Similarity comes from
both.

## What visitors get

- **On every item page**, under the item:
  - a **More like this** row: up to 6 photo cards;
  - a **See more like this** link to the full list;
  - a **Something completely different** button.
- **`/item/{slug}/similar`**: the full "more like this" list, up to 48 cards,
  best match first. It shows the same grid and list views as a category page.
- **Category pages**: subcategories shown as photo tiles (cover photo, name,
  count) instead of plain buttons.

No JavaScript is needed for any of it. These are plain links and
server-rendered cards, so the JavaScript budgets (NFR-01) don't move.

## How "similar" is decided

All of it is worked out on the server, fresh on each request, from the item's
own labels. Nothing is stored, and nothing about the visitor is used.

- **Candidates:** other publicly visible items (`publiclyVisible`, the single
  rule) that share at least one tag or one category tree with this item. The
  item itself is never a candidate.
- **Score:**
  - each shared tag scores 3; trashed tags count for nothing;
  - each shared category scores 2;
  - a shared ancestor category scores 1, counted once, via
    `category_closure` with `depth > 0`;
  - so two shared tags beat one shared category.
- **Order:**
  - highest score first;
  - ties are shuffled with a seed made from the item's ID and today's date
    (the existing `shuffleOrder`), so the row varies from day to day and stays
    stable within a day and across the 60 s edge cache;
  - the full list uses the same order.
- **How many:**
  - the row shows up to 6;
  - fewer than 6 matches shows what there is;
  - no matches hides the row and the link, but keeps "Something completely
    different".
  - Unrelated items are never shown as "like this" just to fill the row.
- **One query:** a CTE over `item_tags`, `item_categories` and
  `category_closure`, limited to the top 48 candidates, then the existing card
  loader (`itemRows` and `mediaFor`, which recheck `publiclyVisible`). With
  the existing indexes this is a few milliseconds at today's size (about 450
  items) and still small at 10,000.

**Privacy check:** every tag and category that can link two items is already
shown on both items' public pages: a tag is public once it's on a public item,
and a category is public once it holds one. So the row reveals nothing a
visitor couldn't already see. Hidden items (draft, private, wishlist, trashed)
are never candidates, and they can't add weight either, because the score
reads only the current item's labels and the candidates' own labels.

## How "Something completely different" is decided

It works like Surprise me (D-83): a no-store redirect, limited per visitor
under the existing `shuffle` action (D-105).

- **Scope:** public items that share **no top-level category** with this
  item. Uncategorized public items count as "different".
- **Mechanics:** a new scope parameter, `away=<top-level category slug>`
  (repeatable, at most 3, validated like every other slug), handled in
  `scopeIds`.
- **Walking on:** the visitor lands in shuffle mode, so **Another surprise**
  keeps walking that "different" list without repeats, exactly as today.
- **Fallback:** if the scope is empty (a collection with a single top-level
  category), it falls back to the whole collection.

## Build plan

Each step is its own PR. Steps 1 to 3 are the feature; step 0 helps the owner
get ready for it.

| Step | What                                                                                                                                  | Size (Claude) |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| 0    | Admin item list: add **Missing → Tags** next to the existing Missing filters, so untagged items are easy to find and tag in bulk      | about 1 hour  |
| 1    | `similarItems(d1, itemId, limit)` in `packages/core/src/public/catalog.ts`; the row on the item page; the `/item/{slug}/similar` page | about 1 day   |
| 2    | **Something completely different**: the `away` scope and the button                                                                   | 2 to 3 hours  |
| 3    | Subcategory photo tiles on category pages (reuses `categoryCovers`, already used on the home page)                                    | 2 to 3 hours  |

**About 2 days of build in all**, then about 30 minutes of the owner's time
looking at it on staging. Steps 2 and 3 can ship before step 1 if wanted:
they don't depend on tagging.

### Tests, under the D-111 rules (this changes what the public site reads)

- **Unit tests (workerd, real D1):**
  - scoring order: tags beat categories, categories beat ancestors;
  - the item itself is excluded;
  - draft, private, wishlist, trashed and non-owned items never appear, even
    when they share every tag;
  - trashed tags don't count;
  - ties are stable within a day and change the next day;
  - an item with no matches gets an empty row;
  - `away` excludes the item's own top-level categories, falls back when
    empty, and refuses bad slugs.
- **Leak suite:**
  - add sentinel rows: a hidden item that shares tags and categories with a
    public sentinel item;
  - `leak:local` and `leak:staging` must not find it in the row, the similar
    page or the "different" walk;
  - the production crawl reaches the new page through the links and checks it
    like any other page.
  - `/item/{hidden slug}/similar` must answer 404, like the hidden item's
    other pages (add it to `hiddenItemPaths` in the production crawl and to the
    sentinel suite's must-404 list).
- **e2e and axe:**
  - the row and the link render with alt text;
  - the button lands on an item outside the current top-level category;
  - keyboard order is sensible;
  - no new console errors;
  - both colour modes.

### Cost and risk

- **Money:** none. One extra D1 query per item page, cached at the edge with
  the page; "different" redirects count against the existing limiter.
- **Moving parts:** none new: no service, no stored data, no migration.
- **What can break, and the guard:**
  - a hidden item showing up in the row: the single `publiclyVisible` rule,
    the new sentinels, and the production crawl;
  - a slow item page if the query is written badly: a unit test caps the
    candidates, and a check with today's data before shipping.
- **Quality depends on the owner's tagging.** With few tags, the row mostly
  shows same-category items. That's still useful, but less surprising.

## When

After launch, and after the category clean-up has settled and a good share of
items are tagged (steps 0 and 3 help with both). Step 2 can go first as a quick
win.
