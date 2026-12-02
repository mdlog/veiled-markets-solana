#!/usr/bin/env bash
# Starts the devnet back end after a reboot: the API (relayer + indexer), the AI resolver and the turbo keeper, each
# detached by its run-*.sh script. Meant for a systemd user unit (veiled-devnet.service, Type=oneshot,
# RemainAfterExit=yes). The web server has its own unit (veiled-site.service).
#
# Pid files left over from before the reboot may now name unrelated processes, and the run-*.sh scripts kill the pid
# they find. So this removes them first. Run it only when none of these services is running.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
source "$here/devnet/env.sh"
for p in api resolver keeper; do
  f="$DEVNET_DIR/$p.pid"
  if [ -f "$f" ]; then
    pid="$(cat "$f")"
    # Keep it only if it is really our process (its command line runs one of our dist/ entry points).
    if [ -r "/proc/$pid/cmdline" ] && tr '\0' ' ' <"/proc/$pid/cmdline" | grep -q "dist/\(server\|main\).js"; then
      echo "$p already running (pid $pid): leave it"; continue
    fi
    rm -f "$f"
  fi
done
bash "$here/devnet/run-service.sh"
bash "$here/devnet/run-resolver.sh" || echo "resolver did not start (see $DEVNET_DIR/resolver.log); continuing"
bash "$here/devnet/run-keeper.sh" || echo "keeper did not start (see $DEVNET_DIR/keeper.log); continuing"
