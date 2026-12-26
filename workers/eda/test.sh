#!/bin/sh
# Builds the electronics engine, drives every job kind through a hardened worker,
# then runs the unit tests inside the same container.
#   workers/eda/test.sh            build, spool run and unit tests
#   MW_SKIP_UNIT=1 .../test.sh     spool run only
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
image=${MW_EDA_IMAGE:-mw-eda:dev}
if [ -z "${MW_HEAVY:-}" ]; then
  MW_HEAVY=1 exec "$root/scripts/heavy.sh" "$here/test.sh" "$@"
fi
export PYTHONDONTWRITEBYTECODE=1
docker build -q -f "$here/Dockerfile" -t "$image" "$root/workers"
spool=$(mktemp -d "${TMPDIR:-/tmp}/mw-eda-spool.XXXXXX")
chmod 777 "$spool"
mkdir -m 777 "$spool/in" "$spool/tmp" "$spool/work" "$spool/out" "$spool/cancel"
name=mw-eda-test-$$
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$spool"; }
trap cleanup EXIT INT TERM
docker run -d --name "$name" --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:size=512m --memory 1600m --memory-swap 1600m --pids-limit 256 \
  -v "$spool:/spool" -v "$here/tests:/app/eda/tests:ro" -v "$root/workers/common/fixtures:/app/fixtures:ro" "$image" >/dev/null
python3 "$here/tests/spool_client.py" "$spool"
if [ -z "${MW_SKIP_UNIT:-}" ]; then
  status=0
  docker exec -w /app/eda "$name" python3 -W ignore -m unittest tests.test_engine >"$spool/unit.log" 2>&1 || status=$?
  grep -vE '^\./.*assert|Debug: Adding' "$spool/unit.log" || true
  [ "$status" = 0 ] || exit "$status"
  docker exec -w /app/eda "$name" sh -c 'echo "container peak memory: $(( $(cat /sys/fs/cgroup/memory.peak) / 1048576 )) MB"'
fi
docker image inspect "$image" --format 'image size: {{.Size}} bytes'
