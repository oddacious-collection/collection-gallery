# Production setup, behind Access (M7 step 3; owner tasks)

Production is built **behind Cloudflare Access first** (D-113 (5)): the temporary
Access application `cg-prelaunch` covers the apex, `www` and `media.` until
launch day, and `cg-admin` covers `admin.` for good. Both already exist (O-14,
2026-12-03). The deploy token, the four placeholder Workers and the GitHub
`production` environment exist too (O-15).

Do the parts **in order**. Each one ends with a line telling Claude what you
did. Nothing here costs money: production stays inside the free allowances and
Workers Paid (INV-6).

Where a part says **"or tell Claude to do it"**, the step only uses your
`wrangler` or `gh` login on this computer, and Claude can run it for you once
you say so in chat. Steps with passwords, keys or dashboard clicks are yours.

---

## Part A: databases and buckets (Cloudflare; about 5 minutes)

Two databases (content, and the request log, D-118) and two storage buckets
(public files, private originals), all named for production. In PowerShell,
from the repository folder (`C:\dev\collection-gallery`):

```powershell
npx.cmd wrangler d1 create cg-production
```

```powershell
npx.cmd wrangler d1 create cg-seclog-production
```

```powershell
npx.cmd wrangler r2 bucket create cg-media-public-production
```

```powershell
npx.cmd wrangler r2 bucket create cg-media-private-production
```

Each `d1 create` prints a `database_id` (a long ID with dashes). The IDs aren't
secret; staging's are in the repository too.

**Tell Claude:** both `database_id`s (or "go ahead and create them": Claude
runs the four commands and reads the IDs itself). Claude puts the IDs in the
four production configs and commits them. Until then every production deploy
refuses to run (the placeholders `00000000-…f1`/`f2`).

## Part B: Backblaze buckets and keys (about 15 minutes)

Same as staging (`backup-setup.md`), with production names.

1. **B2 Cloud Storage → Buckets → Create a Bucket**, twice:

   | Setting             | Value                                                                            |
   | ------------------- | -------------------------------------------------------------------------------- |
   | Bucket name         | `oddacioustreasures-com-db-backups`, then `oddacioustreasures-com-media-backups` |
   | Files in bucket are | **Private**                                                                      |
   | Default encryption  | **Enable**                                                                       |
   | Object Lock         | **Enable** (no default retention)                                                |

   If a name is taken, add `-2` and tell Claude the names you used.

2. **GitHub → the repository → Settings → Environments → New environment**,
   name `production-backups`. **Deployment branches and tags:** "Selected
   branches and tags" → add `main`. **No required reviewers.** No secrets by
   hand (the script adds them). This is where the weekly production backup
   check finds its read-only key without waiting for your approval each
   week; it holds nothing that can change anything.

