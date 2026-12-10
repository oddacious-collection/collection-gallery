# Maintaining Collection Gallery

For whoever looks after the code and the Cloudflare setup. The owner's own guide is [docs/guide/](guide/index.md) (also in the admin under **Help**). The full specification is [REQUIREMENTS.md](REQUIREMENTS.md); every settled decision is in its §13 decision log, and [PROGRESS.md](PROGRESS.md) says what is built and what is next.

## How it fits together

- **Public Worker** (`apps/public`, Astro on Cloudflare Workers): the public site. It reads only through `@cg/core/public`, the one public data-access layer, which selects public fields of publicly visible items. It sets no cookies and loads nothing third-party (INV-1, INV-3).
- **Admin Worker** (`apps/admin`): the owner's admin, behind Cloudflare Access. It also checks the Access token itself on every request, and requires the CSRF header on every write. It holds the only write paths, plus a daily cron that purges the 30-day trashes.
- **Backup Worker** (`apps/backup`): an hourly cron with no HTTP route. It copies the database daily and monthly, and new media originals, to Backblaze B2 under Object Lock (D-47).
- **Core** (`packages/core`): schema (Drizzle), validation (Zod), the admin and public data layers, media checks, import and export, backups.
- **Storage:** D1 (SQLite) for data plus an FTS5 search index of public text only. R2 has two buckets: `media-public` (prepared derivatives) and `media-private` (originals, captions sources, documents).
- **Media are prepared in the owner's browser** (resize, strip metadata, re-encode video). The admin Worker verifies every upload before attaching it.

The ESLint config enforces the boundary: public code may import only `@cg/core/public`, `/config`, `/headers` and `/errors`.

## Commands

Run from the repo root (Node 26, `npm ci` first).

| Command                                            | What it does                                                                                                                     |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev:public` / `npm run dev:admin`         | Dev servers on :4321 / :4322 (admin skips Access locally; dev only, D-35)                                                        |
| `npm run build`                                    | Builds both Workers (`CLOUDFLARE_ENV=staging` for staging)                                                                       |
| `npm test`                                         | Core unit and integration tests, inside workerd (Vitest)                                                                         |
| `npm run test:e2e`                                 | Playwright and axe against the built Workers (build, `db:migrate:local` and `db:seed:local` first)                               |
| `npm run leak:local` / `npm run leak:staging`      | The privacy-leak suite (TST-02): plants markers, crawls everything, fails on any leak                                            |
| `npm run leak:production`                          | Reads production's private values read-only, crawls for them (only when the owner asks, D-180)                                   |
| `npm run lint`                                     | ESLint, Prettier, the handbook check (`scripts/check-help.ts`) and the template-space check (`scripts/check-template-spaces.ts`) |
| `npm run typecheck`                                | `tsc` plus `astro check` for both apps                                                                                           |
| `npm run check:bundle`                             | After a build: no admin code in public, no dev bypass, no inline scripts or styles                                               |
| `npm run check:licenses`                           | Every npm package is permissive or MPL-2.0, or a listed exception with its reason (also in CI)                                   |
| `npm run db:generate`                              | A migration from `packages/core/src/db/schema.ts`                                                                                |
| `npm run db:migrate:local` / `db:migrate:staging`  | Apply D1 migrations                                                                                                              |
| `npm run deploy:staging` / `npm run smoke:staging` | Deploy both built Workers, then the post-deploy checks                                                                           |

## Deploying

**Normally (CI):** a pull request runs every check; merging to `main` builds for staging, applies migrations, deploys, runs the smoke test and a ZAP baseline. The staging and production leak crawls run only when the owner asks (D-180). Account-identifying values are GitHub `staging` environment secrets (D-37).

**Production (CI, after your approval, D-136):** each merge's run then waits at **Deploy to production**. A run waiting for you holds up nothing: the next merge's checks and staging deploy start at once. One production deploy runs at a time, and each first checks that its commit is still the newest one on `main` that ships. So if several merges are waiting, approve any one: an older one ends in a few seconds with "Not deployed … main has a newer commit" (green, nothing changed), and the newest asks for your approval next and deploys everything. Approving the newest one first saves a click when GitHub lets you.

**While GitHub is unavailable (D-76):** deploy from the owner's computer with the same gates:

1. lint, typecheck, unit tests, a local build, `db:migrate:local`, `db:seed:local`, `leak:local`, e2e;
2. `CLOUDFLARE_ENV=staging npm run build`, `check:bundle`, `db:migrate:staging`, `deploy:staging`;
3. `smoke:staging` and `leak:staging`.

The values come from the git-ignored `.env.staging.local`, read back from the live Workers' settings (never print them). Wrangler uses the owner's own login. Chain the steps with `&&` so the first failure stops everything. Production is never deployed from a personal machine (D-39).

## Changing the database

- `npm run db:generate` for ordinary changes. Drizzle may ask interactively about renames; if a table both loses and gains columns, generate in two passes, or write the migration by hand and keep the snapshot in step.
- D1 enforces foreign keys inside migrations (a `foreign_keys` PRAGMA has no effect). To rebuild a table that others reference, copy both aside first; see `0009_shared_fields_notes.sql`.
- The search index is an FTS5 table, not in `schema.ts`. Its row is defined once in `db/search.ts` (`SEARCH_ROW_SELECT`), used by live updates and by the restore. Adding a column means rebuilding the table (`0010_search_fields.sql`).
- D1 allows at most **100 bound values per statement**: split `IN (...)` lists with `slices()` from `admin/db-util.ts`. A Worker request may make at most 1,000 queries; a batch counts as one.
- Migrations are forward-only (OPS-03).

## Privacy and security rules to keep

- Anything admin-only is excluded **on the server**, in the query; never sent and hidden. New data needs leak-suite markers (`tests/leak/sentinels.sql`); anything starting `SENTINEL-` counts as a leak.
- Public text is rendered with the restricted Markdown renderer (no raw HTML).
- No inline scripts, styles or `style` attributes, even ones added by scripts (the e2e page check fails on them). Use classes and data attributes instead.
- Never weaken CSP or security headers; find another way.

## The privacy crawl’s size (D-89)

The staging crawl fetches every private file’s address (about 9 per item) to confirm it answers 404; phase B only re-fetches files that became private since phase A. Requests run three at a time with a 45-second limit and one retry, and the total is capped. When the full crawl passes about **20 minutes** (around 1,000 items), or once a scheduled run is possible again: sample the 404 checks after each deploy (all sentinel files plus a daily-rotating slice of real ones) and run the full check nightly or weekly. The local suite always checks everything.

## Runbooks

- [Access setup](runbooks/access-setup.md): Cloudflare Access, sign-in methods, service tokens.
- [Backup setup](runbooks/backup-setup.md), [restore the database](runbooks/restore-db.md), [restore media](runbooks/restore-media.md), [restore drill](runbooks/restore-drill.md), [emergency purge](runbooks/emergency-purge.md).
- [Rotating secrets](runbooks/rotate-secrets.md), [security scans](runbooks/security-scans.md).
- Security: [threat model](security/threat-model.md), [ASVS checklist](security/asvs-checklist.md), [tokens and keys](security/tokens.md).

## Known quirks

- Playwright's Chromium and Firefox lack H.264, so video playback tests run in WebKit only.
- The seeded test video's audio is silent on purpose (`tests/e2e/fixtures/make-silent-video.ts`).
- Running the admin dev server deletes the build output; rebuild before e2e. Stop any dev server on :4321/:4322 first.
- Mediabunny writes the current time into MP4s unless told `creationTime: null`.
