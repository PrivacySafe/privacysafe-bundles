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
// Which changes of the connection status are told to the user, and shown.
//
// When the network comes back, the platform's two sockets reconnect each on
// its own schedule. If the storage one is back first, the status passes
// through 'server-unreachable' - the network is there, the mail server not yet -
// and the user used to get "The server is unavailable" and, a moment later,
// "You are online". Each socket retries every 15s, so that in-between state
// may last up to that long, and it is not news: it is held back for a while,
// and dropped if the server answers meanwhile.
//
// The status line holds it back too (makeShownStatus): even with the server
// asked at once when the network is back, its answer takes a few seconds, and
// the line used to say "server unavailable" for them on the way from offline
// to online.
import type { ConnectivityStatus } from '../../../types/app.types.ts';

/** One retry period of the platform's socket (15s), and some margin. */
export const RECONNECT_GRACE_MS = 20000;

export interface ConnectivityAnnouncer {
  /** Takes in the status, as the status line shows it. */
  onStatus(status: ConnectivityStatus, isSettled: boolean): void;
  /** Drops a held-back notice; for when the window goes away. */
  stop(): void;
}

export function makeConnectivityAnnouncer(
  announce: (status: ConnectivityStatus) => void,
  graceMs = RECONNECT_GRACE_MS,
): ConnectivityAnnouncer {
  /** What the user was last told, or the first real reading. */
  let told: ConnectivityStatus | undefined;
  let held: ReturnType<typeof setTimeout> | undefined;

  function dropHeld(): void {
    if (held !== undefined) {
      clearTimeout(held);
      held = undefined;
    }
  }

  function tell(status: ConnectivityStatus): void {
    told = status;
    announce(status);
  }

  return {
    onStatus(status, isSettled) {
      // The first reading replacing the initial guess is not news to the user.
      if (!isSettled) {
        return;
      }
      if (told === undefined) {
        told = status;
        return;
      }
      dropHeld();
      // Back to what the user was told last: nothing to say.
      if (status === told) {
        return;
      }
      if ((status === 'server-unreachable') && (told === 'offline')) {
        held = setTimeout(() => {
          held = undefined;
          tell(status);
        }, graceMs);
        return;
      }
      tell(status);
    },
    stop: dropHeld,
  };
}

export interface ShownStatus {
  /** Takes in the status as the monitor has it. */
  onStatus(status: ConnectivityStatus, isSettled: boolean): void;
  /** Drops a held-back status; for when the window goes away. */
  stop(): void;
}

/**
 * The status the line shows: the monitor's, except 'server-unreachable'
 * straight after a real 'offline', which is shown only once it has lasted
 * graceMs, and not at all if the server answers meanwhile.
 *
 * The initial guess and the first real reading are shown as they are: the
 * first reading at once, so that it is never held behind a guess.
 */
export function makeShownStatus(
  show: (status: ConnectivityStatus) => void,
  graceMs = RECONNECT_GRACE_MS,
): ShownStatus {
  let shown: ConnectivityStatus | undefined;
  /** What is shown came from a settled reading, not from the guess. */
  let isShownReal = false;
  let held: ReturnType<typeof setTimeout> | undefined;

  function dropHeld(): void {
    if (held !== undefined) {
      clearTimeout(held);
      held = undefined;
    }
  }

  function showNow(status: ConnectivityStatus, isReal: boolean): void {
    dropHeld();
    isShownReal = isReal;
    if (status !== shown) {
      shown = status;
      show(status);
    }
  }

  return {
    onStatus(status, isSettled) {
      if (!isSettled || !isShownReal) {
        showNow(status, isSettled);
        return;
      }
      if ((status === 'server-unreachable') && (shown === 'offline')) {
        if (held === undefined) {
          held = setTimeout(() => {
            held = undefined;
            showNow(status, true);
          }, graceMs);
        }
        return;
      }
      showNow(status, true);
    },
    stop: dropHeld,
  };
}
