#!/usr/bin/env bash
# What does this change need tested? (D-127, D-177, D-178)
#
# One rule for the CI scope job and for the train's final run, so it lives in
# one place, with tests in change-scope.test.sh (run in CI's checks job).
#
# scope_of: reads changed file names (one per line) on stdin and sets `scope`:
#   docs     only documentation that never ships (D-127): docs/ except
#            docs/guide/ (built into the admin's Help), and top-level *.md.
#   none     nothing that is built into a Worker or used by the e2e tests or
#            the local leak suite: the docs above, plus the files on the
#            NO_E2E list below (D-178). The checks job (lint, typecheck, unit
#            tests, build) still runs on these.
#   all      anything else. The default: a file not named below counts here.
#
# Fail-closed: an empty list, a file name git had to quote (unusual
# characters), or anything not on a list gives `all`.
set -uo pipefail

# D-178: files that never reach a Worker and that neither the e2e tests nor
# the local leak suite load. Each was checked by hand (2026-12-10) for
# imports from apps/, packages/, tests/ and the build. Kept as exact names on
# purpose: a new script is tested until someone checks it and adds it here.
# NOT here, because the e2e tests, the leak suite or the build use them:
# scripts/lib/*, leak-*.ts, seed-local.ts, media-host.ts, restore-media.ts,
# generate-headers.ts, assert-build-env.ts, check-public-bundle.ts, deploy.ts
# (the deploy itself), and .github/workflows/ci.yml (the pipeline itself).
NO_E2E_EXACT=(
  scripts/backup-verify.ts
  scripts/pre-migrate-production.ts
  scripts/restore-db.ts
  scripts/restore-drill.ts
  scripts/export-db.ts
  scripts/smoke-staging.ts
  scripts/smoke-production.ts
  scripts/load-staging.ts
  scripts/move-to-production.ts
  scripts/sbom.ts
  scripts/check-licenses.ts
  scripts/check-no-ip.ts
  scripts/check-help.ts
  scripts/check-template-spaces.ts
  scripts/b2-setup-keys.ps1
  osv-scanner.toml
  .github/dependabot.yml
)
# Folders whose files never ship and aren't loaded by the tests. The CI
# workflow is the exception, handled in is_no_e2e.
NO_E2E_PREFIXES=(
  .github/workflows/
  .github/scripts/
  tools/
  design/
)

is_docs() {
  local f="$1"
  [[ "${f}" == docs/guide/* ]] && return 1
  [[ "${f}" == docs/* ]] && return 0
  [[ "${f}" =~ ^[^/]+\.md$ ]] && return 0
  return 1
}

is_no_e2e() {
  local f="$1" x
  # The pipeline itself: a change to it runs everything.
  [ "${f}" = .github/workflows/ci.yml ] && return 1
  for x in "${NO_E2E_EXACT[@]}"; do [ "${f}" = "${x}" ] && return 0; done
  for x in "${NO_E2E_PREFIXES[@]}"; do [[ "${f}" == "${x}"* ]] && return 0; done
  return 1
}

scope_of() {
  local f n=0 docs_only=1 no_e2e=1
  while IFS= read -r f; do
    [ -z "${f}" ] && continue
    n=$((n + 1))
    if [[ "${f}" == \"* ]]; then
      docs_only=0; no_e2e=0; continue
    fi
    if is_docs "${f}"; then continue; fi
    docs_only=0
    is_no_e2e "${f}" || no_e2e=0
  done
  if [ "${n}" -eq 0 ]; then
    scope=all
  elif [ "${docs_only}" -eq 1 ]; then
    scope=docs
  elif [ "${no_e2e}" -eq 1 ]; then
    scope=none
  else
    scope=all
  fi
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  scope_of
  echo "${scope}"
fi
