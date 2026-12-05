#!/bin/bash
# Bundles the Deno service component into app/storageDenoServices.js.
# Runs after the GUI build (see "build" in package.json), which creates app/.
#
#   bash bundle-deno-code.sh         production bundle: no console at all
#   bash bundle-deno-code.sh --dev   development bundle: console kept
#
# A production bundle has no console calls (esbuild --drop:console), and its
# first lines also replace console.* with no-ops for the whole process - the
# platform's own code included, which --drop cannot reach. Diagnostics worth
# keeping go through shared/utils/logger.ts, which writes to w3n.log and is
# switched on at runtime, so dropping console costs no information
# (see doc/logging.md).
#
# Why the console is muted, and not only dropped (found by the chat app on
# 2026-10-07): the platform spawns a deno component with its stdout/stderr as
# pipes and reads them only when started with --devtools, and its preload
# echoes every w3n.log line into console.log/warn/error. In a production run
# nobody reads those pipes, so after ~64KB of log lines a console write blocks
# the component's main thread for good: the process stays alive and silent, and
# every window waits on a service that never answers. The lines still reach the
# log file, through w3n.log's own capability call. Platform 0.32.11004 reads the
# pipes always, so the mute can go once no older platform is supported.

set -euo pipefail

OUT_FILE="app/storageDenoServices.js"

if [ "${1:-}" = "--dev" ]
then
	is_dev=1
	drop_flags=""
else
	is_dev=""
	drop_flags="--drop:console"
fi

mkdir -p "$(dirname "$OUT_FILE")"
: > "$OUT_FILE"

if [ -z "$is_dev" ]
then
	cat >> "$OUT_FILE" <<'EOF'
for (const m of ['log', 'info', 'debug', 'warn', 'error', 'trace', 'dir', 'table']) {
  globalThis.console[m] = () => {};
}
EOF
fi

# The platform runs the component without access to environment variables.
# Code that reads Deno.env (e.g. bundled npm polyfills) would throw, so reads
# are answered with undefined. The current bundle does not read Deno.env; the
# stub only keeps future dependencies from breaking the start of the service.
cat >> "$OUT_FILE" <<'EOF'
Deno.env = {
  get: function() {
    return undefined;
  }
}
EOF

esbuild "src_deno/index.ts" --bundle --platform=node --format=esm $drop_flags >> "$OUT_FILE"

if [ -n "$is_dev" ]
then
	echo "Deno bundle built into $OUT_FILE (development: console kept)"
fi
