#!/usr/bin/env bash
# Stops the harness service and validator started by run.sh / start-localnet.sh / run-service.sh.
source "$(dirname "$0")/env.sh"
for p in api validator; do
  if [ -f "$E2E_DIR/$p.pid" ]; then kill "$(cat "$E2E_DIR/$p.pid")" 2>/dev/null && echo "stopped $p"; rm -f "$E2E_DIR/$p.pid"; fi
done
