#!/usr/bin/env bash
# Tests for public-scope.sh (D-139). Run in CI's checks job:
#   bash .github/scripts/public-scope.test.sh
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=public-scope.sh
source "${here}/public-scope.sh"

fails=0
# expect NAME VERDICT FILE... : classify FILE... must give VERDICT.
expect() {
  local name="$1" want="$2"; shift 2
  classify < <(printf '%s\n' "$@")
  if [ "${verdict}" = "${want}" ]; then
    echo "ok   ${name}"
  else
    echo "FAIL ${name}: got ${verdict}, want ${want}"; fails=$((fails + 1))
  fi
}

# The cases the owner asked for.
expect 'icon only skips' static \
  apps/public/public/favicon.ico apps/public/public/apple-touch-icon.png
expect 'icon plus Base.astro crawls' public \
  apps/public/public/favicon.ico apps/public/src/layouts/Base.astro
expect '_headers crawls' public apps/public/public/_headers
expect 'image outside apps/public/public/ crawls' public apps/public/src/assets/logo.png
expect 'unknown extension crawls' public apps/public/public/robots.txt

# The allow-list, and what stays off it.
expect 'fonts and photos skip' static \
  apps/public/public/fonts/a.woff2 apps/public/public/b.WEBP apps/public/public/c.jpeg
expect 'svg crawls (can hold script)' public apps/public/public/logo.svg
expect 'javascript crawls' public apps/public/public/app.js
expect 'css crawls' public apps/public/public/site.css
expect 'html crawls' public apps/public/public/index.html
expect 'double extension crawls' public apps/public/public/x.png.js
expect 'bare extension name crawls' public apps/public/public/.png/x.js
expect 'admin static files never counted' none apps/admin/public/favicon.ico

# The rule as it was (D-136), unchanged.
expect 'core crawls' public packages/core/src/db/queries.ts
expect 'core admin code skips' none packages/core/src/admin/items.ts
expect 'core mail code skips' none packages/core/src/mail/send.ts
expect 'leak suite crawls' public tests/leak/production-facts.ts
expect 'leak script crawls' public scripts/leak-production.ts
expect 'admin app skips' none apps/admin/src/pages/index.astro
expect 'dependencies skip (D-136 (6))' none package.json package-lock.json
expect 'icon plus admin code skips' static apps/public/public/favicon.ico apps/admin/src/x.ts
expect 'icon plus core crawls' public apps/public/public/favicon.ico packages/core/src/headers.ts

# Fail-safe.
expect 'quoted (unusual) file name crawls' public '"apps/public/public/caf\303\251.png"'
expect 'quoted name anywhere crawls' public '"docs/odd\tname.md"'
expect 'nothing changed skips' none ''

# End to end: a throwaway repository and a fake gh that names the last deploy.
tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT
mkdir -p "${tmp}/bin" "${tmp}/repo"
cat > "${tmp}/bin/gh" <<'EOF'
#!/usr/bin/env bash
# run list -> one run id; run view -> the commit in FAKE_BASE (may be empty).
case "$1 $2" in
  'run list') echo 1 ;;
  'run view') printf '%s\n' "${FAKE_BASE}" ;;
esac
EOF
chmod +x "${tmp}/bin/gh"

run_main() { # run_main NAME WANT FAKE_BASE
  local name="$1" want="$2" out
  out="${tmp}/out"; : > "${out}"
  (cd "${tmp}/repo" && PATH="${tmp}/bin:${PATH}" FAKE_BASE="$3" GH_TOKEN=x REPO=o/r \
    TARGET=production GITHUB_OUTPUT="${out}" bash "${here}/public-scope.sh" > "${tmp}/log")
  if [ "$(cat "${out}")" = "public=${want}" ]; then
    echo "ok   ${name}: $(cat "${tmp}/log")"
  else
    echo "FAIL ${name}: wrote '$(cat "${out}")', want public=${want}; log: $(cat "${tmp}/log")"
    fails=$((fails + 1))
  fi
}

(
  cd "${tmp}/repo" && git init -q && git config user.email t@t && git config user.name t \
    && mkdir -p apps/public/public apps/public/src \
    && echo a > apps/public/src/Base.astro && git add . && git commit -qm base \
    && printf 'x' > apps/public/public/favicon.ico && git add . && git commit -qm icon
) || { echo "FAIL couldn't set up the test repository"; exit 1; }
base="$(git -C "${tmp}/repo" rev-parse HEAD^)"
icon="$(git -C "${tmp}/repo" rev-parse HEAD)"

run_main 'icon-only deploy skips' false "${base}"
run_main 'already deployed: nothing changed' false "${icon}"
run_main 'no earlier deploy crawls' true ''
run_main 'unknown commit crawls' true 0123456789abcdef0123456789abcdef01234567

# A template moved into apps/public/public/ as a .png still shows the template.
git -C "${tmp}/repo" mv apps/public/src/Base.astro apps/public/public/Base.png
git -C "${tmp}/repo" commit -qm move
run_main 'rename out of a template crawls' true "${icon}"

if [ "${fails}" -gt 0 ]; then
  echo "${fails} failed"; exit 1
fi
echo "all passed"
