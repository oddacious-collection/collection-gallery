# Runbook: Cloudflare Access for admin and staging

Implements SEC-02 (owner-only admin, passkey/MFA IdP, no one-time PIN, session ≤ 24 h)
and OPS-01 (staging entirely behind Access). See decisions D-22 to D-24 and D-74 in
`docs/REQUIREMENTS.md` §13.

The owner's email address is never written in this repository. It lives only in
the Access policy and in the `ADMIN_EMAIL` Worker secret.

> Cloudflare's dashboard labels change from time to time. If a label below is
> different, look for the closest match and update this runbook.

## One-time account settings

1. Zero Trust → **Settings → Authentication → Login methods**.
2. Confirm **GitHub** is listed and **Test** succeeds.
3. **Delete "One-time PIN"** (SEC-02: OTP login MUST be disabled).

## Second login method: Google (D-74)

Added 2026-11-29, when GitHub suspended the owner's account and so locked the
owner out of every Access app. Google is a second way in, never a replacement
for the email check.

You need a Google account whose address is **exactly the `ADMIN_EMAIL` value**
(the GitHub primary email). The Access policy and the admin Worker both check
that one address; any other Google address reaches the Access policy and is
refused there (and the Worker would answer 403 if it ever got through). If your
Google account has a different address, stop: that needs a change to the policy
and the Worker check, and a decision first.

### 1. Lock down the Google account (SEC-02)

At myaccount.google.com → **Security**:

1. Turn on **2-Step Verification**. Use an authenticator app or security key as
   the second step, not text messages.
2. Add a **passkey** (Security → Passkeys) and sign in with it.
3. Optional, strongest: enrol in Google's **Advanced Protection Program**, which
   allows only passkeys or security keys.
4. Keep the backup codes offline, like the GitHub recovery codes.

Access can't see how you signed in to Google, the same limit as with GitHub
(D-23): this step is what makes the login phishing-resistant.

### 2. Create the Google OAuth client

Find your team name first: Zero Trust → **Settings → Team name and domain**.

1. console.cloud.google.com → create a new project (e.g. `cg-access`).
2. **APIs & Services → Credentials → Configure Consent Screen → Get started**:
   - App name `Collection Gallery admin`, user support email: yours.
   - Audience type **External**.
   - Contact information: yours. Agree to the policy → **Continue → Create**.
