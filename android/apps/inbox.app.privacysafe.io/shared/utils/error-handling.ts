/*
 Copyright (C) 2024 3NSoft Inc.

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

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * The last-resort handlers of errors nobody caught. They log through `w3n.log`
 * directly, not through the logger (shared/utils/logger.ts): they have to work
 * whatever state the app is in, w3n missing included - see doc/logging.md.
 */

/**
 * An Error turned into a plain object, so that its message and stack survive
 * the trip through the platform log, and anything that cannot be serialized
 * turned into a string, so that it does not break the log call.
 */
function sanitizeForLogging(err: unknown): unknown {
  if (err instanceof Error) {
    const errorObj: Record<string, unknown> = {
      name: err.name,
      message: err.message,
      stack: err.stack,
    };
    for (const key of Object.keys(err)) {
      errorObj[key] = (err as unknown as Record<string, unknown>)[key];
    }
    return errorObj;
  }
  if (typeof err === 'object' && err !== null) {
    try {
      JSON.stringify(err);
      return err;
    } catch {
      return String(err);
    }
  }
  return err;
}

function reportToPlatform(msg: string, details: unknown): void {
  if (typeof w3n !== 'undefined' && typeof w3n?.log === 'function') {
    w3n.log('error', msg, details).catch(logErr => {
      console.error(`Failed to log via w3n.log: ${msg}`, logErr, details);
    });
  } else {
    console.error(msg, details);
  }
}

export function setupGlobalReportingOfUnhandledErrors(
  skipDefaultHandling = false,
): void {
  self.onunhandledrejection = ev => {
    try {
      if (skipDefaultHandling && typeof ev?.preventDefault === 'function') {
        ev.preventDefault();
      }
      reportToPlatform(`Captured unhandled promise rejection/error event`, sanitizeForLogging(ev?.reason));
    } catch (err) {
      console.error('Error inside onunhandledrejection handler:', err, 'Original event:', ev);
    }
  };

  self.onerror = (ev, _source, _lineno, _colno, error) => {
    try {
      if (typeof ev === 'string' && !error) {
        reportToPlatform(`Captured unhandled error event (string value)`, ev);
        return;
      }
      if (skipDefaultHandling && typeof (ev as any)?.preventDefault === 'function') {
        (ev as any).preventDefault();
      }
      const rawError = error ?? (typeof ev === 'object' ? (ev as any)?.error ?? ev : ev);
      reportToPlatform(`Captured unhandled error event`, sanitizeForLogging(rawError));
    } catch (err) {
      console.error('Error inside onerror handler:', err, 'Original event:', ev);
    }
  };
}
