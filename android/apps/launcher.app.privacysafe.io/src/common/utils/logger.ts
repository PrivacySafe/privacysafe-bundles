/*
 Copyright (C) 2026 3NSoft Inc.

 This program is free software: you can redistribute it and/or modify it under
 the terms of the GNU General Public License as published by the Free Software
 Foundation, either version 3 of the License, or (at your option) any later
 version.

 This program is distributed in the hope that it will be useful, but
 WITHOUT ANY WARRANTY; without even the implied warranty of
 MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 See the GNU General Public License for more details.

 You should have received a copy of the GNU General Public License along with
 this program. If not, see <http://www.gnu.org/licenses/>.
*/

/**
 * A logger with levels, the same in shape as the one in chat.app.privacysafe.io
 * (shared-libs/logger.ts there), so that one grep works over the logs of both.
 *
 *  - Everything goes through `w3n.log`, never `console`: the platform echoes
 *    `w3n.log` lines into the devtools console anyway, and only what goes
 *    through it ends up in the log files.
 *  - `debug()` costs a comparison when diagnostics are off, and they are off by
 *    default. They are switched on by `allowShowingDevtool` in this app's own
 *    configuration (see system-level-app-config.ts), without rebuilding.
 *  - Calls do not need awaiting, and failures of the platform log itself are
 *    swallowed: logging may not change the timing of, or break, what it observes.
 */

let debugEnabled = false;

export function isDebugLogging(): boolean {
  return debugEnabled;
}

export function setDebugLogging(on: boolean): void {
  debugEnabled = on;
}

/**
 * The user address every log line is prefixed with once known.
 *
 * The platform's log files are per data directory, and a test-stand directory
 * hosts several accounts across sessions: without the address in the line
 * itself, errors cannot be attributed to the account that produced them.
 */
let logUserAddress = '';

export function setLogUserAddress(addr: string): void {
  logUserAddress = addr;
}

/**
 * Starts fetching the user address for log lines. Fire-and-forget: lines logged
 * before the address arrives go without the prefix, and a component with no
 * identity capability (the system map) logs without it forever, never a
 * startup failure.
 */
export function initLogging(): void {
  if (logUserAddress) {
    return;
  }
  try {
    w3n.mailerid
      ?.getUserId?.()
      .then(addr => {
        if (addr && !logUserAddress) {
          logUserAddress = addr;
        }
      })
      .catch(() => {
        // No identity: log lines just stay unprefixed.
      });
  } catch {
    // Same: identity lookup must never break logging or startup.
  }
}

export interface Logger {
  /** Silent unless diagnostics are on. For per-event lines. */
  debug(msg: string, details?: unknown): void;
  info(msg: string, details?: unknown): void;
  warn(msg: string, details?: unknown): void;
  error(msg: string, err?: unknown): void;
}

/** Wall-clock time of the line, `HH:MM:SS.mmm`. */
function timeOfLine(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const ms = String(now.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

/**
 * The level of a line, as one letter right after its time.
 *
 * The platform does write the level of every entry, but on a header line of its
 * own (`Log level: info.`), so grepping the messages never sees it. With the
 * letter in the line itself, `grep ' E \['` gives the errors and
 * `grep -E ' (E|W) \['` errors and warnings, still in time order. 'D' is a
 * debug line: the platform has no such level and gets it as 'info'.
 */
export type LevelMark = 'E' | 'W' | 'I' | 'D';

type PlatformLogType = 'error' | 'info' | 'warning';

const MARK_OF_TYPE: Record<PlatformLogType, LevelMark> = {
  error: 'E',
  warning: 'W',
  info: 'I',
};

/**
 * The line as it goes to the log: `HH:MM:SS.mmm X [user] [Scope] message`.
 * Exported for the specs, which pin the shape that greps over logs rely on.
 */
export function composeLine(mark: LevelMark, scope: string, msg: string): string {
  const userPrefix = logUserAddress ? `[${logUserAddress}] ` : '';
  return `${timeOfLine()} ${mark} ${userPrefix}[${scope}] ${msg}`;
}

function emit(
  type: PlatformLogType,
  scope: string,
  msg: string,
  details?: unknown,
  mark: LevelMark = MARK_OF_TYPE[type],
): void {
  const line = composeLine(mark, scope, msg);
  try {
    w3n.log(type, line, details).catch(() => {
      // Nothing sensible to do about a failing log, and certainly not another log
    });
  } catch {
    // Same: a log that throws synchronously must not break the caller.
  }
}

/**
 * A logger tagging its lines with the given scope, e.g. 'AppsStore'.
 */
export function makeLogger(scope: string): Logger {
  return {
    debug(msg, details) {
      if (debugEnabled) {
        emit('info', scope, msg, details, 'D');
      }
    },
    info(msg, details) {
      emit('info', scope, msg, details);
    },
    warn(msg, details) {
      emit('warning', scope, msg, details);
    },
    error(msg, err) {
      emit('error', scope, msg, err);
    },
  };
}
