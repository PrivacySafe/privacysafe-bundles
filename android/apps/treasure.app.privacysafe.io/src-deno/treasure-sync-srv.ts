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
import { checkSyncFsState } from './utils/check-sync-fs-state.ts';
import { checkServerConnection } from './utils/check-server-connection.ts';
import type { TreasureFileSrv } from '@deno/srv.types.ts';
import type { TreasureEvent } from '../shared/@types';
import { makeLogger } from '../shared/logger.ts';
import { type ConnectivityMonitor, makeConnectivityMonitor } from '../shared/utils/connectivity.ts';

const log = makeLogger('SyncSrv');

/**
 * Runs a check of the synced files once the storage server, having been
 * reported out of reach, is back: what changed on the server meanwhile came
 * through no event, and is learned only by asking. Answers with the monitor,
 * for the tests to stop it.
 *
 * The first check is not made here: initial() of the service makes it, and a
 * second one running beside it would upload twice and merge conflicts twice.
 *
 * One more check may come before the return from a platform older than core
 * 0.54.3: there the device coming online is all that is told about a socket
 * that is not restarted, and it is worth a try at once.
 *
 * When the network comes back, the storage server is asked at once rather
 * than left to the platform's storage socket, which retries every 15s only.
 * With the inbox socket back first, the window said "server unavailable" for
 * all that time; the answer of the server ends it, for the window as well
 * (through the server:reachability event) as for the check of the files.
 */
export async function treasureSyncSrv({
  fs,
  fileSrv,
  emitEvent,
}: {
  fs: web3n.files.WritableFS;
  fileSrv: TreasureFileSrv;
  emitEvent: (event: TreasureEvent) => void;
}): Promise<ConnectivityMonitor> {
  const monitor = makeConnectivityMonitor({
    ownService: 'storage',
    onError: err => log.error('🔥 CONNECTIVITY WATCHING ERROR. ', err),
  });

  let isAsking = false;
  const askServer = async (): Promise<void> => {
    if (isAsking) {
      return;
    }
    isAsking = true;
    try {
      // No answer is told to the window by checkServerConnection itself, and
      // tells the monitor nothing it does not know: the server is down.
      if (await checkServerConnection(fs, { emitEvent })) {
        monitor.reportServerReachability(true);
      }
    } finally {
      isAsking = false;
    }
  };

  let wasBroken = false;
  monitor.watch((now, prev) => {
    if (now.server === 'down') {
      wasBroken = true;
      if ((now.network === 'up') && (prev.network !== 'up')) {
        void askServer();
      }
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
    checkSyncFsState({ fs, fileSrv, emitEvent })
      .catch(err => log.error('🔥 Error while checking the synced files after a reconnection. ', err));
  });

  return monitor;
}
