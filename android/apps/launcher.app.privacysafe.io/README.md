# Dashboard/Launcher app

PrivacySafe client side 3NWeb platform bundles this app. Launcher allows user to start, install and update 3NWeb apps in user's 3NWeb system.


## Building

`pnpm` is needed.

To initialize tooling in project's folder, run in terminal:
```bash
pnpm install --frozen-lockfile
```

To compile app, do:
```
pnpm run build
```
this should create an `app` folder. `app` folder together with `manifest.json` constitute complete 3NWeb app built.


## Internals

This app uses Vue 3 framework  with pinia storage.

### Logging

All logging goes through `makeLogger(scope)` from `src/common/utils/logger.ts`, which writes to `w3n.log` only. Do not call `console.*` or `w3n.log` directly. The logger is the same in shape as the one in chat.app.privacysafe.io, so one grep works over the logs of both apps. Every line looks like this:
```
17:47:48.431 E [user@example.com] [AppsStore] Failed to install app …
```
The fields are: time, level letter (`E` error, `W` warning, `I` info, `D` debug), user address, scope, message. The platform has no debug level, so `D` lines go to it as `info`. `debug()` lines are written only while "allow showing devtool" is on in the launcher's settings.
```bash
grep ' E \[' <log>          # errors only
grep -E ' (E|W) \[' <log>   # errors and warnings
```


## License

Code is provided here under GNU General Public License, version 3.
