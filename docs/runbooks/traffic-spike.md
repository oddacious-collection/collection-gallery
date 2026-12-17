# Traffic spike (Train 8)

For when the public site suddenly gets far more visitors than usual (a
popular Reddit post, a news link) or someone floods it. Plain steps, most
useful first. Nothing here touches your data.

## What visitors see under extreme load

- Most pages and photos come from Cloudflare's copies, so they keep working
  even while the database is struggling.
- When the site really can't answer, a visitor gets a calm **"The site is
  very busy right now. Please try again in a little while."** page instead of
  an error. That is **expected under extreme load** and not a fault: it
  protects the database and clears by itself as the wave passes.
- A visitor who asks for a lot of uncached pages very fast gets the same page
  (the per-visitor render limit). Neither page says why or for how long, on
  purpose (D-103).

## 1. Where to look

1. **The alert emails** (hourly security run, one of each per run at most):
   - **"Site struggling"**: 50 or more server errors or busy pages in the
     last hour. This is the one that means the site is under strain. It
     points here.
   - **"Page limit refused N visitors"**: 5 or more _different_ visitors
     were turned away by the per-visitor page limit (step 3), or a verified
     search engine was. The site itself is fine; check who they were on the
     Security page. One scanner or scraper refused many times sends no
     email (D-207): that is the limit doing its job. It shows in the daily
     email's count instead.
2. **Admin → Security.** Who is being refused, "very heavy use" findings, and
   busy answers (status 503, rule `busy`). A single address with a huge count
   is a flood; many addresses with small counts is real popularity.
3. **Cloudflare dashboard → Workers & Pages → `cg-public-production`:**
   - **Metrics:** requests per second and errors. A wall of errors with the
     request count flat means trouble; a big request count with few errors
     means the protections are working.
   - **Logs** (kept about 7 days): search for `public_render_failed`. Its
     `kind` says why pages failed: `d1_overloaded` is the database being too
     busy (load), `d1` another database problem, `other` a bug (tell Claude).
4. **Cloudflare dashboard → Storage & Databases → D1 → `cg-production` →
   Metrics:** queries per second and rows read. For detail (read-only, uses
   your own wrangler login, shows the query text but never the values):

   ```powershell
   npx.cmd wrangler d1 insights cg-production --time-period 1d --sort-by count --limit 20
   ```

## 2. Tighten the Cloudflare rate-limiting rule (first lever)

Your free rule blocks any one address that sends more than **200 requests in
10 seconds** (paths starting `/api/` excepted) for 10 seconds. A real visitor
makes 20–60 in 10 seconds. The admin host is exempt (D-209) through a
separate custom rule, **"Admin skips rate limiting"** (Security → WAF →
Custom rules: Hostname equals `admin.…` → Skip → All rate limiting rules),
because on the free plan the rate-limiting rule itself can only match on the
path. Cloudflare Access already stops strangers on the admin, and the rule
blocked you while browsing it (2026-12-17). Leave that custom rule in place.

Cloudflare dashboard → your domain → **Security → WAF → Rate limiting rules**
→ edit the rule → lower **200** to, say, **100** → Save. Takes effect in
seconds. On the free plan the 10-second period and 10-second block can't be
changed.

Trade-off: a big shared address (a campus, an office, some mobile networks)
is more likely to be blocked for 10 seconds. Put it back to 200 when the wave
is over. The privacy crawl must stay under whatever you set (it paces itself
for 200).

## 3. The per-visitor render limit (needs a deploy)

