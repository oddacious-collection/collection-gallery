# Threat model (STRIDE) — SEC-01

Living document: updated at the end of every milestone. Last update: **M7 step 7** (2026-12-03), covering everything built in M0–M7: the Instagram import and exports (M2), organisation and Surprise me (M3), video (M4), the contact form, embeds and watermark (M5), likes, analytics, the limiter, collector records, grants and the mail Worker with replies (M6), and in M7 the every-request security log and detections (D-118), the media host and edge caching (D-119), the move tooling (D-120) and production behind Access (step 3 plan, D-113). The line-by-line control review is [`asvs-checklist.md`](asvs-checklist.md); its findings are referred to here as F-n.

## System and trust boundaries

```
 Visitor browser ─HTTPS─▶ Cloudflare edge ─▶ public Worker ─▶ D1 content (public DAL; likes, analytics, contact)
   (no cookies,            (DDoS, TLS,        │  (also answers   ├─▶ R2 media-public (visibility checked per request)
    no storage)             cg-prelaunch       │   media.<domain>)├─▶ VisitorLimiter Durable Objects (per visitor)
        │                   until launch)      │                  ├─▶ D1 cg-seclog (request log, write)
        │                                      │                  ├─▶ Cache API (pages ≤ 60 s, media bytes)
        └─▶ Turnstile (/contact only)          │                  └─▶ Turnstile siteverify; send_email → owner's mailbox
                                               │
 Owner browser ─HTTPS─▶ Cloudflare Access ─▶ admin Worker ─▶ D1 content (read/write) + D1 cg-seclog (read/write)
   (GitHub or Google,   (owner email only,   (validates JWT,  ├─▶ R2 media-public + media-private
    passkey)             24 h)                 CSRF, SEC-03/04)├─▶ send_email (replies from the site's address, alerts)
   photo/video work,                                          └─▶ Open Library (ISBN lookup)
   Instagram zip, rebuild:
   all in the owner's browser                    cron: purges, detections (hourly), digest

 Visitor's mail server ─SMTP─▶ Email Routing (reply@ / reply-staging@) ─▶ mail Worker ─▶ D1 content (messages)
                                                                           └─▶ send_email → owner's mailbox

 backup Worker (hourly cron, no route) ─▶ D1 content (read) + R2 media-private (read)
   ─(write-only key)─▶ Backblaze B2 (Object Lock, versioned)  ─(failures)─▶ send_email → owner

 GitHub Actions ─(scoped API token, `staging` env)─▶ Cloudflare (deploy, migrate, leak rows)
                ─(service token)─▶ Access ─▶ public staging only (smoke, leak crawl, ZAP)
                ─(read-only key)─▶ Backblaze (weekly backup:verify)
 Owner's computer ─(wrangler login, read-only B2 key)─▶ R2 + Backblaze (restore:media, move to production)
```

| #    | Boundary                                        | Crossing                                                          |
| ---- | ----------------------------------------------- | ----------------------------------------------------------------- |
| TB1  | Internet → public Worker (public + media hosts) | Anonymous HTTP requests, three POST paths (contact, like, beacon) |
| TB2  | Internet → Access → admin Worker                | Owner's authenticated requests                                    |
| TB3  | Workers → D1 / R2 / Durable Objects / cache     | Bindings (in-account)                                             |
| TB4  | GitHub → Cloudflare                             | CI deploy credentials                                             |
| TB5  | Dependencies → build                            | npm packages, GitHub Actions                                      |
| TB6  | backup Worker → B2                              | Backup credentials (D-47)                                         |
| TB7  | Owner device → admin Worker                     | Uploaded media, documents, Instagram content, CSV/JSON imports    |
| TB8  | Internet mail → Email Routing → mail Worker     | Visitors' emailed answers (D-96, D-107)                           |
| TB9  | Workers → outside services                      | Turnstile, Open Library, Backblaze, Access JWKS, Email Sending    |
| TB10 | Owner's computer → Cloudflare / Backblaze       | `wrangler login`, restore and move tooling (D-114, D-120)         |

## Assets

