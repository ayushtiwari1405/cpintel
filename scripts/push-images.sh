#!/usr/bin/env bash
# Builds and pushes the four production CPIntel images to a Docker registry.
#
#   ./scripts/push-images.sh --registry registry.example.org --repo example/cpintel
#   ./scripts/push-images.sh --platform linux/amd64 --latest
#   ./scripts/push-images.sh --no-push
#
# Reads CPINTEL_IMAGE_REGISTRY and CPINTEL_IMAGE_REPO from the environment or .env (exported
# environment variables win). Tags each image with the Git commit SHA so scripts/deploy-preflight.py
# and ./deploy.sh <sha> on the server pull the exact revision.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ -f "$ROOT/.env" ]; then
  while IFS='=' read -r key value; do
    case "$key" in
      CPINTEL_IMAGE_REGISTRY|CPINTEL_IMAGE_REPO)
        value="${value%% #*}"
        value="${value#"${value%%[![:space:]]*}"}"
        value="${value%"${value##*[![:space:]]}"}"
        value="${value%\"}"
        value="${value#\"}"
        value="${value%\'}"
        value="${value#\'}"
        [ -z "${!key:-}" ] && export "$key=$value" ;;
    esac
  done < <(grep -E '^(CPINTEL_IMAGE_REGISTRY|CPINTEL_IMAGE_REPO)=' "$ROOT/.env" || true)
fi

REGISTRY="${CPINTEL_IMAGE_REGISTRY:-}"
REPO="${CPINTEL_IMAGE_REPO:-iiitbangalore/safe-exam-app}"
VERSION=""
PLATFORM=""
EXTENSION_URL="${VITE_CF_EXTENSION_URL:-}"
TAG_LATEST=0
PUSH=1
NO_CACHE=()

while [ $# -gt 0 ]; do
  case "$1" in
    --registry)      REGISTRY="${2:?--registry requires a value}"; shift 2 ;;
    --repo)          REPO="${2:?--repo requires a value}"; shift 2 ;;
    --version)       VERSION="${2:?--version requires a commit SHA}"; shift 2 ;;
    --platform)      PLATFORM="${2:?--platform requires e.g. linux/amd64}"; shift 2 ;;
    --extension-url) EXTENSION_URL="${2:?--extension-url requires a URL}"; shift 2 ;;
    --latest)        TAG_LATEST=1; shift ;;
    --no-push)       PUSH=0; shift ;;
    --no-cache)      NO_CACHE=(--no-cache); shift ;;
    -h|--help)       sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done

[ -n "$REGISTRY" ] || {
  echo "!!! Set CPINTEL_IMAGE_REGISTRY (or pass --registry <host>) before pushing." >&2
  exit 1
}
case "$REGISTRY" in
  *"://"*|/*|*/|*[[:space:]]*)
    echo "!!! Registry '$REGISTRY' must be host[:port] without scheme or leading/trailing '/'." >&2
    exit 1 ;;
esac

REPO="$(printf '%s' "$REPO" | tr '[:upper:]' '[:lower:]')"
if [ -z "$VERSION" ]; then
  VERSION="$(git rev-parse HEAD)"
  if [ -n "$(git status --porcelain)" ]; then
    echo "--- Warning: working tree has uncommitted changes; tagging as $VERSION" >&2
  fi
fi
[[ "$VERSION" =~ ^[0-9a-f]{7,40}$ ]] || {
  echo "!!! Version '$VERSION' must be a 7-40 char lowercase hex commit SHA (required by deploy-preflight.py)." >&2
  exit 1
}

PLATFORM_ARGS=()
[ -n "$PLATFORM" ] && PLATFORM_ARGS=(--platform "$PLATFORM")

build_one() {
  local svc="$1" context="$2"; shift 2
  local img="$REGISTRY/$REPO-$svc"
  local tags=(-t "$img:$VERSION")
  [ "$TAG_LATEST" = 1 ] && tags+=(-t "$img:latest")
  echo "=== Building $img:$VERSION ==="
  docker build ${PLATFORM_ARGS[@]+"${PLATFORM_ARGS[@]}"} ${NO_CACHE[@]+"${NO_CACHE[@]}"} "${tags[@]}" "$@" "$context"
}

build_one backend  ./backend
build_one runner   ./backend --target runner
build_one frontend ./frontend --build-arg "VITE_CF_EXTENSION_URL=$EXTENSION_URL"
build_one nginx    ./nginx

if [ "$PUSH" = 1 ]; then
  for svc in backend runner frontend nginx; do
    img="$REGISTRY/$REPO-$svc"
    echo "=== Pushing $img:$VERSION ==="
    docker push "$img:$VERSION"
    [ "$TAG_LATEST" = 1 ] && docker push "$img:latest"
  done
  echo ""
  echo "=== Pushed $VERSION to $REGISTRY/$REPO-* ==="
  echo "On the server, run:"
  echo "  python3 -I scripts/deploy-preflight.py --version $VERSION"
  echo "  ./deploy.sh $VERSION"
else
  echo "=== Built $VERSION locally (--no-push) ==="
fi