The site itself refuses a visitor who causes more than **120 uncached page
renders, 404s or uncached feed steps a minute** (cached pages and photos
don't count). It lives in `apps/public/wrangler.jsonc` (the production
section, the render limiter's `limit`). Changing it means a code change and a
production deploy, so ask Claude; it isn't an in-the-moment switch.

**Fetch everything fresh (rarely needed):** if a page or photo looks stale
or wrong, one command makes every stored copy unreachable within about 15
seconds, without a deploy:
`npx.cmd wrangler d1 execute cg-production --remote --command "UPDATE public_version SET version = max(version + 1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) WHERE id = 1"`.
Under heavy load it costs one full refill of the cache (every page and photo
is built again once per data centre), so don't use it to "help" during a
spike: an ordinary edit in the admin does the same thing for what changed.

## 4. Read replication on/off (Train 8 lane D)

D1 can keep read-only copies of the database in other regions and answer
page reads from the nearest one, so reads are spread over several copies
instead of all hitting the main database. Writes (likes, counts, the contact
form) always go to the main database. It costs nothing extra (billing is by
rows read and written either way). The site's code is ready for it whether
it is on or off: each request reads from a copy only once that copy has
caught up with the change counter, so a hidden item can't come back from a
lagging copy (INV-1).

- **Switch on:** Cloudflare dashboard → **Storage & Databases → D1** → the
  database (`cg-staging` first; `cg-production` only at a train's final run,
  when Claude asks) → **Settings** → **Enable Read Replication**.
- **Check it works:** the same database's **Metrics** page breaks requests
  down by the region that answered them. With replication on and visitors
  from several continents you should see more than one region; the site
  itself should look and behave exactly the same.
- **Switch off** (if something looks wrong after switching on): the same
  **Settings** page, if it offers a disable switch. If it doesn't, Cloudflare's
  documented way is the API (an API token with **D1 Edit** permission; your
  account ID and the database ID are on the database's overview page):

  ```powershell
  curl.exe -X PUT "https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/d1/database/<DATABASE_ID>" `
    -H "Authorization: Bearer <API_TOKEN>" -H "Content-Type: application/json" `
    --data '{\"read_replication\":{\"mode\":\"disabled\"}}'
  ```

  Copies may keep answering for up to 24 hours after switching off; that is
  safe (the same catch-up rule applies). No deploy is needed either way.

## 5. Emergency: a check page for one network only

If one bot network causes real trouble (errors or busy pages, not just
refusals) and step 2 doesn't stop it, challenge **that network only**
instead of everyone. Admin → Security shows the network (AS number) of the
heaviest addresses.

Cloudflare dashboard → your domain → **Security → WAF → Custom rules** →
Create rule: **AS Num** equals the network's number, **and** **Verified Bot**
(called Known Bots in some screens) is off, so Google and Bing still pass, → action **Managed Challenge** →
Deploy.

Like Under Attack mode, the check page **sets a cookie** for every visitor it
checks, an exception to the no-cookies promise (INV-3) that **you** choose
in the moment, and it can catch real people using that network (work VPNs,
some cloud-hosted browsers). **Delete the rule as soon as the trouble ends**
and tell Claude, so it is noted in PROGRESS. Never leave one on as a
standing setting.

## 6. Emergency only: Under Attack mode

Cloudflare dashboard → your domain → **Overview** (or **Security →
Settings**) → **Under Attack Mode** → On.

Every visitor then sees a Cloudflare check page for a few seconds before the
site, and **Cloudflare sets a cookie** in their browser. That breaks the
site's no-cookies promise (INV-3), so it's an exception **you** choose in the
moment, for a real attack that the steps above don't stop. Check the site and
its photos in a private window after switching it on. **Switch it off as soon
as the attack ends**, and tell Claude so it is noted in PROGRESS.

Don't use Bot Fight Mode or other "challenge everyone" settings as standing
settings: they set cookies too.

## 7. Afterwards

- Put the rate-limiting rule back to 200 (keep "Admin skips rate limiting"),
  delete any challenge rule from step 5, and switch Under Attack mode off.
- Tell Claude what you saw (the alert, the Security page, the metrics), so
  the limits and capacity can be checked against a real spike.
- Costs: a big spike costs a few dollars to a few tens of dollars once, on
  top of the $5 a month; the $1 budget alert emails you as it starts.
