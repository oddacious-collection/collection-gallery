# Launch (M7 step 9)

Every step in order, with who does it, how to check it and how to undo it.
Draft of 2026-12-06. **Done on 2026-12-08/09: the site opened on 2026-12-09
at about 03:55 UTC** (results in PROGRESS, "Launch"; what differed from this
draft in D-139). Kept as the record. **Part C is still to come** (no earlier
than 2026-12-23).

**Before you start:** step 8's audits are recorded in PROGRESS, `main` is
green and production runs it (the last production deploy's smoke test
passed, and a production leak crawl passed after that deploy: the deploy's
own, the weekly one, or one run by hand, D-136), and the last
`backup:verify` for production passed.

Time: part A (any day before) about 30 minutes in dashboards; part B (launch
day) about an hour, most of it checks Claude runs; part C two weeks later.

---

## Part A: before launch day (nothing visible to visitors yet)

### A0. Switch off Cloudflare's Web Analytics on the domain (you, 2 minutes)

Lighthouse found Cloudflare inserting its Web Analytics beacon
(`static.cloudflareinsights.com`) into every production page (2026-12-07).
Our CSP blocks it, so nothing runs, but the site promises no third-party
scripts at all (INV-3). Cloudflare dashboard → **Analytics & Logs → Web
Analytics** (or the domain → **Speed → Web Analytics**) → the site
`oddacioustreasures.com` → **Manage site** → turn off **automatic setup**
(or **Disable** / remove the site; the count of visits the site needs comes
from its own beacon, ANL-01). **Check:** Claude's next Lighthouse run shows no
`static.cloudflareinsights.com` error. **Undo:** turn it back on (don't).

**As done (2026-12-08):** skipped. You chose to keep Web Analytics on (D-139
(1)). The beacon stays blocked by the CSP until a backlog change allows it,
amends INV-3 and adds the Privacy page line, all in one change.

### A1. DNS hardening (SEC-14; you, about 15 minutes)

1. **DNSSEC.** Cloudflare dashboard → the domain → **DNS → Settings →
   DNSSEC → Enable DNSSEC**. If the domain is registered with Cloudflare
   Registrar, Cloudflare adds the DS record at the registry itself; it can
   take one to two days to show as active (Cloudflare's DNSSEC page,
   2026-06-24). Elsewhere, the dashboard shows a DS record to copy to the
   registrar. **Check:** the setting says active; Claude also checks from
   outside (a DNS lookup that asks for the DNSSEC proof).
   **Undo:** don't just switch it off: if a DS record stays at the registry
   without signatures, the domain stops resolving. Follow the dashboard's
   "Disable DNSSEC" steps, which remove the DS record first.
2. **CAA records** (which certificate authorities may issue for the domain).
   DNS → Records → **Add record**, type **CAA**, name `@`, tag "Only allow
   specific hostnames", value `letsencrypt.org`. Add one more of the same
   with `pki.goog`. Cloudflare then adds its own CAA records for every CA it
   uses for its free certificates (Let's Encrypt, Google Trust Services,
   SSL.com, and Sectigo for backup certificates; Cloudflare's CAA page,
   2026-04-21), so its certificates keep renewing; anyone else's are refused.
   Add one more: tag **"Send violation reports to URL or email address"**
   (`iodef`), value `mailto:` and your own mailbox.
   **Check:** Claude runs `npm run smoke:production -- --access` (all hosts
   still answer over TLS) and looks up the CAA records from outside.
   **Undo:** delete the CAA records; nothing else depends on them.
3. **No dangling records.** DNS → Records: Claude goes through the list with
   you. Expected: the four Worker custom domains (apex, `www`, `media`,
   `admin`, type Worker), the mail records Cloudflare made for Email Routing
   and Email Sending (MX, SPF, DKIM, DMARC), and verification TXT records you
   know about. Anything pointing at a service you don't use any more is
   removed. **Undo:** re-add from the screenshot you take first.
4. **Registrar lock.** At the registrar (Cloudflare: **Domain Registration →
   Manage domains → the domain → Configuration**): **Registrar lock** /
   transfer lock **on**, and the account's two-step sign-in on. **Undo:**
   switch it off only when you mean to move the domain.

### A2. Billing alerts (you, 10 minutes)

The design costs $5 a month plus the domain (INV-6); these tell you early if
something (an attack, a bug) starts costing more.

1. Cloudflare → **Manage Account → Notifications** (newer menus:
   **Observability → Alerts**) → **Add / Create a notification** → look for
   **Usage Based Billing**. If it lets you pick Workers, D1 or R2, add one
   each with a low threshold (for example, 25 % above the included amount).
   Cloudflare's page (2026-10-21) doesn't say whether Workers Paid accounts
   get it; if it isn't offered, skip it: the next two cover the gap.
2. Backblaze: caps are already $1 a day each (set 2026-12-06), which is also
   a hard stop; in Caps & Alerts, make sure the alert emails (or texts) are
   on, so a cap nearing its limit reaches you.
3. Once a month, glance at Cloudflare → **Billing → Billable usage** (Claude
   adds it to Recurring maintenance). The security log also emails you if its
   database passes 6 GB.

**Undo:** delete the notification.

**As done (2026-12-09, D-139 (2)):** Cloudflare's per-product usage alerts
(step 1) offer only webhook, chat and incident-tool destinations, not email.
Instead: **Billing → Billable Usage → Create budget alert**, threshold **$1**
of usage-based spend (the $5 subscription isn't counted), sent to your
address. It emails once per billing month and never slows or stops anything.
**No spending limit** (Billing → Spend Management): reaching one blocks the
product, so it would hand anyone a way to take the site down.

### A3. Turnstile on the real domain (already done)

Production's own widget names `oddacioustreasures.com` only (D-126 (8)). It
can only be tried for real once the site is public (B5).

---

## Part B: launch day (in this order)

### B1. Last checks (Claude, 10 minutes)

- `main` green; the latest production deploy passed its smoke test and leak
  crawl; `backup:verify` for production passed in the last 24 hours.
- No open high or critical finding (PROGRESS, step 7).
- Pick a **test item** for B4: a public item you don't mind disappearing for
  a minute. Tell Claude its address.

### B2. Open the site: delete `cg-prelaunch` (you, 2 minutes)

1. _(Done on launch day, 2026-12-09, and retired since: D-141 removed the
   `PRODUCTION_LAUNCHED` switch. CI's production checks now always expect
   the public hosts to answer anyone, and the admin to still refuse.)_
2. Cloudflare → Zero Trust → **Access controls → Applications** →
   `cg-prelaunch` → **Delete**. Not `cg-admin`.
3. In a private window: `https://oddacioustreasures.com` shows the gallery;
   `https://admin.oddacioustreasures.com` still asks you to sign in.

**Undo (close it again):** "Closing the public site in an emergency" in
[`security-scans.md`](security-scans.md): a new Access application over the
apex, `www` and `media` (5 minutes). While it's closed, CI's production
checks (smoke test, leak crawl, Lighthouse) fail, which is expected, until it
reopens.

### B3. Checks from outside (Claude, 10 minutes)

```powershell
npm.cmd run smoke:production
```

Every host anonymously: pages, headers on the apex, `www`, `media` and a
real media file, the www redirect, TLS, the admin refusing everyone. Then
the leak crawl anonymously (`npm run leak:production`, as
[`production-leak-crawl.md`](production-leak-crawl.md) "Running it by hand").
Both must pass; if the crawl finds a leak, close the site (B2's undo) and
follow that runbook.

### B4. Caching and the 60-second hide (you and Claude, 5 minutes)

This can only be tried now: Cloudflare's cache isn't available behind
Access (vendor check, 2026-12-03).

1. Claude asks for the test item's page, its first photo and its category
   page twice each (so they're cached), then starts checking all three
   every 5 seconds.
2. You, in the admin: set the test item to **Private**, and say when.
3. **Pass:** within 60 seconds of your change, all three answer the same 404
   (the item page and photo) or no longer list it (the category page).
   If they answered 404 at once, the cache isn't being used: harmless for
   privacy, but tell Claude (pages then cost a database read each).
4. Set the item back to **Public**; it reappears within a minute.

**Undo:** none needed. If the hide takes longer than 60 s, close the site
(B2's undo): that's INV-1's promise not kept.

### B5. Contact form, Turnstile and replies (you, 5 minutes)

From your phone (not signed in to anything of the site's): `/contact`, send
a message. **Pass:** the Turnstile check passes without a puzzle (or with a
quick one), the "sent" page shows, the email arrives at your mailbox, the
message is in the admin's Messages, and an answer you send from there
arrives. **If Turnstile fails:** Cloudflare → Turnstile → production's widget
→ hostnames must list `oddacioustreasures.com`.

### B6. Video and captions from the media host (when a video is public)

No video is public yet (2026-12-06). With the first one: on your iPhone in
Safari, the video plays muted, sound turns on, the captions show, and it
seeks (Range requests). Claude checks from outside that the video answers
206 to a Range request and the caption file carries the site's CORS header.
**If it fails:** make the item private again and tell Claude; nothing else is
affected.

### B7. The embed from another website (Claude, 5 minutes)

Claude makes a small test page on this computer that frames
`/embed/item/<test item>` and opens it: the embed shows, links open the
item on the site, and any other page refuses to be framed (PUB-13).

### B8. AI crawlers (O-06; you, 5 minutes)

Cloudflare → the domain → **Security → Settings** (or **AI Crawl Control**)
→ AI crawler policies: **Training: Disallow**, **Search: Allow**,
**Agent: Allow** (never Block, D-97). **Warning (D-191): Training: Block blocks Googlebot too; if Search Console shows 403, check Security Events for the rule "Block AI training crawlers".** **Check:** Claude reads
`https://oddacioustreasures.com/robots.txt` from outside: Cloudflare's lines
are added and ours (with its sitemap line) is still there. **Undo:** set the policies back; robots.txt follows within minutes.

The policies only show up once **Bot Preference Sync** is on (Security →
Settings → Bot traffic → AI Crawler and Agent access policies; found on
launch day). Leave it on (owner, 2026-12-09). It also makes Cloudflare answer
`/robots.txt` on the **admin** host with its own managed file, before Access.
That file holds no site data, and the smoke tests accept it there and nothing
else: every other admin address must still be refused (D-142).

### B9. Search engines and Safe Browsing (O-07; you, 20 minutes)

1. **Google Search Console** → Add property → **Domain**:
   `oddacioustreasures.com` → verify with the TXT record it shows (DNS →
   Records → Add, type TXT, name `@`). Then **Sitemaps** →
   `https://oddacioustreasures.com/sitemap.xml` → Submit. Search Console's
   **Security issues** emails you if Google's Safe Browsing ever flags the
   site (ABU-07): make sure email notifications are on (Settings → Users and
   permissions, your address; Preferences → Email).
2. **Bing Webmaster Tools** → Add site → **Import from Google Search
   Console** (no new verification).

**Undo:** remove the property; delete the TXT record.

### B10. After launch (Claude, the same day)

- Delete the `ci-production` Access service token (Zero Trust → Service
  credentials → Service tokens): nothing needs to pass `cg-prelaunch` any
  more. Remove `CF_ACCESS_CLIENT_ID` and `_SECRET` from the GitHub
  `production` environment. The same for the production crawl's
  `ci-production-crawl` service token and its two secrets in
  `production-crawl` (D-136).
- Run the Lighthouse workflow again anonymously (now with edge caching).
- Record in PROGRESS: the time the site opened, each check's result.

**As done (2026-12-09, D-139 (4)):** the four GitHub secrets were removed at
launch. Cloudflare wouldn't delete the two service tokens while an Access
policy still names them, so that waits: first Zero Trust → Access controls →
**Policies** → delete the policy that lists `ci-production` and
`ci-production-crawl` (check it's attached to no application; never the one
`cg-admin` uses), then delete the two tokens. With `cg-prelaunch` gone they
open nothing in the meantime.

---

## Part C: two clean weeks later: HSTS preload (D-113 (8))

**Not planned (2026-12-22, see the backlog in PROGRESS).** The steps stay here in case that changes.

"Clean" means: every host on HTTPS without a certificate or redirect
problem, and no plan for a subdomain that couldn't do HTTPS. Preloading
tells browsers never to try plain HTTP on the domain **or any subdomain**,
built into the browser itself.

1. Claude adds `preload` to the HSTS header (`packages/core/src/headers.ts`,
   `HSTS_VALUE`: `max-age=63072000; includeSubDomains; preload`), with its
   tests, through a pull request; you approve the production deploy.
2. Claude checks every host sends it, and that `http://` goes to `https://`
   on the same host first (the smoke test already does).
3. You submit `oddacioustreasures.com` at **hstspreload.org** (it runs its
   own checks first and says what fails).

**Undo (slow; that's why it waits):** remove `preload` from the header,
then ask for removal at hstspreload.org. Removal reaches browsers only with
their updates, which "can take months", and other browsers may not follow
(hstspreload.org). Until then every subdomain must stay on HTTPS.
