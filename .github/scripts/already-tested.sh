#!/usr/bin/env bash
# Train final run (D-166): did main's own runs already pass the e2e tests and
# the local leak suite on this code? (D-177)
#
# A train's final run is started by hand on main's newest commit. Before
# D-177 it ran the e2e tests and the local leak suite again (about 7 minutes
# before staging and the approval), on code a push run on main had just
# tested. Now it reuses that result, but only when it proves the same thing:
#
#   e2e_done=true  a CI run on main passed both "E2E browsers (axe)" and
#                  "Privacy-leak suite (local)" on a commit Y that this commit
#                  descends from, and everything changed from Y to here is
#                  something those jobs skip anyway (change-scope.sh).
#
# The checks job (lint, typecheck, unit tests, build) is not reused: it runs
# alongside this and is done first anyway.
#
# If main's push run for this commit is still going, this waits for it (up to
# 25 minutes). Fail-closed: anything it can't find, read or prove gives
# e2e_done=false, and the final run tests again.
#
# Env: GH_TOKEN, REPO (owner/name), SHA, GITHUB_OUTPUT. Needs a full clone
# (fetch-depth: 0) for the ancestry and diff checks.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=change-scope.sh
source "${here}/change-scope.sh"

# Scopes the e2e and leak jobs skip (keep in step with the scope job in ci.yml).
E2E_SKIPS='docs none'

e2e_done=false
trap 'echo "e2e_done=${e2e_done}" >> "${GITHUB_OUTPUT}"' EXIT

# Main's push run for this commit: wait for it if it is still going.
pending="$(gh run list -R "${REPO}" --workflow ci.yml --branch main --event push \
  --commit "${SHA}" --json databaseId,status \
  --jq '[.[] | select(.status != "completed")][0].databaseId // ""' 2>/dev/null || true)"
# Only its two test jobs matter: its staging deploy may sit queued behind
# another run's deploy for a long time, and that doesn't change the result.
if [ -n "${pending}" ]; then
  echo "Main's run ${pending} for this commit is still testing: waiting for its tests (up to 25 minutes)."
  for _ in $(seq 1 50); do
    left="$(gh run view "${pending}" -R "${REPO}" --json status,jobs --jq '
      if .status == "completed" then 0 else
        [.jobs[] | select((.name == "E2E browsers (axe)" or .name == "Privacy-leak suite (local)")
          and .status == "completed")] | 2 - length end' 2>/dev/null || echo 2)"
    [ "${left}" = 0 ] && break
    sleep 30
  done
fi

# Runs on main (pushes and earlier final runs), newest first. A run still
# going counts once its two test jobs passed.
if ! runs="$(gh run list -R "${REPO}" --workflow ci.yml --branch main --limit 60 \
  --json databaseId,event,status \
  --jq '.[] | select(.event == "push" or .event == "workflow_dispatch") | .databaseId' \
  2>/dev/null)"; then
  echo "Couldn't list main's runs: testing again."
  exit 0
fi

for id in ${runs}; do
  info="$(gh run view "${id}" -R "${REPO}" --json headSha,jobs --jq '
    .headSha,
    ((any(.jobs[]; .name == "E2E browsers (axe)" and .conclusion == "success"))
      and (any(.jobs[]; .name == "Privacy-leak suite (local)" and .conclusion == "success")))' \
    2>/dev/null)" || continue
  head="$(sed -n 1p <<<"${info}")"
  passed="$(sed -n 2p <<<"${info}")"
  [ -n "${head}" ] && [ "${passed}" = true ] || continue
  # A pass on a commit this one doesn't descend from (a newer commit, or one
  # off main's history) proves nothing about this one.
  git merge-base --is-ancestor "${head}" "${SHA}" 2>/dev/null || continue

  if [ "${head}" = "${SHA}" ]; then
    e2e_done=true
    echo "Run ${id} on main passed the e2e tests and the local leak suite on this commit: not run again."
  elif changed="$(git diff --name-only --no-renames "${head}" "${SHA}")"; then
    scope_of <<<"${changed}"
    if [[ " ${E2E_SKIPS} " == *" ${scope} "* ]]; then
      e2e_done=true
      echo "Run ${id} on main passed the e2e tests and the local leak suite on ${head:0:7}; since then only changes they skip (${scope}): not run again."
    else
      echo "The newest pass is on ${head:0:7} (run ${id}), but code they test changed since: running them again."
    fi
  else
    echo "Couldn't compare with ${head:0:7}: running them again."
  fi
  # The newest pass on this commit's history decides; an older one can't be
  # closer to this commit.
  break
done
[ "${e2e_done}" = true ] || echo "No reusable pass of the e2e tests and the local leak suite: running them again."
exit 0
