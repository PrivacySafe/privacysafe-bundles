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
import {
  askServerWhenNetworkIsBack,
  stopStorageMonitor,
  waitForOnline,
  watchStorageReconnection,
  withTimeout,
} from '@deno/utils/storage-connection.ts';
import { installFakeW3n } from '../../helpers/fake-w3n.ts';

const TIMEOUT_MS = 60000;

/**
 * An event of a socket as the platform reports it since core 0.54.3: isOnline
 * only repeats the type of the event.
 */
function wsEvent(service: 'storage' | 'inbox', type: 'connected' | 'ping' | 'disconnected') {
  return { isOnline: (type !== 'disconnected'), wsEvent: { service, type } };
}

/** An event of the storage socket as older platforms reported it. */
function oldStorageWsEvent(type: 'heartbeat' | 'heartbeat-skip' | 'disconnected', isOnline = true) {
  return { isOnline, wsEvent: { service: 'storage' as const, type } } as unknown as
    web3n.connectivity.ConnectivityEvent;
}

let w3n: ReturnType<typeof installFakeW3n>;

beforeEach(() => {
  w3n = installFakeW3n();
  vi.useFakeTimers();
});

afterEach(() => {
  stopStorageMonitor();
  vi.useRealTimers();
  w3n.uninstall();
  vi.restoreAllMocks();
});

describe('waitForOnline', () => {

  it('resolves as soon as the storage socket shows the server answering', async () => {
    let isResolved = false;
    const wait = waitForOnline({ timeoutMs: TIMEOUT_MS }).then(() => {
      isResolved = true;
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(isResolved).toBe(false);

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    await wait;

    expect(isResolved).toBe(true);
  });

  // Since core 0.54.3 isOnline of an event repeats its type, so a ping of the
  // mail server says "online" with the storage server still away.
  it('keeps waiting on events of the inbox socket', async () => {
    let isResolved = false;
    void waitForOnline({ timeoutMs: TIMEOUT_MS }).then(() => {
      isResolved = true;
    });

    await vi.advanceTimersByTimeAsync(0);
    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    w3n.emitConnectivity(wsEvent('inbox', 'connected'));
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);

    expect(isResolved).toBe(false);
  });

  it('keeps waiting while the storage socket stays broken', async () => {
    let isResolved = false;
    void waitForOnline({ timeoutMs: TIMEOUT_MS }).then(() => {
      isResolved = true;
    });

    await vi.advanceTimersByTimeAsync(0);
    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);

    expect(isResolved).toBe(false);
  });

  // The cap on the wait is the whole point: an unbounded wait is the failure
  // mode being avoided here, so no signal at all must still end the wait.
  it('gives up on the timeout when no event arrives', async () => {
    let isResolved = false;
    const wait = waitForOnline({ timeoutMs: TIMEOUT_MS }).then(() => {
      isResolved = true;
    });

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    await wait;

    expect(isResolved).toBe(true);
  });

  // The caller needs to tell "still offline" from "online, and the storage is
  // still refusing to work" - only the second is worth telling the user about.
  it('reports that the server was seen answering', async () => {
    const wait = waitForOnline({ timeoutMs: TIMEOUT_MS });

    await vi.advanceTimersByTimeAsync(0);
    w3n.emitConnectivity(wsEvent('storage', 'connected'));

    expect(await wait).toBe(true);
  });

  it('reports a timeout as not seen answering', async () => {
    const wait = waitForOnline({ timeoutMs: TIMEOUT_MS });

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

    expect(await wait).toBe(false);
  });

  // Older platforms tell the device's network in ticks without a socket event,
  // and that is all they tell about a socket they do not restart.
  it('takes a tick of an older platform saying online for a sign', async () => {
    const wait = waitForOnline({ timeoutMs: TIMEOUT_MS });

    await vi.advanceTimersByTimeAsync(0);
    w3n.emitConnectivity({ isOnline: false });
    w3n.emitConnectivity({ isOnline: true });

    expect(await wait).toBe(true);
  });

  it('reports offline ticks as not seen answering', async () => {
    const wait = waitForOnline({ timeoutMs: TIMEOUT_MS });

    await vi.advanceTimersByTimeAsync(0);
    w3n.emitConnectivity({ isOnline: false });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

    expect(await wait).toBe(false);
  });

  // One subscription for the process, whatever the number of waits.
  it('does not subscribe to the platform anew for every wait', async () => {
    const first = waitForOnline({ timeoutMs: TIMEOUT_MS });
    const second = waitForOnline({ timeoutMs: TIMEOUT_MS });
    await vi.advanceTimersByTimeAsync(0);
    expect(w3n.connectivityObservers).toHaveLength(1);

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    expect(await first).toBe(true);
    expect(await second).toBe(true);

    void waitForOnline({ timeoutMs: TIMEOUT_MS });
    expect(w3n.connectivityObservers).toHaveLength(1);
  });

  it('ends the wait when the connectivity stream itself fails', async () => {
    const wait = waitForOnline({ timeoutMs: TIMEOUT_MS });

    await vi.advanceTimersByTimeAsync(0);
    for (const obs of [...w3n.connectivityObservers]) {
      obs.error?.(new Error('watch is broken'));
    }

    expect(await wait).toBe(false);
  });

  it('falls back to plain waiting without the connectivity cap', async () => {
    delete (w3n.w3n as { connectivity?: unknown }).connectivity;
    let isResolved = false;
    const wait = waitForOnline({ timeoutMs: TIMEOUT_MS }).then(() => {
      isResolved = true;
    });

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(isResolved).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await wait;

    expect(isResolved).toBe(true);
  });

});

