#!/usr/bin/env bash
# Is this run's commit still the newest deployable commit on main? (D-136)
#
# Main's runs no longer queue behind each other, so an older run's deploy job
# could otherwise start after a newer one's and put older code back. Each
# deploy job runs this first (after any approval) and deploys only if nothing
# that ships has landed on main after its commit. Commits that only touch
# documentation that never ships (D-127: docs/ except docs/guide/, top-level
# *.md) don't count: their runs deploy nothing.
#
# Env: GH_TOKEN, REPO (owner/name), SHA (this run's commit), TARGET (a word
# for the log: staging or production). Writes go=true|false to GITHUB_OUTPUT.
# Exits non-zero, refusing to deploy, when it can't tell.
set -uo pipefail

# One call; lines: status, number of files, main's newest commit, then the
# files changed on main after this commit.
if ! cmp="$(gh api "repos/${REPO}/compare/${SHA}...main" \
  --jq '.status, (.files | length), (.commits[-1].sha // ""), .files[].filename')"; then
  echo "::error::Couldn't compare this commit with main, so ${TARGET} is not deployed. Re-run this job."
  exit 1
fi
status="$(sed -n 1p <<<"${cmp}")"
count="$(sed -n 2p <<<"${cmp}")"
head="$(sed -n 3p <<<"${cmp}")"
later="$(tail -n +4 <<<"${cmp}")"

case "${status}" in
  identical)
    echo "This is the newest commit on main: deploying to ${TARGET}."
    echo "go=true" >> "${GITHUB_OUTPUT}"
    ;;
  ahead)
    shipped="$(printf '%s\n' "${later}" | grep -Ev '^(docs/|[^/]+\.md$)' || true)"
    guide="$(printf '%s\n' "${later}" | grep -E '^docs/guide/' || true)"
    # The compare API lists at most 300 files: a longer list counts as shipped.
    if [ "${count}" -lt 300 ] && [ -z "${shipped}" ] && [ -z "${guide}" ]; then
      echo "Main has moved on only with documentation that never ships: deploying this commit to ${TARGET}."
      echo "go=true" >> "${GITHUB_OUTPUT}"
    else
      echo "::notice::Not deployed to ${TARGET}: main has a newer commit (${head:0:7}) that changes what ships. Its own run deploys it, including this commit's changes."
      echo "go=false" >> "${GITHUB_OUTPUT}"
    fi
    ;;
  *)
    # behind or diverged: this commit isn't on main as it stands.
    echo "::error::This commit isn't on main as it stands (${status}), so ${TARGET} is not deployed."
    exit 1
    ;;
esac
