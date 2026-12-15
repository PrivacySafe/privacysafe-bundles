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
// The service's own probe of the user's mail server, for the status line of
// the window (see shared/utils/connectivity.ts).
//
// Not inbox.listMsgs, though the catch-up scan makes that request anyway: the
// platform swallows a failure to connect there and answers from its local
// index, so neither its success nor its failure says anything about the
// server. A pre-flight to the user's own address does reach the server - the
// same one the sync phantoms are delivered to - and fails with a `connect`
// exception when it cannot.
import { makeLogger } from '../../shared/utils/logger.ts';
import type { InboxEmit } from '../services/inbox-service/events.ts';
import { type ConnectivityMonitor, makeConnectivityMonitor } from '../../shared/utils/connectivity.ts';

const log = makeLogger('ServerReachability');

/**
 * How long the probe may take before the server counts as unreachable, rather
 * than holding the status for the platform's own network timeouts.
 *
 * Long enough to outlast one DNS resolver that does not answer: the pre-flight
 * looks the address up anew every time, on Android only over DNS-over-HTTPS,
 * and the platform gives each resolver 10s before it tries the next one. With
 * 10s here a silent first resolver used up the whole probe, and the status
 * line said "server unreachable" until the next ping of the socket.
 */
export const SERVER_PROBE_TIMEOUT_MS = 25000;

/** How often the probe is repeated while the server stays out of reach. */
export const SERVER_REPROBE_INTERVAL_MS = 60000;

/** Rejects like a failure to connect once timeoutMs passes. */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const exc: web3n.ConnectException = {
        runtimeException: true,
        type: 'connect',
        connectType: 'timeout',
      };
      reject(exc);
    }, timeoutMs);
  });
  // The request itself cannot be cancelled; its late outcome is dropped.
  promise.catch(() => undefined);
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Asks the server once, and reports the outcome as a server/reachability event.
 * Resolves to true when the server answered, false when it could not be
 * reached, and undefined when the probe failed for another reason - which says
 * nothing about the server and is not reported.
 */
export async function probeServerReachability(
  ownAddr: string,
  emit: InboxEmit,
  timeoutMs = SERVER_PROBE_TIMEOUT_MS,
): Promise<boolean | undefined> {
  const delivery = w3n.mail?.delivery;
  if (!delivery) {
    return undefined;
  }
  try {
    await withTimeout(delivery.preFlight(ownAddr), timeoutMs);
    emit({ entity: 'server', event: 'reachability', reachable: true });
    return true;
  } catch (err) {
    if ((err as web3n.ConnectException)?.type === 'connect') {
      emit({ entity: 'server', event: 'reachability', reachable: false });
      return false;
    }
    log.error('The probe of the server failed for a reason other than the connection', err);
    return undefined;
  }
}

/**
 * Probes the server now, and again every SERVER_REPROBE_INTERVAL_MS for as long
 * as it cannot be reached. Once it answers, the platform's inbox socket is what
 * tells the window about it.
 */
export function watchServerReachability(
  ownAddr: string,
  emit: InboxEmit,
  intervalMs = SERVER_REPROBE_INTERVAL_MS,
): void {
  const run = async (): Promise<void> => {
    const reachable = await probeServerReachability(ownAddr, emit);
    if (reachable === false) {
      setTimeout(run, intervalMs);
    }
  };
  void run();
}

/**
 * Probes the server at once when the network comes back while the server
 * counts as out of reach, rather than leaving it to the platform's inbox
 * socket, which retries every 15s only, or to the reprobe of
 * watchServerReachability, every 60s. With the storage socket back first, the
 * window said "server unavailable" for all that time; the probe's
 * server/reachability event ends it. Answers with the monitor, for the tests
 * to stop it.
 */
export function probeServerWhenNetworkIsBack(ownAddr: string, emit: InboxEmit): ConnectivityMonitor {
  const monitor = makeConnectivityMonitor({
    ownService: 'inbox',
    onError: err => log.error('Error while watching the connectivity', err),
  });
  let isProbing = false;

  monitor.watch((now, prev) => {
    if ((now.server !== 'down') || (now.network !== 'up') || (prev.network === 'up') || isProbing) {
      return;
    }
    isProbing = true;
    probeServerReachability(ownAddr, emit)
      .then(reachable => {
        if (reachable) {
          monitor.reportServerReachability(true);
        }
      })
      .finally(() => {
        isProbing = false;
      });
  });

  return monitor;
}