1. **Private data**: admin-only fields (price, value, provenance, notes, documents), non-public items (draft, private, wishlist, trashed), private media originals, inbox photos, Instagram original captions and hashtags.
2. **Visitor personal data**: contact messages and conversations (name, email, text), grants (requester details, D-106), the security log (IP addresses, user agents, D-98), like hashes (48 h), search misses and not-found paths (90 days).
3. **The owner's identity**: real name never stored (D-49); the owner's email address (Access identity, mailbox) never shown to visitors.
4. **Integrity of public content**: only the owner can change it (INV-5).
5. **Admin access**: the owner's GitHub and Google accounts and the Access session.
6. **Availability and cost** of the public site (INV-6).
7. **Backups** and the ability to rebuild (INV-2).
8. **Detection**: the security log's completeness and the alert path.

## STRIDE

Status: ✅ mitigated (with the test or check) · ⚠️ accepted residual risk · 🔜 planned (step) · F-n: an ASVS finding.

### Spoofing

| Threat                                                                             | Mitigation                                                                                                                                                                                                           | Status                                            |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Attacker reaches admin without being the owner                                     | Access (GitHub or Google, OTP deleted, email policy); the Worker independently verifies signature, iss, aud, type, age ≤ 24 h and email on every request, assets included (`run_worker_first`)                       | ✅ `access.test.ts`, e2e `admin.spec.ts` (TST-03) |
| Forged or replayed `Cf-Access-Jwt-Assertion` sent straight to the Worker           | RS256 only against the team JWKS; `alg: none`, HS256 confusion, wrong key, expired, wrong aud/iss/email, team-wide token all refused; a request reaching the Worker without a valid token is alerted at once (D-118) | ✅ `access.test.ts`, `request-log.test.ts`        |
| Owner's GitHub or Google account phished (password + second-factor fallback)       | Passkeys on both, mandatory 2FA, no SMS, recovery codes offline; admin use from a new country or network is emailed at once (D-118 (4a))                                                                             | ⚠️ D-23, D-74                                     |
| A custom domain attached before its Access application exists (production, step 3) | Rule D-22: Access application first (`cg-admin`, `cg-prelaunch` exist, O-14); a check from outside that each host shows Access's sign-in before anything is deployed to it                                           | 🔜 step 3 runbook check                           |
| `cg-prelaunch` removed too early or forgotten at launch                            | Launch runbook step with an outside check; removing it early exposes only what is meant to be public, already leak-tested                                                                                            | 🔜 step 9                                         |
| Access service token misused                                                       | Only on the public staging application; the admin refuses tokens without the owner's email                                                                                                                           | ✅ D-24, smoke test                               |
| A visitor posing as someone else in a contact message                              | Nothing is sent to the typed address (CON-05); the owner answers from the site; the notification is plain text with links defanged                                                                                   | ✅ `contact.test.ts`                              |
| A forged email answer filed into a conversation (D-107)                            | Per-reply 128-bit token (only its hash stored), valid 90 days; From and envelope must match the visitor's address; DMARC/DKIM requirement decided (D-113 (9)) but not yet enforced                                   | ✅ token `replies.test.ts`; 🔜 DMARC/DKIM check   |
| Another website makes visitors' browsers like items, beacon, search or Surprise me | `Sec-Fetch-Site: same-origin` required for likes and beacons; search and Surprise me refuse cross-site non-navigation requests without counting (D-108)                                                              | ✅ e2e `likes.spec.ts`, `beacon.spec.ts`          |
| Visitor rotates IP addresses to dodge limits                                       | Accepted: IPv6 counted by /64; detections alert rather than block; Cloudflare DDoS protection for floods (owner: no global limits)                                                                                   | ⚠️ D-105                                          |
| Access session cookie stolen through script or used cross-site                     | No third-party script on admin, strict CSP with Trusted Types; Access cookie set to HttpOnly on, SameSite Lax on all four Access applications (owner, 2026-12-03; defaults are off and None)                         | ✅ F-4 (owner setting, done 2026-12-03)           |
| The site's own domain used to send phishing (a bug or compromised Worker)          | Every Worker's email binding may send only from its one address (`oddacious@`, `backups@`); the domain's SPF and DMARC stay strict                                                                                   | ✅ F-11, `check:bundle`                           |

### Tampering

