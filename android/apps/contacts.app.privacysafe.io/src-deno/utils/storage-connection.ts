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
// Everything this service knows about the state of its connection to the
// storage server. Both functions here exist because fs.v.sync.whenConnected()
// cannot be relied on; waitForOnline below says why.
//
// Neither reads the platform's connectivity events itself: that is the job of
// the connectivity monitor (shared-libs/connectivity.ts), one per process.
import { type ConnectivityMonitor, makeConnectivityMonitor } from '../../shared-libs/connectivity.ts';
import { makeLogger } from '../../shared-libs/logger.ts';

const log = makeLogger('StorageConnection');

let monitor: ConnectivityMonitor | undefined;

/** The monitor of this process, made at the first need of it. */
function storageMonitor(): ConnectivityMonitor {
  monitor ??= makeConnectivityMonitor({
    ownService: 'storage',
    onError: err => log.error('Error while watching the connectivity of the storage service', err),
  });
  return monitor;
}

/** Ends the monitor of this process. For the tests, which start each from nothing. */
export function stopStorageMonitor(): void {
  monitor?.stop();
  monitor = undefined;
}

/**
 * Cap on one request to the storage server that the app waits on: status() of
 * a synced path. Without the network such a request fails at once, on DNS. With
 * the network up and the SERVER out of reach it waits for the platform's own
 * timeouts - DNS TXT, then the DoH fallbacks, then HTTP - which run to tens of
 * seconds. Startup awaited two of them before exposing its ipc, and the windows
 * gave up on connecting in the meantime: the app looked dead while every
 * contact was right there on the disk.
 */
export const SERVER_REQUEST_TIMEOUT_MS = 10000;

/**
 * The exception withTimeout rejects with. Typed as a `connect` failure on
 * purpose: every caller already reads that as "the server cannot be reached",
 * which is exactly what a request that does not answer in time means.
 */
export interface ServerTimeoutException extends web3n.ConnectException {
  timeout: true;
}

/**
 * Settles as the given promise does, or rejects with a ServerTimeoutException
 * once timeoutMs passes. The request itself is not cancelled - the platform
 * offers no way to - and is left to finish in the background; its late result
 * or failure is swallowed here.
 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const exc: ServerTimeoutException = {
        runtimeException: true,
        type: 'connect',
        connectType: 'timeout',
        timeout: true,
      };
      reject(exc);
    }, timeoutMs);
  });
  promise.catch(() => undefined);
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Resolves at the next sign that the storage server answers, or after
 * timeoutMs - whichever comes first.
 *
 * Why not fs.v.sync.whenConnected(): that awaits a ONE-SHOT latch inside the
 * storage session. The latch is cleared when the event socket reports
 * 'disconnected', and with core 0.53 the socket was restarted only for connect
 * and websocket errors - a graceful close (code 1000) completed its stream
 * instead, and was never restarted, so whenConnected() then never resolved
 * again for the whole life of the process. Seen for real in the live test of
 * 2026-08-22: the network came back and the upload hold was never lifted.
 *
 * The sign is an event of the storage socket itself - its ping comes every
 * 15s - so this wait cannot outlive the connection coming back. Not isOnline
 * of the events: since core 0.54.3 it only repeats the type of each event, and
 * a ping of the MAIL server would end the wait with the storage still away.
 * The timeout covers the connectivity cap being absent, or its events never
 * arriving.
 *
 * @return whether there was such a sign. False means the wait ended on its
 * timeout, which the caller needs in order to tell "still offline" from
 * "online, and the storage still refuses to work".
 */
export function waitForOnline({ timeoutMs }: { timeoutMs: number }): Promise<boolean> {
  return storageMonitor().nextServerUp(timeoutMs);
}

/**
 * Calls onReconnected once the storage server, having been reported out of
 * reach, is back. Answers with an unsubscribe.
 *
 * TEMPORARY FALLBACK, and deliberately not a poll of the server. The right
 * mechanism is fs.watchTree, whose remote-change events come from the storage
 * event socket. While that socket is broken those events do not come, and what
 * changed on the server meanwhile is learned only by asking - so the break and
 * the return have to be noticed. Both are EVENTS of the very platform code that
 * runs the socket, rather than something guessed at by a timer.
 *
 * Called once per return. One more call may come before it from a platform
 * older than core 0.54.3: there the device coming online is all that is told
 * about a socket that is not restarted, and it is worth a try at once.
 *
 * Delete this function, and its call site, once every platform in use restarts
 * the socket on its own and reports it; fs.watchTree is then sufficient again.
 */
export function watchStorageReconnection(onReconnected: () => void): () => void {
  let wasBroken = false;

  return storageMonitor().watch((now, prev) => {
    if (now.server === 'down') {
      wasBroken = true;
      return;
    }
    if (!wasBroken || (now.server === prev.server)) {
      return;
    }
    // 'up' ends the break. 'unknown' after 'down' is the older platform's
    // "the device is online again", and the break is still to be ended.
    if (now.server === 'up') {
      wasBroken = false;
    }
    onReconnected();
  });
}

/**
 * Asks the storage server at once when the network comes back while the
 * server counts as out of reach, rather than leaving it to the platform's
 * storage socket, which retries every 15s only. With the inbox socket back
 * first, the window said "server unavailable" for all that time.
 *
 * `ask` makes the request and resolves to whether the server answered; it is
 * also what tells the window, through its server:reachability event. An
 * answer ends the break here as well, and so starts the pass of
 * watchStorageReconnection without waiting for the socket. Answers with an
 * unsubscribe.
 */
export function askServerWhenNetworkIsBack(ask: () => Promise<boolean>): () => void {
  let isAsking = false;

  return storageMonitor().watch((now, prev) => {
    if ((now.server !== 'down') || (now.network !== 'up') || (prev.network === 'up') || isAsking) {
      return;
    }
    isAsking = true;
    ask()
      .then(isAnswered => {
        if (isAnswered) {
          storageMonitor().reportServerReachability(true);
        }
      })
      .catch(err => log.error('Failed to ask the storage server after the network came back', err))
      .finally(() => {
        isAsking = false;
      });
  });
}
