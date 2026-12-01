#!/usr/bin/env bash
set -euo pipefail

IMAGE="${1:-aethergate-server:test}"
EXPECTED_COMMIT="${2:-}"
echo "Verifying scratch server image: $IMAGE"
if [[ -n "$EXPECTED_COMMIT" ]]; then
  IMAGE_COMMIT="$(docker image inspect "$IMAGE" --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}')"
  if [[ "$IMAGE_COMMIT" != "$EXPECTED_COMMIT" ]]; then
    echo "Server image revision mismatch: expected $EXPECTED_COMMIT, got $IMAGE_COMMIT" >&2
    exit 1
  fi
fi
docker run --rm --entrypoint /aethergate-server "$IMAGE" --version
docker run --rm --entrypoint /aethergate-server "$IMAGE" --help >/dev/null
echo "Server container verification passed."
