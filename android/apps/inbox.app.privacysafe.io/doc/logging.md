# Logging

How the app logs, where the lines end up, and how to read them. The scheme is
the one of the chat, contacts, storage and treasure apps (chat.app.privacysafe.io,
`doc/07-build-test-run.md` §3.1), so logs of all of them have one shape and can be
grepped and merged together.

## 1. One logger for every part of the app

[`shared/utils/logger.ts`](../shared/utils/logger.ts) is shared by the deno
component and the windows:

```ts
import { makeLogger } from '@shared/utils/logger';             // GUI
import { makeLogger } from '../shared/utils/logger.ts';        // deno (relative path)

const log = makeLogger('InboxService');

log.debug('per-event detail');      // silent unless diagnostics are on
log.info('…');
log.warn('…', err);
log.error('…', err);
```

- **Use `makeLogger`, never `w3n.log` or `console` directly.** Only lines that go
  through the logger get the common shape. Direct `w3n.log` is left in two
  places, each for a reason: the logger's own `emit()`, and the last-resort
  handler [`error-handling.ts`](../shared/utils/error-handling.ts), which has to
  work whatever state the app is in, `w3n` missing included.
- Calls are **not awaited**. A logger that made its caller wait on the platform
  log would change the timing of what it observes; failures of the log itself
  are swallowed.
- Code under `shared/libs` (ipc, sqlite-on-3nstorage) is vendored and keeps its
  own `console` calls; in the deno bundle they are dropped (§5).

## 2. The shape of a line

```
17:47:48.431 E [tester-19@privacysafe.xyz] [InboxService] Fail to get message …
```

time · level letter (`E` error, `W` warning, `I` info, `D` debug) · user address
· scope · text. The platform writes the level too, but on a header line of its
own (`Log level: info.`) that a grep over messages never sees; the letter puts
it into the line. `D` exists because the platform has no debug level: such lines
go to it as `info`. The user address is there because one data directory of the
test stand hosts several accounts; the deno component takes it at start, a
window as soon as `mailerid` answers.

One event is one line: line breaks in a message (it may quote a file name or a
subject chosen by a sender) become `⏎`, so nobody can forge a line that looks
like the app's own (audit of 2026-11-26).

The shape is pinned by
[`tests/unit/shared/logger.spec.ts`](../tests/unit/shared/logger.spec.ts).

```sh
grep ' E \[' <log>              # errors only
grep -E ' (E|W) \[' <log>       # errors and warnings
```

Old logs without the letter, and logs of several apps at once, are flattened and
merged by time with the chat app's `scripts/flatten-log.ts`
(`pnpm log:flatten` in that repository).

## 3. Diagnostics switch

`debug()` costs one comparison while diagnostics are off, which is the default.
They are switched on by `allowShowingDevtool` in the launcher's app
configuration - the existing "developer mode" flag - so **no rebuild is needed**:

- the deno component reads the flag once at start
  ([`src-deno/index.ts`](../src-deno/index.ts));
- a window reads it at start ([`desktop/main.ts`](../src/desktop/main.ts),
  [`mobile/main-mobile.ts`](../src/mobile/main-mobile.ts)) and follows its changes
  ([`app.store.ts`](../src/common/store/app.store.ts)), so there switching takes
  effect at once.

## 4. Where to find which lines

| Source | Where it lands |
|---|---|
| Deno component and windows (`makeLogger`) | one file of the app, `<data-dir>/util/logs/<date>.inbox.app.privacysafe.io.log.txt`, in time order |
| Platform core | `<data-dir>/util/logs/<date>.log.txt` |

**No relay of window lines.** The chat app relays its windows' lines through its
background component on the test stand, to get them into one stream. This app
does not need that: every component has `logToPlatform` in
[`manifest.json`](../manifest.json), so its windows' lines already land in the
same file as the deno component's. The contacts app tried a relay and took it
out after a live run showed each window line written twice.

## 5. Builds

- **Deno bundle.** `pnpm build:deno` makes a production bundle with no console at
  all (esbuild `drop: ['console']`), whose first lines also turn `console.*` into
  no-ops for the whole process, the platform's code included. The reason is in
  [`build-deno.js`](../build-deno.js): a platform that does not read the
  component's stdout blocks it after ~64 KB of output.
  [`bundle-deno-code.sh`](../bundle-deno-code.sh) does the same when it builds
  with plain esbuild. `pnpm build:deno:dev` keeps the console.
- **GUI bundle.** `console.log` is marked pure in
  [`vite.config.ts`](../vite.config.ts) and tree-shaken out of the production
  build; another reason not to log through the console.
