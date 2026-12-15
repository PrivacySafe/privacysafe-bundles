/*
Copyright (C) 2024 - 2026 3NSoft Inc.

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
// One state per window, held by the app store and shared by everything in it
// that shows or acts on the connection.
//
// A thin layer over the connectivity monitor (shared-libs/connectivity.ts),
// which alone talks to the platform: this file only turns its snapshots into
// refs, and tells it when the window is hidden. The chat depends on the mail
// server: its databases are in the local file system, and the synchronization
// between devices goes with phantom messages.
import { ref } from 'vue';
import { makeLogger } from '@shared/logger';
import { type ConnectivityMonitor, type Reach, makeConnectivityMonitor } from '@shared/connectivity';
import type { ConnectivityStatus } from '~/app.types.ts';
import { makeShownStatus } from '@main/common/utils/connectivity-announcer';

const log = makeLogger('Connectivity');

/** How the platform names the service this app depends on. */
const OWN_SERVICE = 'inbox';

export function useConnectivityStatus() {
  const connectivityStatus = ref<ConnectivityStatus>('offline');

  /**
   * There has been evidence about the server. Until then the status is shown,
   * but changes of it are not announced: going from the initial guess to the
   * first real reading is not news to the user.
   */
  const isConnectivitySettled = ref(false);

  let monitor: ConnectivityMonitor | undefined;

  // "Server unavailable" on the way from offline to online is held back; see
  // connectivity-announcer.ts.
  const shownStatus = makeShownStatus(status => {
    connectivityStatus.value = status;
  });

  function onVisibilityChange(): void {
    if (document.hidden) {
      monitor?.suspend();
    } else {
      monitor?.resume();
    }
  }

  function startWatching(): ConnectivityMonitor {
    if (monitor) {
      return monitor;
    }

    const started = makeConnectivityMonitor({
      ownService: OWN_SERVICE,
      onError: err => log.error('Error while watching the connectivity', err),
    });
    monitor = started;

    const apply = (): void => {
      const { status, settled } = started.current();
      // Both at once, in this order: a watcher of the two must not see a
      // settled state together with the status that was only a guess.
      shownStatus.onStatus(status, settled);
      isConnectivitySettled.value = settled;
    };
    apply();
    started.watch(apply);

    // A hidden window gets its timers held back - on a phone for as long as
    // the app stays in the background - and the silence of a socket then
    // proves nothing about the server.
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
      onVisibilityChange();
    }

    return started;
  }

  function initialize() {
    startWatching();
  }

  /**
   * Takes in what the background component learned from its own probe of the
   * server. Needed besides the socket events: before any of them has come, and
   * with a socket that went silent, nothing else tells whether the server can
   * be reached.
   */
  function reportServerReachability(reachability: boolean | Reach): void {
    if (reachability === 'unknown') {
      return;
    }
    startWatching().reportServerReachability((reachability === true) || (reachability === 'up'));
  }

  function stopConnectivityCheck() {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    monitor?.stop();
    monitor = undefined;
    shownStatus.stop();
  }

  return {
    connectivityStatus,
    isConnectivitySettled,

    initialize,
    reportServerReachability,
    stopConnectivityCheck,
  };
}
