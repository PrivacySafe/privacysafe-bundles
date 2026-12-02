#!/bin/bash
# Builds the deno component into app/contactDenoServices.js.
#
#   bash bundle-deno-code.sh         production bundle: no console at all
#   bash bundle-deno-code.sh --dev   development bundle: console kept
#
# A production bundle has no console calls (esbuild --drop:console), and its
# first lines also replace console.* with no-ops for the whole process - the
# platform's own code included, which --drop cannot reach. Diagnostics worth
# keeping go through shared-libs/logger.ts, which writes to w3n.log and is
# switched on at runtime, so dropping console costs no information.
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

out="app/contactDenoServices.js"

if [ "$1" = "--dev" ]
then
	is_dev=1
	drop_flags=""
else
	is_dev=""
	drop_flags="--drop:console"
fi

: > "$out"

if [ -z "$is_dev" ]
then
	echo "
for (const m of ['log', 'info', 'debug', 'warn', 'error', 'trace', 'dir', 'table']) {
  globalThis.console[m] = () => {};
}
" >> "$out"
fi

echo "
Deno.env = {
  get: function() {
    return undefined;
  }
}
" >> "$out"

esbuild "src-deno/contacts-deno-srv.ts" --bundle --platform=node --format=esm $drop_flags >> "$out" || exit $?

if [ -n "$is_dev" ]
then
	echo "Deno bundle built into $out (development: console kept)"
fi
