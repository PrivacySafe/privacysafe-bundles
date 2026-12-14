#!/bin/bash

if which deno22
then

	# Arguments are passed through: `--dev` keeps console output in the bundle.
	deno run -A build-deno.js "$@" || exit $?

else

	# The same production bundle as build-deno.js makes: no console calls, and
	# console muted for the whole process (see the reason there). `--dev` keeps it.
	out="app/background-instance.mjs"
	: > "$out"
	drop_flags=""
	if [ "$1" != "--dev" ]
	then
		drop_flags="--drop:console"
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

	esbuild "src-deno/index.ts" --bundle --platform=node --format=esm $drop_flags >> "$out" || exit $?

fi