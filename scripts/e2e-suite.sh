#!/usr/bin/env bash
# The end-to-end suite in e2e/, from a checkout to a result: installs what is missing, builds this
# checkout, starts it with throwaway databases, runs Playwright and takes everything down again.
# CI runs it once per browser engine; see e2e/README.md.
#
#   scripts/e2e-suite.sh                          every test: API, Chromium, Firefox and WebKit
#   scripts/e2e-suite.sh --project=api            one project; any Playwright argument is passed on
#   scripts/e2e-suite.sh --keep [arguments]       leave the stack up afterwards, to debug against
#
# What it needs: Docker with Compose, Java 21 and Node 24.
#
# What it touches: containers named cpintel-suite-*, with no volumes, and fixed loopback ports of
# their own (e2e/README.md lists them), so one run at a time on a machine. It refuses to start
# while such a stack exists, rather than replace one somebody is using. The development stack and
# the cpintel_* volumes are left alone. PLAYWRIGHT_INSTALL_DEPS=1 also installs the browsers'
# system packages, which needs root (a CI runner).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEEP=0
ARGS=()
for arg in "$@"; do
  case "$arg" in
    --keep) KEEP=1 ;;
    -h|--help) sed -n '2,/^set /p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *) ARGS+=("$arg") ;;
  esac
done

for tool in docker java node npm; do
  command -v "$tool" >/dev/null || { echo "e2e-suite: $tool is not installed" >&2; exit 2; }
done
docker info >/dev/null 2>&1 || { echo "e2e-suite: Docker is not running" >&2; exit 2; }
if [[ -n "$(docker ps -aq --filter 'name=^cpintel-suite-')" ]]; then
  echo "e2e-suite: a suite stack already exists. Stop it from the checkout that started it:" >&2
  echo "           cd e2e && npm run stack:down" >&2
  exit 2
fi

# Which browsers the requested projects need; none named means all of them.
requested=" "
previous=""
for arg in ${ARGS[@]+"${ARGS[@]}"}; do
  [[ "$arg" == --project=* ]] && requested+="${arg#--project=} "
  [[ "$previous" == --project ]] && requested+="$arg "
  previous="$arg"
done
[[ "$requested" == " " ]] && requested=" api chromium firefox webkit "
browsers=()
for browser in chromium firefox webkit; do
  [[ "$requested" == *" $browser "* ]] && browsers+=("$browser")
done

# The application's packages are only installed when absent: reinstalling would disturb a
# developer's checkout.
[[ -d "$ROOT/frontend/node_modules" ]] || (cd "$ROOT/frontend" && npm ci --no-audit --no-fund)
cd "$ROOT/e2e"
npm ci --no-audit --no-fund
npm run typecheck

if [[ ${#browsers[@]} -gt 0 ]]; then
  deps=()
  [[ "${PLAYWRIGHT_INSTALL_DEPS:-}" == 1 ]] && deps=(--with-deps)
  npx playwright install ${deps[@]+"${deps[@]}"} "${browsers[@]}"
fi

finish() {
  if [[ $KEEP -eq 1 ]]; then
    echo "The stack is still up. Stop it with: cd e2e && npm run stack:down"
  else
    npm run stack:down
  fi
}
trap finish EXIT

if ! npm run stack:up; then
  echo "── last 60 lines of the backend log ──" >&2
  tail -n 60 .stack/backend.log >&2 2>/dev/null || true
  exit 1
fi

# Hosts without WebKit's system libraries get it from Playwright's own container.
if [[ " ${browsers[*]-} " == *" webkit "* ]] && ! node -e \
    "require('@playwright/test').webkit.launch().then(b => b.close()).catch(() => process.exit(1))"; then
  npm run stack:webkit
fi

npx playwright test ${ARGS[@]+"${ARGS[@]}"}