describe('watchStorageReconnection', () => {

  it('does not act on the storage link merely being alive', () => {
    const onReconnected = vi.fn();
    watchStorageReconnection(onReconnected);

    w3n.emitConnectivity(wsEvent('storage', 'connected'));
    w3n.emitConnectivity(wsEvent('storage', 'ping'));

    expect(onReconnected).not.toHaveBeenCalled();
  });

  it('asks for a sync pass once the storage link is back after a break', () => {
    const onReconnected = vi.fn();
    watchStorageReconnection(onReconnected);

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    expect(onReconnected).not.toHaveBeenCalled();

    w3n.emitConnectivity(wsEvent('storage', 'connected'));
    expect(onReconnected).toHaveBeenCalledOnce();
  });

  // The pass used to start on any event with isOnline: true, and since core
  // 0.54.3 a ping of the mail server is such an event - every 15s, with the
  // storage server still out of reach.
  it('does not take a ping of the inbox socket for the storage link being back', () => {
    const onReconnected = vi.fn();
    watchStorageReconnection(onReconnected);

    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    w3n.emitConnectivity(wsEvent('inbox', 'connected'));

    expect(onReconnected).not.toHaveBeenCalled();
  });

  it('ignores a break of another service', () => {
    const onReconnected = vi.fn();
    watchStorageReconnection(onReconnected);

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    w3n.emitConnectivity(wsEvent('inbox', 'disconnected'));
    w3n.emitConnectivity(wsEvent('inbox', 'connected'));
    w3n.emitConnectivity(wsEvent('storage', 'ping'));

    expect(onReconnected).not.toHaveBeenCalled();
  });

  // 'disconnected' comes again for every failed attempt to reconnect, and may
  // come twice for one break.
  it('asks for one pass per break, however many times the break is reported', () => {
    const onReconnected = vi.fn();
    watchStorageReconnection(onReconnected);

    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    w3n.emitConnectivity(wsEvent('storage', 'connected'));
    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    w3n.emitConnectivity(wsEvent('storage', 'ping'));

    expect(onReconnected).toHaveBeenCalledOnce();
  });

  it('acts again on a second break', () => {
    const onReconnected = vi.fn();
    watchStorageReconnection(onReconnected);

    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    w3n.emitConnectivity(wsEvent('storage', 'connected'));
    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    w3n.emitConnectivity(wsEvent('storage', 'connected'));

    expect(onReconnected).toHaveBeenCalledTimes(2);
  });

  // A connection that hangs sends neither pings nor a break on the platforms
  // before core 0.54.3.
  it('counts a socket gone silent as a break', () => {
    const onReconnected = vi.fn();
    watchStorageReconnection(onReconnected);

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    vi.advanceTimersByTime(45000);
    expect(onReconnected).not.toHaveBeenCalled();

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    expect(onReconnected).toHaveBeenCalledOnce();
  });

  describe('on an older platform', () => {

    it('counts a skipped heartbeat as a break, and a heartbeat as the return', () => {
      const onReconnected = vi.fn();
      watchStorageReconnection(onReconnected);

      w3n.emitConnectivity(oldStorageWsEvent('heartbeat-skip'));
      w3n.emitConnectivity(oldStorageWsEvent('heartbeat'));

      expect(onReconnected).toHaveBeenCalledOnce();
    });

    // A break is reported together with isOnline, and a graceful close of the
    // socket happens with the network perfectly alive - so the very event that
    // reports the break must not be read as the link being back.
    it('does not treat the breaking event itself as a reconnection', () => {
      const onReconnected = vi.fn();
      watchStorageReconnection(onReconnected);

      w3n.emitConnectivity(oldStorageWsEvent('disconnected', true));

      expect(onReconnected).not.toHaveBeenCalled();
    });

    // Such a platform may never restart the socket: the device being online
    // again is the only sign there will be.
    it('asks for a pass when the device is online again after a break', () => {
      const onReconnected = vi.fn();
      watchStorageReconnection(onReconnected);

      w3n.emitConnectivity(oldStorageWsEvent('disconnected', false));
      w3n.emitConnectivity({ isOnline: false });
      expect(onReconnected).not.toHaveBeenCalled();

      w3n.emitConnectivity({ isOnline: true });
      w3n.emitConnectivity({ isOnline: true });
      expect(onReconnected).toHaveBeenCalledOnce();
    });

    it('asks for one more pass when the socket does come back after that', () => {
      const onReconnected = vi.fn();
      watchStorageReconnection(onReconnected);

      w3n.emitConnectivity(oldStorageWsEvent('disconnected', true));
      w3n.emitConnectivity({ isOnline: true });
      w3n.emitConnectivity(oldStorageWsEvent('heartbeat'));
      w3n.emitConnectivity(oldStorageWsEvent('heartbeat'));

      expect(onReconnected).toHaveBeenCalledTimes(2);
    });

    it('does not act on ticks alone', () => {
      const onReconnected = vi.fn();
      watchStorageReconnection(onReconnected);

      w3n.emitConnectivity({ isOnline: false });
      w3n.emitConnectivity({ isOnline: true });

      expect(onReconnected).not.toHaveBeenCalled();
    });

  });

  it('answers with an unsubscribe', () => {
    const onReconnected = vi.fn();
    const unsubscribe = watchStorageReconnection(onReconnected);

    unsubscribe();
    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    w3n.emitConnectivity(wsEvent('storage', 'connected'));

    expect(onReconnected).not.toHaveBeenCalled();
  });

  it('is a no-op without the connectivity cap', () => {
    delete (w3n.w3n as { connectivity?: unknown }).connectivity;

    const unsubscribe = watchStorageReconnection(vi.fn());

    expect(() => unsubscribe()).not.toThrow();
  });

});

