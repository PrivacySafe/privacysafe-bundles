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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeW3n } from '../../../helpers/fake-w3n.ts';

type Composable = typeof import('@main/common/composables/use-connectivity-status');

function wsEvent(service: 'storage' | 'inbox', type: 'connected' | 'ping' | 'disconnected') {
  return { isOnline: (type !== 'disconnected'), wsEvent: { service, type } };
}

let w3n: ReturnType<typeof installFakeW3n>;
let composable: Composable;
let isHidden: boolean;

function setHidden(hidden: boolean): void {
  isHidden = hidden;
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(async () => {
  w3n = installFakeW3n();
  vi.useFakeTimers();
  isHidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => isHidden);
  // The state is one per window, held by the module: every test gets its own.
  vi.resetModules();
  composable = await import('@main/common/composables/use-connectivity-status');
});

afterEach(() => {
  vi.useRealTimers();
  w3n.uninstall();
  vi.restoreAllMocks();
});

describe('useConnectivityStatus', () => {

  it('starts as offline and not settled, without asking the platform whether it is online', () => {
    const { connectivityStatus, isConnectivitySettled } = composable.useConnectivityStatus();

    expect(connectivityStatus.value).toBe('offline');
    expect(isConnectivitySettled.value).toBe(false);
    expect(w3n.w3n.connectivity.isOnline).not.toHaveBeenCalled();
  });

  it('follows the storage socket, and not the inbox one', () => {
    const { connectivityStatus, isConnectivitySettled } = composable.useConnectivityStatus();

    // The other service answering proves the network, and nothing about the
    // storage server.
    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    expect(connectivityStatus.value).toBe('server-unreachable');
    expect(isConnectivitySettled.value).toBe(false);

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    expect(connectivityStatus.value).toBe('online');
    expect(isConnectivitySettled.value).toBe(true);

    w3n.emitConnectivity(wsEvent('inbox', 'disconnected'));
    expect(connectivityStatus.value).toBe('online');

    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    expect(connectivityStatus.value).toBe('server-unreachable');
  });

  it('is one state for every user of it in the window', () => {
    const first = composable.useConnectivityStatus();
    const second = composable.useConnectivityStatus();

    w3n.emitConnectivity(wsEvent('storage', 'ping'));

    expect(first.connectivityStatus).toBe(second.connectivityStatus);
    expect(w3n.connectivityObservers).toHaveLength(1);
  });

  it('takes in what the service learned from its own request', () => {
    const { connectivityStatus, isConnectivitySettled } = composable.useConnectivityStatus();

    composable.reportServerReachability('unknown');
    expect(isConnectivitySettled.value).toBe(false);

    composable.reportServerReachability('up');
    expect(connectivityStatus.value).toBe('online');

    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    composable.reportServerReachability(true);
    expect(connectivityStatus.value).toBe('online');
    composable.reportServerReachability(false);
    expect(connectivityStatus.value).toBe('offline');
  });

  // The service's request can run out of its time while the socket keeps
  // getting its pings.
  it('does not let a failed request of the service overrule a live socket', () => {
    const { connectivityStatus } = composable.useConnectivityStatus();

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    composable.reportServerReachability('down');

    expect(connectivityStatus.value).toBe('online');
  });

  // The WiFi turned back on: the other socket is back first, and the answer of
  // the server takes a few seconds.
  it('goes from offline straight to online when the network is back', () => {
    const { connectivityStatus } = composable.useConnectivityStatus();
    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    w3n.emitConnectivity(wsEvent('inbox', 'disconnected'));
    expect(connectivityStatus.value).toBe('offline');

    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    vi.advanceTimersByTime(3000);
    expect(connectivityStatus.value).toBe('offline');

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    expect(connectivityStatus.value).toBe('online');
  });

  it('shows the server unavailable once it lasts after the network is back', () => {
    const { connectivityStatus } = composable.useConnectivityStatus();
    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    vi.advanceTimersByTime(19999);
    expect(connectivityStatus.value).toBe('offline');
    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    vi.advanceTimersByTime(1);
    expect(connectivityStatus.value).toBe('server-unreachable');
  });

  it('takes a socket gone silent for the server being out of reach', () => {
    const { connectivityStatus } = composable.useConnectivityStatus();

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    vi.advanceTimersByTime(45000);

    expect(connectivityStatus.value).toBe('offline');
  });

  // Timers of a hidden window are held back, and coming back to the app must
  // not start with a false alarm.
  it('does not count the silence of a hidden window', () => {
    const { connectivityStatus } = composable.useConnectivityStatus();

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    setHidden(true);
    vi.advanceTimersByTime(10 * 60000);
    expect(connectivityStatus.value).toBe('online');

    setHidden(false);
    vi.advanceTimersByTime(44999);
    expect(connectivityStatus.value).toBe('online');
    vi.advanceTimersByTime(1);
    expect(connectivityStatus.value).toBe('offline');
  });

});
