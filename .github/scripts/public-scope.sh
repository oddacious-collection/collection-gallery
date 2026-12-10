#!/usr/bin/env bash
# Does this deploy change what the public site reads or shows? (D-111, D-136, D-140)
#
# The staging and production deploy jobs both run this, so the rule lives in
# one place. It compares this commit with the newest push to main whose
# "Deploy to <target>" job actually deployed (several merges waiting behind one
# approval, or a failed deploy, are checked together) and writes
# public=true|false to GITHUB_OUTPUT, with one plain line in the log saying why.
#
# The rule (classify, below):
#   - A file counts as public if it's under apps/public/, packages/core/ (but
#     not its admin or mail code), tests/leak/ or scripts/leak-.
#   - Static assets only: if every such file is an image or font under
#     apps/public/public/ (STATIC_EXTENSIONS), the change doesn't count.
#     They're files we commit, not data from the database, and the headers
#     they're served with come from _headers, which still counts. SVG is left
#     off on purpose: it's a document that can hold script and links (D-140).
#   - Anything else in that list (a template, _headers, a script, a style,
#     core code, the leak suite) makes the whole change public.
#
# Fail-safe: if the last deploy can't be found, the diff can't be made, or a
# file name can't be read safely, the change counts as public and the crawl
# runs. The workflow step also treats this script failing as public.
#
# Env: GH_TOKEN, REPO (owner/name), TARGET (staging or production),
# GITHUB_OUTPUT. Tests: .github/scripts/public-scope.test.sh.
set -uo pipefail

STATIC_EXTENSIONS='ico|png|jpg|jpeg|webp|avif|gif|woff|woff2'

# classify: reads changed file names (one per line) on stdin. Sets `verdict`
# (public | static | none), `count` (files behind the verdict) and `why` (up to
# five of the files that made it public).
classify() {
  local f public=() static=0
  while IFS= read -r f; do
    [ -z "${f}" ] && continue
    # git quotes names with unusual characters ("..."): they can't be checked
    # safely, so they count as public.
    if [[ "${f}" == \"* ]]; then
      public+=("${f}"); continue
    fi
    # Admin-only and mail code in core can't change what the public sees.
    [[ "${f}" =~ ^packages/core/src/(admin|mail)/ ]] && continue
    [[ "${f}" =~ ^(apps/public/|packages/core/|tests/leak/|scripts/leak-) ]] || continue
    shopt -s nocasematch
    if [[ "${f}" =~ ^apps/public/public/[^/].*\.(${STATIC_EXTENSIONS})$ ]]; then
      static=$((static + 1))
    else
      public+=("${f}")
    fi
    shopt -u nocasematch
  done
  if [ "${#public[@]}" -gt 0 ]; then
    verdict=public; count="${#public[@]}"
    why="$(printf '%s, ' "${public[@]:0:5}")"; why="${why%, }"
    [ "${#public[@]}" -gt 5 ] && why="${why}, …"
  elif [ "${static}" -gt 0 ]; then
    verdict=static; count="${static}"; why=""
  else
    verdict=none; count=0; why=""
  fi
}

# last_deploy: the commit of the newest run on main (a push, or a train's
# final run started by hand, D-166) whose deploy job for TARGET succeeded with
# its deploy step run (docs-only runs, D-127, and a superseded run's job,
# D-137, succeed without deploying).
last_deploy() {
  local id deployed
  for id in $(gh run list -R "${REPO}" --workflow ci.yml --branch main \
    --limit 100 --json databaseId,event \
    --jq '.[] | select(.event == "push" or .event == "workflow_dispatch") | .databaseId' 2>/dev/null); do
    deployed="$(gh run view "${id}" -R "${REPO}" --json jobs,headSha \
      --jq "if any(.jobs[]; .name == \"Deploy to ${TARGET}\" and .conclusion == \"success\"
              and any(.steps[]?; .name == \"Deploy the four Workers\" and .conclusion == \"success\"))
            then .headSha else \"\" end" 2>/dev/null || true)"
    if [ -n "${deployed}" ]; then printf '%s\n' "${deployed}"; return 0; fi
  done
  return 1
}

main() {
  local crawl base changed
  if [ "${TARGET}" = staging ]; then
    crawl="the staging leak crawl and ZAP baseline run"
  else
    crawl="the production leak crawl runs"
  fi

  if ! base="$(last_deploy)" || ! git cat-file -e "${base}^{commit}" 2>/dev/null; then
    echo "No earlier ${TARGET} deploy found: ${crawl}."
    echo "public=true" >> "${GITHUB_OUTPUT}"
    return 0
  fi
  # --no-renames lists both sides of a rename, so moving a template into
  # apps/public/public/ still shows the template.
  if ! changed="$(git diff --name-only --no-renames "${base}" HEAD)"; then
    echo "Couldn't compare with ${base:0:7} (the last ${TARGET} deploy): ${crawl}."
    echo "public=true" >> "${GITHUB_OUTPUT}"
    return 0
  fi
  classify <<<"${changed}"
  local files="${count} files"
  [ "${count}" = 1 ] && files="1 file"
  case "${verdict}" in
    public)
      echo "The public site changed since ${base:0:7} (the last ${TARGET} deploy; ${files}, e.g. ${why}): ${crawl}."
      echo "public=true" >> "${GITHUB_OUTPUT}"
      ;;
    static)
      echo "Static assets only (${files}) since ${base:0:7} (the last ${TARGET} deploy): no crawl. The weekly production crawl is the backstop (D-140)."
      echo "public=false" >> "${GITHUB_OUTPUT}"
      ;;
    *)
      echo "Nothing the public site reads or shows changed since ${base:0:7} (the last ${TARGET} deploy): no crawl. The weekly production crawl is the backstop (D-136)."
      echo "public=false" >> "${GITHUB_OUTPUT}"
      ;;
  esac
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main
fi
