# Logging

How the app logs, where the lines end up, and how to read them. The scheme is
the one of the chat, contacts and treasure apps, so logs of all of them have one
shape and can be grepped and merged together.

## 1. One logger for every part of the app

[`shared/utils/logger.ts`](../shared/utils/logger.ts) is shared by the Deno
service, the main window and the file pickers:

```ts
import { makeLogger } from '@shared/utils/logger';                 // GUI, pickers
import { makeLogger } from '../shared/utils/logger.ts';            // Deno, shared/ (relative path)

const log = makeLogger('StorageService');

log.debug('per-event detail');      // silent unless diagnostics are on
log.info('…');
log.warn('…', err);
log.error('…', err);
```

- **Use `makeLogger`, never `w3n.log` or `console` directly.** Only lines that go
  through the logger get the common shape. Direct `w3n.log` is left in two
  places, each for a reason: the logger's own `emit()`, and the last-resort
  handler [`error-handling.ts`](../shared/utils/error-handling.ts), which has to
  work whatever state the app is in. The vendored IPC code in
  [`shared/utils/ipc/`](../shared/utils/ipc/) is not touched.
- Calls are **not awaited**. A logger that made its caller wait on the platform
  log would change the timing of what it observes; failures of the log itself
  are swallowed. Where a line must get out before the component closes (a failed
  start of the Deno service), the caller sleeps a little after it.
- Code in `shared/`, used by both the Deno service and the GUI, imports the
  logger by a relative path: the `@shared` alias exists only in vite.

## 2. The shape of a line

```
17:47:48.431 E [tester-19@privacysafe.xyz] [StorageService] 🔥 Error in a startup of the storage service component.
```

time · level letter (`E` error, `W` warning, `I` info, `D` debug) · user address
· scope · text. The platform writes the level too, but on a header line of its
own (`Log level: info.`) that a grep over messages never sees; the letter puts
it into the line. `D` exists because the platform has no debug level: such lines
go to it as `info`.

The user address is there because one data directory of the test stand hosts
several accounts. The Deno service takes it before its first line (bounded by
2 s, see [`src_deno/index.ts`](../src_deno/index.ts)); the main window as soon as
`mailerid` answers. The pickers have no `mailerid` capability and log without
the address.

Names and paths in messages come from other devices and apps, so line breaks and
other control characters in a message are written as escapes (`oneLine()`): one
call, one line, no forged lines (security audit 2026-11).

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

- the Deno service reads the flag once at start
  ([`src_deno/index.ts`](../src_deno/index.ts));
- the main window reads it at start ([`src/main.ts`](../src/main.ts)) and
  follows its changes ([`src/store/app.store.ts`](../src/store/app.store.ts));
- a picker reads it at start
  ([`bootstrap.ts`](../src-file-picker/common/bootstrap.ts)) and follows its
  changes ([`useInitSetup.ts`](../src-file-picker/common/composables/useInitSetup.ts)).

In the windows switching takes effect at once; the Deno service needs a restart.

## 4. Where to find which lines

| Source | Where it lands |
|---|---|
| Deno service, main window, pickers (`makeLogger`) | one file of the app, `<data-dir>/util/logs/<UTC date>.files.app.privacysafe.io.log.txt`, in time order |
| Platform core | `<data-dir>/util/logs/<date>.log.txt` |

**No relay of window lines.** The chat app relays its windows' lines through
its background component on the test stand, to get them into one stream. This
app does not need that: every component has `logToPlatform` (see
[`manifest.json`](../manifest.json)), and the windows' lines already land in the
same file as the Deno service's. The contacts app tried a relay and took it out
after a live run showed each window line written twice.

## 5. Builds

- **Deno bundle.** `pnpm build:deno` makes a production bundle with no console at
  all (`esbuild --drop:console`), whose first lines also turn `console.*` into
  no-ops for the whole process, the platform's code included. The reason is in
  [`bundle-deno-code.sh`](../bundle-deno-code.sh): a platform that does not read
  the component's stdout blocks it after ~64 KB of output.
  `pnpm build:deno:dev` keeps the console.
- **GUI bundle.** `console.log` is marked pure in
  [`vite.config.ts`](../vite.config.ts) and tree-shaken out of the production
  build; another reason not to log through the console.
