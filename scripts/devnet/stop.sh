#!/usr/bin/env bash
# Stops the devnet service started by run-service.sh (the DB and state in $DEVNET_DIR are kept).
source "$(dirname "$0")/env.sh"
if [ -f "$DEVNET_DIR/api.pid" ] && kill "$(cat "$DEVNET_DIR/api.pid")" 2>/dev/null; then echo "stopped api"; fi
rm -f "$DEVNET_DIR/api.pid"