| Threat                                                           | Mitigation                                                                                                                                                                                                                                                                                                                                                                 | Status                                                         |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Cross-site request forgery against admin                         | Non-GET + exact `Origin` + `Sec-Fetch-Site` + custom header; admin Referrer-Policy `same-origin` keeps `Origin` on its own writes                                                                                                                                                                                                                                          | ✅ `admin-pipeline.test.ts`                                    |
| Public Worker used to write data                                 | Public pipeline allows GET/HEAD plus POST on `/contact`, `/like`, `/beacon` only, none on the media host; no admin routes or code in the bundle                                                                                                                                                                                                                            | ✅ `public-pipeline.test.ts`, `check:bundle`, ESLint           |
| Malicious upload (polyglot, SVG, oversized, metadata)            | Re-encoded from pixels in the browser; every stored file verified on arrival (structure, no trailing data, no metadata, exact size, MP4 box allowlist); documents by magic bytes, download-only, sandboxed                                                                                                                                                                 | ✅ `media-formats.test.ts`, `mp4.test.ts`, `records.test.ts`   |
| Hostile Instagram export or CSV/JSON import                      | The owner's own file, read in the browser; zip entries capped and CRC-checked; only captions, timestamps and media paths read (D-70); CSV formula-protected on export, Zod-validated on import with a dry run                                                                                                                                                              | ✅ `import-zip.test.ts`, `import-csv.test.ts`                  |
| Cache poisoning (a crafted answer cached for everyone)           | Only allowlisted anonymous GET pages cached, keyed by URL; stored only on 200 with no cookie, no refusal, nothing private; our own age check (≤ 60 s); headers and CORS added after the cache; media visibility checked on every hit                                                                                                                                       | ✅ `media-host-edge-cache.test.ts`                             |
| Restored media altered on the way (move or disaster recovery)    | Each file checked against Backblaze's recorded SHA-1 and uploaded with it, so R2 refuses changed bytes; only adds, never overwrites (D-120)                                                                                                                                                                                                                                | ✅ `media-restore.test.ts`; ⚠️ SHA-1 (F-7)                     |
| Staging test data carried into production                        | The move copies content tables only (D-113 (13)); "what will move" report with keep/drop (D-120); production leak crawl and `check:no-ip` before launch                                                                                                                                                                                                                    | ✅ `move-report.test.ts`; 🔜 production crawl (D-116)          |
| Supply-chain compromise (npm/Actions)                            | Exact pins + lockfile + `npm ci`; 7-day release-age floor; install scripts blocked; Actions pinned to SHAs; Dependabot cooldown; weekly OSV scan and Dependabot alerts; fix deadlines by severity (critical in live code: 72 h) with a hand-checked fast path past the 7-day wait, and a malicious package handled at once as an incident (D-122); CodeQL; SBOM per deploy | ✅ D-33, D-67; ⚠️ no remediation time frames (F-10)            |
| SQL injection                                                    | Drizzle and bound parameters; raw statements interpolate only constants or quoted table names                                                                                                                                                                                                                                                                              | ✅ review in this step                                         |
| Stored XSS via descriptions, pages, captions                     | Restricted Markdown renderer (escapes everything, fixed tags, http/https/mailto links); captions rebuilt from cues; strict CSP, no inline script                                                                                                                                                                                                                           | ✅ `markdown.test.ts`, `vtt.test.ts`                           |
| Visitor text in emails, admin pages or the security log          | Plain text only; control characters stripped; header values `headerSafe`; links and domains defanged in emails; Astro escaping on the Security and Messages pages                                                                                                                                                                                                          | ✅ `contact.test.ts`, `replies.test.ts`, `request-log.test.ts` |
| Backups destroyed with a stolen job key                          | Job key can't delete or bypass governance; Object Lock per object; break-glass key offline; separate backup Worker                                                                                                                                                                                                                                                         | ✅ D-47, D-58                                                  |
| Security log altered or erased by an attacker inside the account | Separate database, admin-only reads; not write-once; alerts emailed out as they happen                                                                                                                                                                                                                                                                                     | ⚠️ F-9 (accepted for launch, D-122)                            |
| A stolen staging CI token used against production                | Tokens scoped per Worker (D-115); production's token in an approval-gated `production` environment; D1 permission is account-wide (no per-database choice)                                                                                                                                                                                                                 | ⚠️ D-115 (D1 gap accepted)                                     |

### Repudiation