3. Leave the app in **Testing** status and, under **Audience → Test users**, add
   only your own address. Google then refuses every other account before it ever
   reaches Access. (Testing apps ask you to consent again about once a week;
   that's harmless.)
4. **Create OAuth client**: Application type **Web application**, name `Access`.
   - Authorized JavaScript origins: `https://<team>.cloudflareaccess.com`
   - Authorized redirect URIs:
     `https://<team>.cloudflareaccess.com/cdn-cgi/access/callback`
5. Open the client and copy the **Client ID** and **Client secret**. Paste them
   straight into Cloudflare (next step); don't save them anywhere else.

### 3. Add it to Access

1. Zero Trust → **Integrations → Identity providers → Add new identity provider
   → Google**.
2. Paste the Client ID into **Client ID** (older dashboards called it **App
   ID**) and the secret into **Client Secret**.
   Turn on **Proof Key for Code Exchange (PKCE)**. **Save**.
3. Select **Test** next to Google and sign in with the passkey. It should succeed
   and show your address.
4. For each Access app (`cg-admin-staging` and `cg-public-staging`, via Zero
   Trust → Access → Applications → the app → **Login methods**): tick **Google**
   as well as GitHub, and turn **Instant Auth off** (it only works with one
   method). **Save**. Leave the policies exactly as they are.
5. Check in a private browser window, for each staging URL:
   - you get a choice of GitHub or Google;
   - Google with your account gets you in;
   - a different Google account is refused, if you have one to try.
6. Record the client in `docs/security/tokens.md` (already listed as
   "Google OAuth client for Access").

## Protect each Worker

Do this for every Worker that must be private:

| Worker                  | When                       |
| ----------------------- | -------------------------- |
| `cg-public-staging`     | M0                         |
| `cg-admin-staging`      | M0                         |
| `cg-admin` (production) | M7, before it gets a route |

Use **Worker-level** protection ("Protect this Worker behind Access"), not a
hostname app. It covers the `workers.dev` URL, preview URLs and any custom
domain added later, so a forgotten route can never be public.

1. Dashboard → **Workers & Pages** → select the Worker → **Access** tab (older UI:
   Settings → Domains & Routes) → **Protect this Worker behind Access**.
2. Choose scope **All traffic**.
3. Open the created application in Zero Trust (**Manage Cloudflare Access**, or
   Zero Trust → Access → Applications), then:
   - **Login methods:** untick everything except **GitHub** and **Google**
     (D-74). Instant Auth off (it needs a single method).
   - **Session duration:** **24 hours** (or shorter).
   - **Policies:** remove the default policy ("Cloudflare account members"):
     **⋯ → Remove** on the app's Policies tab, then **Save** the app. Check the
     list afterwards: on 2026-11-22 the default was still attached to the admin
     app, and Access refused the owner's GitHub login ("That account does not
     have access") until it was replaced.
     Add one policy: **Action Allow** · Include → **Emails** → the owner's
     GitHub primary email. Nothing else.
   - **Public staging only:** add a second policy: **Action Service Auth** ·
     Include → **Service Token** → `ci-staging` (see below). Never add this to
     an admin application.
4. For admin apps, copy the **Application Audience (AUD) Tag**. It isn't secret,
   but it isn't committed either (D-37). Store it as the GitHub `staging`
   environment secret `ACCESS_AUD_ADMIN`, alongside `ACCESS_TEAM_DOMAIN`
   (`https://<team>.cloudflareaccess.com`).
   For a self-hosted (hostname) application the tag is under the application's
   **Additional settings** (found there 2026-12-03 for production's `cg-admin`).
   If the dashboard doesn't show the AUD (it didn't for Worker-level Access apps
   in 2026-11), read it from Access's login redirect: with `workers_dev` on,
   `curl -sI https://<worker>.<subdomain>.workers.dev/` returns a `Location`
   whose `kid=` parameter is the AUD.

## GitHub `staging` environment secrets (account-identifying values)

None of these are credentials, but the repo and its Actions logs are public.
Stored as **secrets** so GitHub masks them in logs; the workflow also masks the
bare hostname, `workers.dev` subdomain and team name (D-37).

| Secret                  | Value                                               |
| ----------------------- | --------------------------------------------------- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID                               |
| `STAGING_PUBLIC_URL`    | `https://cg-public-staging.<subdomain>.workers.dev` |
| `STAGING_ADMIN_URL`     | `https://cg-admin-staging.<subdomain>.workers.dev`  |
| `ACCESS_TEAM_DOMAIN`    | `https://<team>.cloudflareaccess.com`               |
| `ACCESS_AUD_ADMIN`      | AUD tag of the `cg-admin-staging` Access app        |

Plus the repository variable `STAGING_ENABLED=true` once everything above is in place.

## Admin email secret

From the repository root, after `npx wrangler login`:

```bash
npx wrangler secret put ADMIN_EMAIL --name cg-admin-staging
```

Paste the GitHub primary email at the prompt. The Worker fails closed (500) until
this is set, and denies (403) any other identity.

## CI service token (public staging only)

1. Zero Trust → Access → **Service credentials → Service Tokens → Create**.
   Name `ci-staging`, duration **1 year**.
2. Copy the **Client ID** and **Client Secret** (the secret is shown once).
3. GitHub → repository **Settings → Environments → staging → Environment
   secrets**: add `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`.
4. Record the expiry in `docs/security/tokens.md`.

## Turning on the workers.dev URL

Only after the Worker is protected:

1. In `apps/<app>/wrangler.jsonc`, `env.staging.workers_dev` → `true`.
2. Deploy, then check in a private browser window that the URL goes to the
   Access sign-in (GitHub or Google), and that a different GitHub or Google
   account is refused.

## Verification (each milestone)

- `npm run smoke:staging` (also runs in CI after every deploy).
- Anonymous requests to either staging host are redirected to
  `*.cloudflareaccess.com`.
- The service token opens public staging but not admin staging.