describe('askServerWhenNetworkIsBack', () => {

  /** The WiFi went off: both sockets broke, nothing proves the network. */
  function goOffline() {
    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    w3n.emitConnectivity(wsEvent('storage', 'disconnected'));
    w3n.emitConnectivity(wsEvent('inbox', 'disconnected'));
  }

  // The WiFi turned back on, and the inbox socket came back before the storage
  // one, which retries every 15s only.
  it('asks the server at once, and its answer ends the break', async () => {
    const ask = vi.fn(async () => true);
    const onReconnected = vi.fn();
    watchStorageReconnection(onReconnected);
    askServerWhenNetworkIsBack(ask);
    goOffline();
    expect(ask).not.toHaveBeenCalled();

    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    await vi.advanceTimersByTimeAsync(0);

    expect(ask).toHaveBeenCalledTimes(1);
    expect(onReconnected).toHaveBeenCalledTimes(1);

    // The storage socket coming back later is no new return.
    w3n.emitConnectivity(wsEvent('storage', 'connected'));
    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    expect(onReconnected).toHaveBeenCalledTimes(1);
  });

  it('leaves it to the socket when the server does not answer', async () => {
    const ask = vi.fn(async () => false);
    const onReconnected = vi.fn();
    watchStorageReconnection(onReconnected);
    askServerWhenNetworkIsBack(ask);
    goOffline();

    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    await vi.advanceTimersByTimeAsync(0);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(onReconnected).not.toHaveBeenCalled();

    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    expect(onReconnected).toHaveBeenCalledTimes(1);
  });

  // The first pass of the service asks the server itself.
  it('does not ask at the start, nor while the server answers', async () => {
    const ask = vi.fn(async () => true);
    askServerWhenNetworkIsBack(ask);

    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    w3n.emitConnectivity(wsEvent('storage', 'ping'));
    w3n.emitConnectivity(wsEvent('inbox', 'disconnected'));
    w3n.emitConnectivity(wsEvent('inbox', 'ping'));
    await vi.advanceTimersByTimeAsync(0);

    expect(ask).not.toHaveBeenCalled();
  });

});

describe('withTimeout', () => {

  it('settles as the request does when it answers in time', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000)).resolves.toBe(42);
    await expect(withTimeout(Promise.reject(new Error('boom')), 1000)).rejects.toThrow('boom');
  });

  // Typed as `connect` so that every caller reads it as "the server cannot be
  // reached", which is what a request that does not answer in time means.
  it('rejects as a connect failure once the time is up', async () => {
    const pending = withTimeout(new Promise(() => undefined), 1000);
    const assertion = expect(pending).rejects.toMatchObject({ type: 'connect', timeout: true });

    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  // The request goes on in the background, and its late failure must not
  // surface as an unhandled rejection.
  it('swallows a late failure of the request', async () => {
    let fail!: (err: unknown) => void;
    const request = new Promise((_, reject) => {
      fail = reject;
    });
    const pending = withTimeout(request, 1000);
    const assertion = expect(pending).rejects.toMatchObject({ timeout: true });

    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
    fail(new Error('late'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('leaves no timer behind when the request answers', async () => {
    await withTimeout(Promise.resolve(1), 1000);
    expect(vi.getTimerCount()).toBe(0);
  });

});
