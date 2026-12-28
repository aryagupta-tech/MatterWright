#!/bin/sh
# Builds the worker, starts it with the flags used in production and a temporary
# spool, and runs the tests in a second container that shares only that spool.
#   workers/firmware/test.sh [folder for results] [unittest arguments...]
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
[ -n "${MW_HEAVY:-}" ] || MW_HEAVY=1 exec "$root/scripts/heavy.sh" "$0" "$@"
cd "$root"
keep=${1:-}
[ $# -eq 0 ] || shift
image=${MW_FIRMWARE_IMAGE:-matterwright/firmware}
id=mw-fw-test-$$

docker build -q -f workers/firmware/Dockerfile -t "$image" . > /dev/null
trap 'docker rm -f "$id" "$id-t" > /dev/null 2>&1 || true; docker volume rm "$id" > /dev/null 2>&1 || true' EXIT INT TERM
docker volume create "$id" > /dev/null

hardened="--network none --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:exec --memory 1400m --memory-swap 1400m --pids-limit 256 --cpus 3"
docker run -d --name "$id" $hardened -v "$id:/spool" "$image" > /dev/null
status=0
docker run --rm --name "$id-t" $hardened -v "$id:/spool" -v "$root/workers/firmware/tests:/tests:ro" \
  -v "$root/workers/common/fixtures/desk-controller.design.json:/desk.json:ro" -v "$root/workers/common/fixtures/number-pad.design.json:/number-pad.json:ro" -v "$root/workers/common/fixtures/room-display.design.json:/room-display.json:ro" -e MW_FIXTURE=/desk.json -e PYTHONPATH=/app:/tests -w /tests \
  "$image" python3 -m unittest -v ${@:-test_config test_engine} || status=$?
echo "worker memory peak: $(docker exec "$id" cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo unknown) bytes"
if [ -n "$keep" ]; then mkdir -p "$keep"; docker cp -q "$id:/spool/keep/." "$keep" || true; fi
[ "$status" -eq 0 ] || docker logs "$id" 2>&1 | tail -20
exit "$status"