3. In PowerShell, with `wrangler` and `gh` signed in, **from the folder
   whose code knows production**. Until the M7 work is merged, that is the
   step 3 folder, not your usual `C:\dev\collection-gallery` (its older
   script knows only staging and ignores `-Environment`: that's how
   staging got re-keyed on 2026-12-04). Two commands, one after the other:

   ```powershell
   cd C:\dev\collection-gallery\.claude\worktrees\m7-step3-production-c8deda
   ```

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\b2-setup-keys.ps1 -Environment production
   ```

   It first shows the buckets and Worker it will use and asks you to type
   `production`; anything else stops it with nothing changed. As for staging: it asks for a temporary Backblaze **master** key (Backblaze
   → Application Keys → Generate New Master Application Key), checks both
   buckets, sets the lifecycle rules, and creates three keys:
   - the **job** key (no delete), stored straight into the
     `cg-backup-production` Worker;
   - the **verify** key (read-only), stored straight into GitHub's
     `production` and `production-backups` environments;
   - the **break-glass** key, shown once: write it down and keep it offline
     with the staging one.

   It also asks for the address that backup-failure emails go to (your own
   mailbox).

4. Back in Backblaze, **Generate New Master Application Key** once more and
   don't save it. That cancels the master key you just used.

**Tell Claude:** "production backup keys are set up".

## Part C: TLS settings (F-6; 2 minutes)

These apply to the whole domain, so every production hostname gets them.

Cloudflare dashboard → choose **oddacioustreasures.com** → **SSL/TLS** →
**Edge Certificates**:

1. **Always Use HTTPS**: **On**.
2. **Minimum TLS Version**: **TLS 1.2**.
3. **TLS 1.3**: **On**.

Cloudflare's documented default minimum is TLS 1.0 (checked 2026-12-03), so
step 2 really changes something. Leave everything else as it is. We accept
Cloudflare's default cipher list
rather than paying for Advanced Certificate Manager (D-122, F-6). Claude
checks all three from outside in Part D.

**Tell Claude:** "TLS set".

## Part D: the four hostnames (about 10 minutes)

**Rule (D-22): a hostname is attached only after its Access application
covers it.** First check, in **Zero Trust → Access controls → Applications**:

- `cg-prelaunch` lists exactly `oddacioustreasures.com`,
  `www.oddacioustreasures.com` and `media.oddacioustreasures.com`;
- `cg-admin` lists `admin.oddacioustreasures.com`.

If either is different, stop and tell Claude.

Second check: **oddacioustreasures.com → DNS → Records**. There should be
**no** A, AAAA or CNAME record named `oddacioustreasures.com` (shown as `@`),
`www`, `media` or `admin`. The email records (MX and TXT) stay exactly as
they are. If one of those four names already has an A, AAAA or CNAME record,
stop and tell Claude: Cloudflare's docs don't say what attaching a domain
does to it, and we won't find out by overwriting something.

Then attach each hostname to its Worker. Today these Workers are still the
empty "Hello World" placeholders: that's fine and intended. The hostnames go
live behind Access first, Claude checks them from outside, and only then does
the real site arrive with the first deploy.

Cloudflare dashboard → **Workers & Pages** → the Worker → **Settings** →
**Domains & Routes** → **Add** → **Custom domain**:

| Worker                 | Custom domains to add                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| `cg-public-production` | `oddacioustreasures.com`, then `www.oddacioustreasures.com`, then `media.oddacioustreasures.com` |
| `cg-admin-production`  | `admin.oddacioustreasures.com`                                                                   |

Cloudflare creates the DNS records and certificates itself (a few minutes).
If it refuses because a DNS record already exists on that name, stop and tell
Claude which one (don't delete records; the email ones on the bare domain,
MX and TXT, must stay).

Nothing goes on `cg-backup-production` or `cg-mail-production`: they never
have a web address (D-47, D-107 (8)).

**Then check where each name points:** **DNS → Records** shows each attached
hostname as type **Worker** with the Worker's name as its content. Apex,
`www` and `media` must say `cg-public-production`; `admin` must say
`cg-admin-production`. The outside check below can't see this (Access
answers before any Worker runs), so a hostname on the wrong Worker only shows
up after the first deploy, as Cloudflare's "Worker threw exception" (error
1101). That happened on 2026-12-06: all three public names were on
`cg-mail-production`.

**Tell Claude:** "hostnames attached". Claude then runs, from this computer:

```powershell
npm run smoke:production -- --access
```

It checks, without signing in, that all four hostnames answer with Access's
sign-in page and never a site, that each one offers TLS 1.3 and refuses TLS
1.0 and 1.1, and that `http://` goes to `https://`. You can check it yourself
too: open each address in a private window. You should see Cloudflare's
sign-in page.

## Part E: a service token for the production checks (5 minutes)

CI's smoke test and the production leak crawl (D-116) have to get past
`cg-prelaunch` without you. They use their own token, which works on
`cg-prelaunch` only, **never** on `cg-admin`. It stops mattering on launch day,
when `cg-prelaunch` goes.

1. **Zero Trust → Access controls → Service credentials → Service Tokens →
   Create Service Token.** Name `ci-production`, duration **1 year**. Copy the
   **Client ID** and the **Client Secret** (shown once).
2. **Zero Trust → Access controls → Applications → `cg-prelaunch` → Edit →
   Policies → Add a policy**: name `ci-production`, **Action: Service Auth**,
   Include → **Service Token** → `ci-production`. Save. Leave your own
   `owner-only` policy as it is. **Don't** add it to `cg-admin`.
3. **GitHub → Settings → Environments → `production` → Environment secrets**:
   add `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` with those values.

**Tell Claude:** "production service token done".

## Part F: the admin's Access values in GitHub (2 minutes, or tell Claude to do it)

The admin Worker checks every request's Access token against the `cg-admin`
application (SEC-03). The two values identify your account, so they're GitHub
secrets, never committed (D-37). **GitHub → Settings → Environments →
`production` → Environment secrets**:

| Secret               | Value                                                                      |
| -------------------- | -------------------------------------------------------------------------- |
| `ACCESS_TEAM_DOMAIN` | `https://<your team>.cloudflareaccess.com` (the same as staging's)         |
| `ACCESS_AUD_ADMIN`   | the **Application Audience (AUD) Tag** of `cg-admin` (Access → `cg-admin`) |

The AUD tag is in a `.env.production.local` file (as of 2026-12-04 it sits in
an older session's folder,
`C:\dev\collection-gallery\.claude\worktrees\hopeful-jones-2a8d98\`, and holds
only `ACCESS_AUD_ADMIN`; the team domain is staging's, in
`C:\dev\collection-gallery\.env.staging.local`). **Or tell Claude to do it:**
Claude reads both from those files and sets them with `gh secret set`, without
ever showing them.

## Part G: Worker secrets (5 minutes)

In PowerShell, from the repository folder. Each command asks for the value
(paste it, Enter). The Workers refuse to run without them (they fail closed),
so nothing is ever half-configured.

```powershell
npx.cmd wrangler secret put ADMIN_EMAIL --name cg-admin-production
```

Your admin sign-in address (the one `cg-admin`'s policy allows).

```powershell
npx.cmd wrangler secret put TURNSTILE_SECRET --name cg-public-production
```

Production has **its own** Turnstile widget (D-126 (8)). Cloudflare shows a
widget's secret key only once, when the widget is created, so: Turnstile →
**Add widget** → name `Collection Gallery production`, hostname
`oddacioustreasures.com` only, Managed mode, no pre-clearance → **Create**,
then paste the **Secret Key** here. Send Claude the **Site Key** (it's
public; it goes in `apps/public/wrangler.jsonc`).

```powershell
npx.cmd wrangler secret put CONTACT_TO --name cg-public-production
```

Your mailbox for contact-form messages (as on staging).

```powershell
npx.cmd wrangler secret put NOTIFY_TO --name cg-mail-production
```

Your mailbox for answers to your replies (**not** an address on the site's
domain, D-107 (6)).

Optional: `ALERT_TO` on `cg-admin-production` if the security log's alerts
should go somewhere other than `ADMIN_EMAIL`.

**Tell Claude:** "production secrets set".

## Part H: the first deploy (after PR #57 and the M7 pull request are merged)

Production is deployed only by CI, after your approval (D-115, D-76).

1. **GitHub → Settings → Secrets and variables → Actions → Variables →
   New repository variable**: `PRODUCTION_ENABLED` = `true`.
2. The next push to `main` that changes more than documentation (D-127)
   deploys staging as always, then waits at **Deploy
   to production**. Open that run → **Review deployments** → tick
   `production` → **Approve and deploy**. CI builds for production, applies
   the database migrations (the new database is empty, so no backup is needed
   the first time; afterwards migrations wait for a verified backup and a
   Time Travel restore point, OPS-03), deploys the four Workers in place of
   the placeholders, and runs `smoke:production` on every hostname.
   **Since 2026-12-10 (D-166):** plain pushes no longer wait at Deploy to
   production. Claude starts one **train final** run after a train's last
   merge (Actions → CI → Run workflow on `main`, `train_final` ticked); that
   run deploys staging (and crawls it only if you asked for a crawl, D-180),
   and only then waits for your approval, with a direct link from Claude.
   **Since D-177** it doesn't
   repeat the browser tests and the local leak suite when `main`'s own run
   already passed them on the same code (its "Change scope" job says so in
   the log), so the approval comes about 7 minutes sooner.
3. **Email Routing for answers (O-13, production):** Cloudflare dashboard →
   oddacioustreasures.com → **Email** → **Email Routing** → **Routing rules**
   → **Create address**: custom address `reply`, action **Send to a Worker**,
   destination `cg-mail-production`. (Subaddressing is already on from
   staging, so `reply+…@` reaches it.)
4. **GitHub → Variables**: `PRODUCTION_BACKUPS_ENABLED` = `true` once the
   backup Worker has run its first night (the morning after the deploy).

**Then, with Claude:**

- Sign in at `https://admin.oddacioustreasures.com` (your passkey via GitHub
  or Google). Expect the "Admin used from a new country and network" email:
  the new request log starts empty (D-118).
- Open `https://oddacioustreasures.com/` and sign in. Photos come from the
  media host, which is also behind `cg-prelaunch`. Access's "eager redirect
  cookie" setting (on by default, Cloudflare changelog 2026-08-03) should
  sign you in on all three hosts at once. If photos are broken, open
  `https://media.oddacioustreasures.com/` once and sign in there too
  (D-119 (9)). Videos and captions can't play from the media host behind
  Access, by design; they're checked on launch day. This Access cookie
  exists only while `cg-prelaunch` does: after launch the public hosts set
  no cookies at all (INV-3).
- Claude checks that the custom domains are still attached after the deploy
  (the configs carry no routes, so a deploy shouldn't touch them; confirmed
  on the first real one).

Then step 6 (moving the collection in) can start.

---

## What can go wrong, and the way back

- **A hostname shows a site instead of Access's sign-in:** remove its custom
  domain at once (Worker → Settings → Domains & Routes → ⋯ → Remove), then
  check the Access application's hostnames.
- **The deploy fails with "No access to the specified service":** the
  `ci-production-deploy` token doesn't list that Worker. Edit the token:
  the Workers line must list exactly the four `cg-*-production` Workers
  (role Editor). Rolling the token doesn't help; editing keeps its value, so
  nothing changes in GitHub. (2026-12-06: it listed two staging Workers.)
- **Pages behind Access give "Worker threw exception" (error 1101), and the
  public Worker's logs are empty:** the hostname is attached to the wrong
  Worker. Check **DNS → Records** (part D), remove the custom domain from
  that Worker and add it to the right one; Access keeps covering the name.
- **A deploy reaches the wrong Worker:** can't happen silently: `deploy.ts`
  refuses a build or config whose name, environment, `workers_dev`, preview
  URLs or database IDs don't match production, and checks afterwards that
  the expected Worker runs this exact deploy.
- **A migration goes wrong after launch:** the CI log prints a Time Travel
  bookmark taken just before it; `restore-db.md` part 1 with
  `--bookmark=<that value>` puts the database back to that minute.
- **Anything else:** production is behind Access until launch day, so
  visitors can't see it. Nothing in it is public yet.
