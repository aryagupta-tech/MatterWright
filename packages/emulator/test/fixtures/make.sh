#!/bin/sh
# Builds the test firmware with the real firmware worker image. The design is
# synthetic: "full_pico" in workers/firmware/tests/designs.py.
#   packages/emulator/test/fixtures/make.sh [image]
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
"$root/scripts/heavy.sh" docker run --rm --network none --memory 1400m --cpus 3 --tmpfs /tmp:exec -v "$root/workers/firmware/tests:/tests:ro" \
  -e MW_FIXTURE=/none -e PYTHONPATH=/app:/tests -w /tmp "${1:-matterwright/firmware}" python3 -c '
import json, shutil, sys, tarfile
import designs, jobs
d = designs.full_pico()
r = jobs.direct("fw.build", d)
assert r.doc["status"] == "succeeded", r.why()
shutil.copyfile(r.files / "firmware.uf2", "/tmp/full-pico.uf2")
open("/tmp/full-pico.firmware.json", "w").write(json.dumps(d["firmware"], indent=1) + "\n")
with tarfile.open(fileobj=sys.stdout.buffer, mode="w|") as t:
    for n in ("full-pico.uf2", "full-pico.firmware.json"): t.add("/tmp/" + n, n)
' | tar -xf - -C "$here"
ls -l "$here"
