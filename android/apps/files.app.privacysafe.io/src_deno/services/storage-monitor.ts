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
// The one connectivity monitor of the service process, shared by the sync and
// the favorites services. The monitor (shared/utils/connectivity.ts) is the
// only code that talks to w3n.connectivity.
import { type ConnectivityMonitor, makeConnectivityMonitor } from '../../shared/utils/connectivity.ts';
import { makeLogger } from '../../shared/utils/logger.ts';

const log = makeLogger('Connectivity');

let monitor: ConnectivityMonitor | undefined;

export function storageMonitor(): ConnectivityMonitor {
  if (!monitor) {
    monitor = makeConnectivityMonitor({
      ownService: 'storage',
      onError: err => log.error('Error while watching the connectivity', err),
    });
  }
  return monitor;
}

/** For the tests: the next storageMonitor() makes a new one. */
export function stopStorageMonitor(): void {
  monitor?.stop();
  monitor = undefined;
}
