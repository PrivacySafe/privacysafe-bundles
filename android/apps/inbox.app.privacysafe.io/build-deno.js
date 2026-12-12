import * as esbuild from 'npm:esbuild';
import { denoPlugin } from 'jsr:@deno/esbuild-plugin';

const envMock = `
Deno.env = {
  get: function() {
    return undefined;
  }
};
`;

/**
 * The first lines of a production bundle: console.* made no-ops for the whole
 * process, the platform's own code included, which `drop` cannot reach.
 *
 * Why it is muted, and not only dropped (found by the chat app on 2026-10-07):
 * the platform spawns a deno component with its stdout/stderr as pipes and reads
 * them only when started with --devtools, and its preload echoes every w3n.log
 * line into console. In a production run nobody reads those pipes, so after
 * ~64KB of log lines a console write blocks the component's main thread for
 * good: the process stays alive and silent, and every window waits on a service
 * that never answers. The lines still reach the log file, through w3n.log's own
 * capability call. Platform 0.32.11004 reads the pipes always, so the mute can
 * go once no older platform is supported. See doc/logging.md.
 */
const consoleMute = `
for (const m of ['log', 'info', 'debug', 'warn', 'error', 'trace', 'dir', 'table']) {
  globalThis.console[m] = () => {};
}
`;

// A development bundle keeps console output; a production one has none at all.
// Diagnostics worth keeping go through shared/utils/logger.ts, which writes to
// w3n.log and is switched on at runtime, so dropping console costs no
// information.
const isDev = Deno.args.includes('--dev');

try {
  const result = await esbuild.build({
    entryPoints: ['src-deno/index.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'esnext',
    write: false,
    ...(isDev ? {} : { drop: ['console'] }),
    external: ['path', 'fs', 'node:path', 'node:fs'],
    plugins: [
      denoPlugin(),
    ],
  });

  const bundledCode = result.outputFiles[0].text;

  await Deno.writeTextFile(
    'app/background-instance.mjs', (isDev ? '' : consoleMute) + envMock + bundledCode,
  );

  console.log(
    `✅ The bundle has been successfully compiled into app/background-instance.mjs` +
      `${isDev ? ' (development: console kept)' : ''}`,
  );
  Deno.exit(0);
} catch (error) {
  console.error('❌ Build error:', error);
  Deno.exit(1);
}
