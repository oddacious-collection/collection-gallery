#!/usr/bin/env bash
# ZAP baseline (passive) scan of staging (SEC-16, D-67). One script for both
# callers: the last steps of ci.yml's deploy-staging job, which holds the
# staging deploy's concurrency group so no other run can swap the Workers
# under the scan (Train 6; a false 500 on 2026-12-10, run 48470093647), and
# the weekly zap-staging.yml.
#
# Environment (all required):
#   TARGET                   the staging public origin
#   ZAP_IMAGE                the ZAP container, pinned by digest (written in
#                            the calling workflow, so the SBOM lists it, D-67)
#   CF_ACCESS_CLIENT_ID      the CI service token (Access)
#   CF_ACCESS_CLIENT_SECRET
#   ADMIN_URL, TEAM_DOMAIN   only to redact them from the public report (D-37)
#
# The scan goes through Cloudflare Access with the service token; the public
# step summary gets the report only after every secret and account-
# identifying value has been redacted (D-37). Exits non-zero on a FAIL rule
# (.zap/rules.tsv), if the scan never got past Access, or if redaction failed.
set -uo pipefail

: "${TARGET:?}" "${ZAP_IMAGE:?}" "${CF_ACCESS_CLIENT_ID:?}" "${CF_ACCESS_CLIENT_SECRET:?}"
: "${ADMIN_URL:?}" "${TEAM_DOMAIN:?}"
summary="${GITHUB_STEP_SUMMARY:-/dev/stdout}"

mkdir -p zap && cp .zap/rules.tsv zap/ && chmod -R 777 zap
host="${TARGET#https://}"; host="${host%%/*}"
# The staging host only, with or without a path: ZAP also requests the
# bare origin (no trailing slash).
scope="^https://${host//./\\.}(/.*)?$"
# Access doesn't issue a session cookie to service tokens, so ZAP sends the
# two service-token headers itself (replacer rules), scoped to the staging
# host so they're never sent anywhere else.
rule() { # index, header, value
  printf -- '-config replacer.full_list(%s).%s ' \
    "$1" "description=$2" "$1" "enabled=true" "$1" "matchtype=REQ_HEADER" \
    "$1" "matchstr=$2" "$1" "regex=false" "$1" "replacement=$3" \
    "$1" "url=${scope}"
}
zopts="$(rule 0 CF-Access-Client-Id "${CF_ACCESS_CLIENT_ID}")$(rule 1 CF-Access-Client-Secret "${CF_ACCESS_CLIENT_SECRET}")"
zopts="${zopts% }"
docker run --rm -v "${PWD}/zap:/zap/wrk:rw" "${ZAP_IMAGE}" \
  zap-baseline.py -t "${TARGET}" -c rules.tsv -w report.md -I -z "${zopts}" \
  | tee zap/console.txt
status=${PIPESTATUS[0]}
# Prove the scan got past Access. Unauthenticated, ZAP only sees the
# redirect to the login page and would "pass" without testing anything.
urls="$(sed -nE 's/^Total of ([0-9]+) URLs.*/\1/p' zap/console.txt | tail -n 1)"
if [ -z "${urls}" ] || [ "${urls}" -lt 3 ]; then
  echo "ZAP scanned ${urls:-no} URLs: the service token did not get past Access" >&2
  status=1
fi
# Any request that reached the Access login page went without the token.
if grep -q 'cloudflareaccess\.com' zap/console.txt zap/report.md; then
  echo "ZAP reached the Access login page: some requests lacked the service token" >&2
  status=1
fi
# The step summary is public: publish the report only if every secret and
# account-identifying value was redacted from it (D-37). ZAP's files belong
# to its container user, so redact into a new file.
if python3 .github/scripts/redact.py zap/report.md \
  "${CF_ACCESS_CLIENT_SECRET}" "${CF_ACCESS_CLIENT_ID}" \
  "${TARGET}" "${ADMIN_URL}" "${TEAM_DOMAIN}" > zap-report.md; then
  cat zap-report.md >> "${summary}"
else
  echo "ZAP report withheld: redaction failed." >> "${summary}"
  status=1
fi
exit "${status}"
