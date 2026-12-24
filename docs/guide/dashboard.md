# Dashboard

**Dashboard** in the menu shows your collection in numbers, and how visitors use the site. Nothing on it is ever shown to visitors.

A note at the top tells you when the [posting queue](posting-queue.md) is running low, isn't running, or had to leave an item out.

## The collection now

- **Items**: everything you own that isn't in the trash, split into public, private and draft, plus how many are on the wishlist.
- **Paid**: the purchase prices you've entered, added up (items without a price aren't counted).
- **Estimated value**: each item's latest valuation, added up. See _Collector records_ in [Items](items.md).
- **Needs fixing**: how many items you've marked to fix later (items in the trash aren't counted). The number opens the list of them. See [Browsing and marking things to fix](browsing.md).
- **Estimated value at the end of each month**: what the collection was valued at month by month, from your valuations (up to three years back). Point at a column (or tap it) for the figure, or open **Show the numbers**.
- **By category**: items, paid and estimated value for each category, counting its subcategories too. An item in several categories counts once in each, and once in a parent category even if it's in two of its subcategories.
- **Recently added**: the last ten items you created.

## Visitors

Pick a range at the top of this part: **7 days**, **30 days**, **90 days**, **A year**, **Everything**, or your own **From** and **To** dates. Every number below follows it.

- **Visits**: pages opened from outside the site (a search engine, another site, a link in an app or a bookmark). Moving around the site doesn't count again.
- **Item views**: an item stayed on screen for a second, in the feed or on its page.
- **Likes**: at most one per visitor per item per day.
- **From search engines**: of the visits that came from another site, how many came from a search engine (Google, Bing, DuckDuckGo and others).
- **Top items** and **Categories**: views and likes.
- **Where from**: country, and region where Cloudflare knows it. Never a city, never an address.
- **Where visits came from**: the other sites, by name only (never the page). "Directly" means typed, bookmarked or from an app.
- **What people used**: Surprise me, filters, sorts, searches, embeds on other sites, and photo requests. Surprise me counts from before late December 2026 are far too low: most presses were missed.
- **Searches that found nothing**: what people looked for and didn't find, as typed. A good list of things to add or tag. Kept 90 days.
- **Rate limits**: how often each limit let someone through or refused them, and how many visitors that was. [Security](security.md) has the details and lets you lift a limit.

Counts are daily totals with nothing about who: no cookies, nothing stored in visitors' browsers, no addresses. They come from the site's own small script, so visitors who block scripts and known robots aren't counted; Cloudflare's own dashboard has the server's totals.

**Your own visits aren't counted**, except likes, in any browser where you've opened this admin at least once: the admin leaves a small "don't count me" cookie there, which says nothing about you. Open the admin once on each phone, tablet and computer you use. Private windows and browsers inside other apps (Instagram's, for example) still count, and so do Cloudflare's own figures. Visits from before 21 December 2026 can't be taken out.