| Threat                          | Mitigation                                                                                                           | Status                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Admin change with no record     | Audit log with the verified actor, revisions on every save; both move to production (D-120)                          | ✅ SEC-13, ADM-05                         |
| A grant's terms disputed later  | Edits log each changed field's earlier value; a withdrawal can't be overwritten; contact details kept (D-106, D-108) | ✅ `grants.test.ts`                       |
| "Who was it?" after an incident | Every request logged 90 days with IP, ASN, user agent and ray ID; security events 12 months (D-98, D-118)            | ✅ `request-log.test.ts`; ⚠️ F-9 (tamper) |
| Owner sign-ins                  | Access keeps its login log 24 hours on the Free plan; the request log keeps every admin request with its identity    | ⚠️ short Access retention                 |

### Information disclosure

| Threat                                                         | Mitigation                                                                                                                                                                                                                | Status                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Private fields or items on any public surface                  | Single public DAL with allowlisted fields and one visibility rule; ESLint boundary; bundle check; privacy-leak suite over every route, search, feed, sitemap, OG, JSON-LD, embeds, Surprise me and media, in two phases   | ✅ TST-02 (local in CI, staging after deploys)          |
| Hidden item still served from the edge cache                   | Pages ≤ 60 s by our own age check; media visibility checked on every request, cached or not; a returning visitor's browser may keep a seen file ≤ 1 day (owner's choice)                                                  | ✅ `media-host-edge-cache.test.ts`; ⚠️ D-119 (7)        |
| Media readable by other sites' scripts                         | CORS for the public origin only, never credentials; `Cross-Origin-Resource-Policy: same-site`; hotlink rule (MED-11)                                                                                                      | ✅ e2e `media-host.spec.ts`                             |
| Item existence leaked (enumeration)                            | Identical 404 for hidden and unknown items, photos, embeds, likes; enumeration detection (D-118 (4c))                                                                                                                     | ✅ `public-items.test.ts`, `request-log.test.ts`        |
| Visitor IPs outside the security log                           | `check:no-ip` over every table; analytics count by day, country, region only; likes as daily HMAC deleted after 48 h; security log never backed up                                                                        | ✅ `check:no-ip`, `analytics.test.ts`                   |
| Security log contents exposed                                  | Admin-only page behind Access; separate database the backup Worker can't see; query strings never stored                                                                                                                  | ✅ `request-log.test.ts`                                |
| The owner's email address reaching a visitor                   | Replies come from the site's address with per-reply addresses; notifications go to a secret; production's contact notification has no Reply-To (F-3); ISBN lookups name the site's address, never the owner's (D-108 (3)) | ✅ `contact.test.ts`, `isbn.test.ts`, `replies.test.ts` |
| The admin's address leaking through Referer                    | Admin Referrer-Policy `same-origin` (F-1)                                                                                                                                                                                 | ✅ `headers.test.ts`                                    |
| Photo or video metadata identifies the owner                   | Redrawn on the device; the server refuses any metadata; only creator and copyright (pen name) written back; videos rebuilt with no tags or timestamps; the Instagram import ignores location and device data              | ✅ D-43, D-60, D-70; e2e `photo-pipeline.spec.ts`       |
| Instagram third-party data (comments, DMs, followers) imported | Only `posts_1.json`/`reels.json`, and only captions, timestamps and media paths read                                                                                                                                      | ✅ `import-instagram.test.ts` (IMP-02)                  |
| Private captions notes on the public site                      | Public captions rebuilt from cue text only (no NOTE, STYLE, identifiers)                                                                                                                                                  | ✅ `vtt.test.ts`                                        |
| Move tooling or restore output reveals private file names      | Counts only, never names; public buckets refused (D-120)                                                                                                                                                                  | ✅ `media-restore.test.ts`                              |
| Staging indexed or public                                      | Worker-level Access on all staging Workers; `noindex`; preview URLs off; staging stays on `workers.dev` (D-117)                                                                                                           | ✅ smoke test                                           |
| Stack traces or internals in errors                            | Fixed generic bodies; JSON logs without PII                                                                                                                                                                               | ✅ `admin-pipeline.test.ts`, `public-pipeline.test.ts`  |
| Secrets or account identifiers in the public repository        | gitleaks, push protection, identifying values as masked environment secrets (D-37)                                                                                                                                        | ✅ CI                                                   |
| Old TLS versions on the production domain                      | Minimum TLS 1.2, TLS 1.3 on (zone settings, Free)                                                                                                                                                                         | 🔜 F-6 (step 3 owner task)                              |

