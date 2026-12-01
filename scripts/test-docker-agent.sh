#!/usr/bin/env bash
set -euo pipefail

IMAGE="${1:-aethergate-agent:test}"
EXPECTED_COMMIT="${2:-}"
echo "Verifying scratch agent image: $IMAGE"
if [[ -n "$EXPECTED_COMMIT" ]]; then
  IMAGE_COMMIT="$(docker image inspect "$IMAGE" --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}')"
  if [[ "$IMAGE_COMMIT" != "$EXPECTED_COMMIT" ]]; then
    echo "Agent image revision mismatch: expected $EXPECTED_COMMIT, got $IMAGE_COMMIT" >&2
    exit 1
  fi
fi
docker run --rm --entrypoint /aethergate-agent "$IMAGE" --version
docker run --rm --entrypoint /usr/local/bin/sing-box "$IMAGE" version
echo "Agent container verification passed."
