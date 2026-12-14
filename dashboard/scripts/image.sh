#!/usr/bin/env bash
# Build and/or push the dashboard image to GHCR (version + latest).
#
# Usage:
#   ./scripts/image.sh build                 # local tags only
#   ./scripts/image.sh push                  # push already-built tags
#   ./scripts/image.sh build-push            # build then push
#   ./scripts/image.sh build-push 0.2.0      # explicit version
#
# Env:
#   IMAGE_REPO  default ghcr.io/mike503/heimdall/dashboard
#   VERSION     default: $1, else package.json version, else git short SHA
set -euo pipefail

cd "$(dirname "$0")/.."

cmd="${1:-}"
arg_ver="${2:-}"
IMAGE_REPO="${IMAGE_REPO:-ghcr.io/mike503/heimdall/dashboard}"

resolve_version() {
  if [[ -n "${VERSION:-}" ]]; then
    echo "$VERSION"
  elif [[ -n "$arg_ver" ]]; then
    echo "$arg_ver"
  elif [[ -f package.json ]]; then
    node -p "require('./package.json').version" 2>/dev/null || true
  fi
}

VERSION="$(resolve_version)"
if [[ -z "$VERSION" || "$VERSION" == "0.0.0" ]]; then
  VERSION="$(git rev-parse --short HEAD 2>/dev/null || echo dev)"
fi
# strip optional leading v
VERSION="${VERSION#v}"

do_build() {
  echo "Building ${IMAGE_REPO}:${VERSION} and :latest"
  docker build \
    -t "${IMAGE_REPO}:${VERSION}" \
    -t "${IMAGE_REPO}:latest" \
    .
}

do_push() {
  echo "Pushing ${IMAGE_REPO}:${VERSION} and :latest"
  docker push "${IMAGE_REPO}:${VERSION}"
  docker push "${IMAGE_REPO}:latest"
}

case "$cmd" in
  build)
    do_build
    ;;
  push)
    do_push
    ;;
  build-push)
    do_build
    do_push
    ;;
  *)
    echo "Usage: $0 {build|push|build-push} [version]" >&2
    exit 1
    ;;
esac

echo "OK ${IMAGE_REPO}:${VERSION} (+ latest)"
