#!/bin/sh
# Builds the CAD worker, runs its tests, then drives the real worker through the spool protocol.
#   workers/cad/test.sh            everything
#   workers/cad/test.sh --spool    only the end-to-end run
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
image=${MW_CAD_IMAGE:-matterwright/cad}
if [ "${1:-}" != "--locked" ]; then
  exec "$root/scripts/heavy.sh" "$here/test.sh" --locked "${1:-}"
fi
shift
hardened="--network none --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:size=512m --memory 1400m --memory-swap 1400m --pids-limit 128"

docker build -q -t "$image:latest" -f "$here/Dockerfile" "$root/workers"
docker build -q --target test -t "$image:test" -f "$here/Dockerfile" "$root/workers"

if [ "${1:-}" != "--spool" ]; then
  # shellcheck disable=SC2086
  docker run --rm $hardened "$image:test"
fi

volume="mw-cad-test-$$"
worker="mw-cad-test-$$"
cleanup() {
  docker rm -f "$worker" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM
docker volume create "$volume" >/dev/null
# shellcheck disable=SC2086
docker run -d --name "$worker" $hardened -v "$volume:/spool" "$image:latest" >/dev/null
# shellcheck disable=SC2086
docker run --rm $hardened -v "$volume:/spool" "$image:test" python tests/spool_client.py || { docker logs "$worker" | tail -20; exit 1; }
docker logs "$worker"
docker images "$image" --format '{{.Repository}}:{{.Tag}} {{.Size}}'