### Denial of service / cost

| Threat                                                   | Mitigation                                                                                                                                                      | Status                                           |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Request floods run up cost                               | Cloudflare DDoS; Workers Paid included quotas; static assets skip the Worker; billing notifications at launch                                                   | ✅ baseline; 🔜 billing alerts (step 9)          |
| Search, Surprise me, likes abused                        | Per-visitor escalating limiter (D-105); a flood that overloads the limiter is refused; generic "try again later" (no thresholds revealed)                       | ✅ `visitor-limit.test.ts`                       |
| Contact form spam                                        | Turnstile (hostname checked), honeypot, signed time token, burst limit, per-visitor back-off, emails pause after 30, 1,000-a-day ceiling (the one global limit) | ✅ `contact.test.ts`, e2e `contact.spec.ts`      |
| Using the limits to block real visitors                  | Per visitor, per action; no global limits besides the contact ceiling; the owner can lift a limit                                                               | ✅ D-103, D-105                                  |
| Request log flooded (writes, storage, burying an attack) | Per-visitor logging allowance then one summary row a minute; separate database; "very heavy use" finding (about $15 a month worst case for a patient visitor)   | ✅ `request-log.test.ts`; ⚠️ D-118 residual cost |
| Mail Worker fed hostile email                            | Size and answer caps, 200,000-character cut, linear cleaning, 5 s CPU ceiling (D-108)                                                                           | ✅ `replies.test.ts`                             |
| Feed, archive or dashboard queries too heavy             | Capped fragments, archive in streamed parts, dashboard row caps, D1's 100-binding limit respected                                                               | ✅ `admin-d1-limits.test.ts`                     |
| Cache or limiter outage                                  | Cache failure → served live; limiter unreachable → allowed and logged (D-105); logging failure → served anyway                                                  | ✅ `media-host-edge-cache.test.ts`               |
| GitHub locks the account (it did, D-112)                 | OneDrive bundle after every commit; documented local deploy paths (D-76 staging, D-114 production break-glass)                                                  | ⚠️ D-112, D-114                                  |

### Elevation of privilege

| Threat                                            | Mitigation                                                                                                                                            | Status                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Public code path reaches admin capabilities       | Separate Workers; public has no `media-private` binding and no send-from-site binding; import boundary; bundle check                                  | ✅ ARC-01/03                |
| Dev-server Access bypass ships to production      | Only behind build-time `import.meta.env.DEV`; refuses unless `ENVIRONMENT=local` and a loopback host; bundle check fails on its marker                | ✅ D-35, D-41               |
| Misconfigured deploy (wrong environment)          | Zod config ties environment to origins and fails closed; deploy script name checks; production token only in its own environment                      | ✅ `config.test.ts`         |
| Client-supplied identity header (`x-cg-actor`)    | The pipeline always overwrites it with the verified email                                                                                             | ✅ `admin-pipeline.test.ts` |
| A compromised public Worker writes anywhere in D1 | D1 bindings are read/write; the public Worker's read-only behaviour (beyond its three write paths) is enforced in code, not by the platform           | ⚠️ platform limit           |
| Owner's machine compromised (wrangler login)      | Broad OAuth login used for local deploys and restores; `wrangler logout` during long breaks; production deploys from CI only (D-114 exception logged) | ⚠️ tokens.md                |

## Residual risks and notes

- D1 bindings are full read/write; the public Worker's read-only behaviour is enforced in code. A compromised public Worker could also write to or delete from the security log (F-9).
- Edge caching and the media host are fully exercised only on production after `cg-prelaunch` is removed (Access blocks the Cache API and cookie-less media loads); launch day times the 60 s hide (PROGRESS, M7 steps 4 and 5).
- A browser that already displayed a photo may keep it for up to a day after the item is hidden (D-119 (7)); nothing can revoke that copy, and the visitor could have saved it anyway.
- Detections alert, they don't block (M7); thresholds are tuned after launch with real traffic.
- Email Sending is beta: an alert or reply can fail or arrive late; the weekly `backup:verify` is the second channel for backups, and replies keep their draft.
- Vendor cryptography (RSA-2048 Access keys, SHA-1 upload checksums) and long-lived service keys are below ASVS's ideal and can't be changed by us (F-7, F-8; accepted, D-122).
