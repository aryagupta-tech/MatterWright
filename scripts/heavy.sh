#!/bin/sh
# Serialize memory-hungry work (image builds, engine runs) on small machines.
# Usage: scripts/heavy.sh docker build ...
lock="${TMPDIR:-/tmp}/matterwright-heavy.lock"
until mkdir "$lock" 2>/dev/null; do
  pid=$(cat "$lock/pid" 2>/dev/null)
  if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then rm -rf "$lock"; continue; fi
  sleep 2
done
echo $$ > "$lock/pid"
trap 'rm -rf "$lock"' EXIT INT TERM
"$@"
