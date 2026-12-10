# Security scans and the SBOM (D-67)

What runs, where the results go, and what to do with a finding.

## What runs

| Scan                                | When                                                                                                                                 | What it checks                                                                          | Results                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| CodeQL (`codeql.yml`)               | Every PR, every push to `main`, Mondays 06:27 UTC                                                                                    | The site's own code and the workflows                                                   | Security tab → Code scanning; a PR with a new finding can't merge |
| Dependency scan (`osv-scan.yml`)    | Mondays 06:37 UTC; PRs and pushes that change the lockfile                                                                           | Every npm package in `package-lock.json` (build tools too) against OSV                  | Security tab → Code scanning; the run fails on a finding          |
| ZAP (`zap-baseline.sh`)             | After each staging deploy that changed the public site (in `ci.yml`'s staging job, D-182), and Mondays 06:47 UTC (`zap-staging.yml`) | The staging site from outside (headers, cookies, CSP, common web flaws), through Access | The run's summary (redacted, D-37); the run fails on a FAIL rule  |
| Secret scan (gitleaks, in `ci.yml`) | Every PR and push                                                                                                                    | Committed secrets                                                                       | The run fails                                                     |
| Dependabot                          | Mondays                                                                                                                              | Newer npm packages and Action pins (7-day wait, D-58); known-vulnerable versions        | Pull requests and Security tab → Dependabot                       |
| Heartbeat (`heartbeat.yml`)         | Mondays 09:07 UTC                                                                                                                    | Every scheduled workflow above (and the backup checks) is switched on and ran recently  | The run fails if one is paused or overdue                         |

**By hand** (Actions → the workflow → Run workflow; D-112: before launch and before big changes, not routinely):

- **ZAP active scan** (`zap-active.yml`, D-132): a full attack scan of public staging through Access, and of the admin running as the dev server inside the runner (never through Access). Fails on a High alert; read the rest in the summary. Staging's detections email you a digest the next morning.
- **Lighthouse** (`lighthouse.yml`, D-132): the mobile lab audit of production. It visits the public site anonymously, like any visitor, and holds no secrets, so it starts as soon as you click Run workflow: no approval (D-141). Results are in the run's summary.

GitHub emails the owner when a scheduled run fails. GitHub pauses scheduled workflows after 60 days without repository activity; the heartbeat reports a pause each week (it never switches a workflow back on itself, D-112), so a quiet repository doesn't quietly stop checking.

## The SBOM

Every staging deploy keeps a CycloneDX SBOM with its run for 90 days: Actions → the CI run → Artifacts → `sbom-<commit>`. It lists every npm package (build-only tools marked `scope: optional`), every pinned GitHub Action and the ZAP image, each with the workflow that uses it. Make one locally with `npm run sbom` (writes `sbom.cdx.json`, not committed).

## A finding

1. **Dependency (OSV or Dependabot):** if a fixed version exists, update it (Dependabot usually opens the PR; routine updates wait 7 days after a release, D-33; urgent fixes don't, see "How fast" below). If it doesn't affect the site, add it to `osv-scanner.toml` with the exact reason and an `effectiveUntil` date at most 3 months away, so it gets re-checked. Never ignore without a reason.
2. **CodeQL:** fix the code. Dismiss only a proven false positive, with the reason in the dismissal.
3. **ZAP:** a new FAIL usually means a header or page change; fix it rather than loosening `.zap/rules.tsv` (INV-4).
4. **Heartbeat:** open the named workflow in the Actions tab. If it was paused, press **Enable workflow**, then run it once by hand (Run workflow) to catch up.

## How fast (ASVS V15.1.1; owner decision 2026-12-03, D-122)

The clock starts when the alert arrives: Dependabot's email (sent as soon as GitHub learns of the advisory) or a failed scheduled scan, whichever comes first. "Live code" means a package the deployed Workers run; "build tools" means one used only to build, test or lint (the SBOM marks these `scope: optional`).

| Severity                            | Where                          | Fixed or contained within                                                                                                                  |
| ----------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Critical                            | live code                      | **72 hours**                                                                                                                               |
| High                                | live code                      | 7 days, or **72 hours** if it is being exploited in the wild                                                                               |
| Critical or high                    | build tools only               | 30 days                                                                                                                                    |
| Medium                              | anywhere                       | 30 days                                                                                                                                    |
| Low                                 | anywhere                       | the next routine update                                                                                                                    |
| A **malicious** package (not a bug) | anywhere, build tools included | **at once, as an incident**: remove it, then rotate every secret it could have read on the owner's computer or in CI (`rotate-secrets.md`) |

- **Contained** means nobody can reach the hole until the real fix lands: the affected feature switched off (a code change and deploy), or the public site closed behind Access (below). Contain first, then fix calmly.
- **"Doesn't affect us"** (the vulnerable part is never used by our code) meets the deadline too, once it is recorded in `osv-scanner.toml` with the reason and an expiry (step 1 above).
- **The 7-day release wait (D-33) doesn't apply to a critical or high fix in live code.** A brand-new fix would otherwise be refused for a week. Instead, the release is checked by hand before it is installed: the advisory names that exact version as the fix; `npm audit signatures` passes and the package page shows provenance from the project's own repository, if the project publishes with provenance; the publisher is the usual maintainer; and the change between the old and new version is small and about the fix. Then install just that package with the wait switched off for that one command (`npm install <package>@<version> --min-release-age=0`), and let CI run as usual. Every other package keeps the wait.
- **A missed deadline is recorded, not hidden**: add a line to PROGRESS → Incidents with when the alert arrived, when it was fixed or contained, and why it was late (being away counts as a reason). The owner is the only person who can act, so an occasional miss is expected; an unrecorded one is not.

## A Dependabot email arrived

The email's subject names the severity.

- **Low or medium:** no rush. Dependabot often opens a pull request with the fix; it goes through CI like any update. Otherwise mention it at the next session, or leave it for the weekly routine.
- **Critical or high:**
  1. The same day if you can, open a Claude Code session in this project and paste the alert (or its link): "Dependabot alert, please triage."
  2. Claude checks whether the package is in live code or only in build tools, whether our code uses the vulnerable part, and whether a fixed version exists (with the release check above).
  3. One of three outcomes: it doesn't affect us (recorded, done); a fix exists (Claude makes the change and runs the checks, **you merge**, CI deploys); or no fix yet, or it can't wait (**you contain it**, below, and the fix follows).

Make sure the alerts reach you: on GitHub, your profile picture → **Settings → Notifications → Dependabot alerts: New vulnerabilities**, with **Email** ticked (and GitHub Mobile, if you use it). The repository's Dependabot alerts and security updates are on (checked 2026-12-03).

## Closing the public site in an emergency

This puts Cloudflare's sign-in page in front of the public site and the media host, so only you can get in. Visitors see a sign-in page instead of the gallery. The admin is unaffected (it has its own Access application). Pages the Worker had cached stop being served at once, because Access answers before the Worker runs.

- About 5 minutes in the Cloudflare dashboard, from a computer or a phone:
  1. Zero Trust → **Access controls → Applications** (older menus: Access → Applications) → **Add an application** → **Self-hosted**.
  2. Name it `cg-closed`. Application domains: `oddacioustreasures.com`, `www.oddacioustreasures.com`, `media.oddacioustreasures.com`. Session duration **24 hours**.
  3. Login methods: **GitHub** and **Google** only; Instant Auth off.
  4. Policies: remove any default policy; add the reusable **`owner-only`** policy.
  5. **Advanced settings → Cookie settings:** HTTP Only on, SameSite **Lax**. **Save**.
  6. Check in a private window that each of the three addresses shows Cloudflare's sign-in page.
- **While it's closed, CI's production checks fail, and that's expected:** the smoke test, the leak crawl (after a deploy and the weekly one) and Lighthouse all expect the public site to answer anyone (D-141). There's nothing to switch in GitHub; they pass again once the site reopens.
- **Reopening:** once the fix is deployed (and the leak suite has passed, INV-1), delete `cg-closed` (Applications → `cg-closed` → **Delete**), then check in a private window that the gallery loads again.
