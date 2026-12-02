#!/usr/bin/env bash
# Packages only the non-image runtime files required on the Ubuntu server into a tarball, so the
# server never needs git or application source code (backend/, frontend/, electron/).
#
#   ./scripts/pack-server-bundle.sh
#   ./scripts/pack-server-bundle.sh --include-desktop --out /tmp/cpintel-server.tar.gz
#
# Normalizes CRLF to LF on text scripts/configs so bundles created on Windows run cleanly on Linux.
# Never includes .env or .git.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

OUT=""
INCLUDE_DESKTOP=0

while [ $# -gt 0 ]; do
  case "$1" in
    --out)             OUT="${2:?--out requires a path}"; shift 2 ;;
    --include-desktop) INCLUDE_DESKTOP=1; shift ;;
    -h|--help)         sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done

SHA="$(git rev-parse --short=12 HEAD 2>/dev/null || date -u +%Y%m%d%H%M%S)"
[ -n "$OUT" ] || OUT="$ROOT/cpintel-server-$SHA.tar.gz"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
BUNDLE="$STAGE/cpintel"
mkdir -p "$BUNDLE/deploy" "$BUNDLE/nginx/certs" "$BUNDLE/desktop" "$BUNDLE/backend"

cp docker-compose.yml docker-compose.prod.yml deploy.sh mongo-init.js .env.example "$BUNDLE/"
cp deploy/runner-seccomp.json "$BUNDLE/deploy/"
cp nginx/certs/README.md "$BUNDLE/nginx/certs/"
[ -f backend/.trivyignore.yaml ] && cp backend/.trivyignore.yaml "$BUNDLE/backend/"
cp -R monitoring "$BUNDLE/monitoring"

mkdir -p "$BUNDLE/scripts"
for f in \
  scripts/backup.sh \
  scripts/restore.sh \
  scripts/mongo-app-user.sh \
  scripts/mongo-index-upgrade.sh \
  scripts/mongo-index-upgrade.js \
  scripts/postgres-upgrade-check.sh \
  scripts/deploy-preflight.py \
  scripts/e2e-test.sh \
  scripts/domjudge-probe.sh; do
  [ -f "$f" ] && cp "$f" "$BUNDLE/$f"
done

if [ "$INCLUDE_DESKTOP" = 1 ]; then
  [ -f desktop/current/release.json ] || {
    echo "!!! --include-desktop requested, but desktop/current/release.json was not found." >&2
    exit 1
  }
  cp -R desktop/current "$BUNDLE/desktop/current"
fi

# Strip any Windows CRLF on text configs/scripts and enforce executable permissions.
while IFS= read -r -d '' file; do
  tr -d '\r' < "$file" > "$file.lf" && mv "$file.lf" "$file"
done < <(find "$BUNDLE" -type f \( -name '*.sh' -o -name '*.py' -o -name '*.yml' -o -name '*.yaml' \
  -o -name '*.js' -o -name '*.json' -o -name '.env.example' \) -print0)

chmod 0755 "$BUNDLE/deploy.sh"
find "$BUNDLE/scripts" "$BUNDLE/monitoring" -type f \( -name '*.sh' -o -name '*.py' \) -exec chmod 0755 {} +

tar -C "$STAGE" -czf "$OUT" cpintel
echo "=== Created server bundle: $OUT ==="
echo "Copy to the Ubuntu server and unpack into /opt/cpintel:"
echo "  scp \"$OUT\" <user>@<server>:/tmp/"
echo "  ssh <user>@<server> 'sudo mkdir -p /opt && sudo tar -C /opt -xzf \"/tmp/$(basename "$OUT")\" && rm \"/tmp/$(basename "$OUT")\"'"
