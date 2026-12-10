#!/usr/bin/env bash
# Tests for change-scope.sh (D-127, D-177, D-178). Run in CI's checks job:
#   bash .github/scripts/change-scope.test.sh
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=change-scope.sh
source "${here}/change-scope.sh"

fails=0
# expect NAME SCOPE FILE... : scope_of FILE... must give SCOPE.
expect() {
  local name="$1" want="$2"; shift 2
  scope_of < <(printf '%s\n' "$@")
  if [ "${scope}" = "${want}" ]; then
    echo "ok   ${name}"
  else
    echo "FAIL ${name}: got ${scope}, want ${want}"; fails=$((fails + 1))
  fi
}

# Documentation that never ships (D-127).
expect 'docs only' docs docs/PROGRESS.md docs/REQUIREMENTS.md README.md
expect 'top-level md' docs CLAUDE.md
expect 'admin handbook ships' all docs/guide/items.md
expect 'docs plus guide' all docs/PROGRESS.md docs/guide/items.md
expect 'nested md outside docs ships' all apps/public/README.md

# Never reaches a Worker or the tests (D-178).
expect 'backup scripts' none scripts/backup-verify.ts scripts/pre-migrate-production.ts
expect 'other workflows' none .github/workflows/zap-staging.yml .github/workflows/codeql.yml
expect 'CI helper scripts' none .github/scripts/public-scope.sh
expect 'tools and design' none tools/lighthouse/run.mjs design/notes.txt
expect 'ops scripts plus docs' none scripts/smoke-staging.ts docs/PROGRESS.md

# Everything else runs the tests: the default.
expect 'the pipeline itself' all .github/workflows/ci.yml
expect 'pipeline plus docs' all .github/workflows/ci.yml docs/PROGRESS.md
expect 'leak suite' all tests/leak/config.ts
expect 'leak runner' all scripts/leak-local.ts
expect 'seed used by e2e' all scripts/seed-local.ts
expect 'media host used by e2e' all scripts/media-host.ts
expect 'restore-media imported by e2e' all scripts/restore-media.ts
expect 'shared script library' all scripts/lib/d1.ts
expect 'deploy script' all scripts/deploy.ts
expect 'build helpers' all scripts/generate-headers.ts
expect 'new script not yet checked' all scripts/new-thing.ts
expect 'public page' all apps/public/src/pages/index.astro
expect 'core code' all packages/core/src/public/similar.ts
expect 'lockfile' all package-lock.json
expect 'e2e test' all tests/e2e/home.spec.ts
expect 'ops script plus one shipped file' all scripts/backup-verify.ts apps/admin/src/pages/index.astro
expect 'prefix trick' all .github/workflows-evil/x.yml
expect 'quoted name' all '"docs/we\303\251ird.md"'
expect 'nothing' all

if [ "${fails}" -gt 0 ]; then
  echo "${fails} failed"
  exit 1
fi
echo "all passed"
