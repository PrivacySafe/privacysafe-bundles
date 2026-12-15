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
  type ConnectivityMonitor,
  type ConnectivitySnapshot,
  type ConnectivitySource,
  type PlatformConnectivityEvent,
  SOCKET_SILENCE_MS,
  makeConnectivityMonitor,
} from '../../../shared/utils/connectivity.ts';

type Service = 'storage' | 'inbox';

/** An event of a socket in the form of core 0.54.3: isOnline repeats the type. */
function ws(service: Service, type: 'connected' | 'ping' | 'disconnected'): PlatformConnectivityEvent {
  return { isOnline: (type !== 'disconnected'), wsEvent: { service, type } };
}

/** An event of a socket as older platforms sent it: isOnline is the device's network. */
function oldWs(service: Service, type: string, isOnline = true): PlatformConnectivityEvent {
  return { isOnline, wsEvent: { service, type } };
}

function makeSource() {
  const observers: Parameters<ConnectivitySource['watch']>[0][] = [];
  const source: ConnectivitySource = {
    watch: obs => {
      observers.push(obs);
      return () => {
        const i = observers.indexOf(obs);
        if (i >= 0) {
          observers.splice(i, 1);
        }
      };
    },
  };
  return {
    source,
    observers,
    emit: (event: PlatformConnectivityEvent) => [...observers].forEach(obs => obs.next?.(event)),
    fail: (err: unknown) => [...observers].forEach(obs => obs.error?.(err)),
  };
}

let src: ReturnType<typeof makeSource>;
let monitor: ConnectivityMonitor;
let seen: ConnectivitySnapshot[];

function start(ownService: Service = 'storage'): void {
  src = makeSource();
  monitor = makeConnectivityMonitor({ ownService, source: src.source });
  seen = [];
  monitor.watch(now => seen.push(now));
}

const statuses = () => seen.map(s => s.status);

beforeEach(() => {
  vi.useFakeTimers();
  start();
});

afterEach(() => {
  monitor.stop();
  vi.useRealTimers();
});

describe('connectivity monitor: the snapshot', () => {

  it('starts with nothing known, shown as offline and not settled', () => {
    expect(monitor.current()).toEqual({
      server: 'unknown', network: 'unknown', status: 'offline', settled: false,
    });
  });

  it.each(['connected', 'ping'] as const)('reads an own %s as the server answering', type => {
    src.emit(ws('storage', type));
    expect(monitor.current()).toEqual({
      server: 'up', network: 'up', status: 'online', settled: true,
    });
  });

  it('reads an own disconnected as the server out of reach', () => {
    src.emit(ws('storage', 'disconnected'));
    expect(monitor.current()).toEqual({
      server: 'down', network: 'down', status: 'offline', settled: true,
    });
  });

  it('takes the socket named in ownService for its own', () => {
    start('inbox');
    src.emit(ws('storage', 'ping'));
    expect(monitor.current().server).toBe('unknown');
    src.emit(ws('inbox', 'ping'));
    expect(monitor.current().server).toBe('up');
  });

  // The other socket's isOnline: false used to be read as the device having
  // no network, and took the status to offline with the own server answering.
  it('stays online when the other socket breaks', () => {
    src.emit(ws('storage', 'ping'));
    src.emit(ws('inbox', 'disconnected'));
    src.emit(ws('inbox', 'disconnected'));
    expect(monitor.current().status).toBe('online');
    expect(statuses()).toEqual(['online']);
  });

  it('tells the server out of reach from no network by the other socket', () => {
    src.emit(ws('inbox', 'ping'));
    src.emit(ws('storage', 'disconnected'));
    expect(monitor.current()).toEqual({
      server: 'down', network: 'up', status: 'server-unreachable', settled: true,
    });

    src.emit(ws('inbox', 'disconnected'));
    expect(monitor.current()).toEqual({
      server: 'down', network: 'down', status: 'offline', settled: true,
    });
  });

  // The platform repeats 'disconnected' for every failed attempt to reconnect,
  // every 15s, between the pings of the service that works.
  it('does not flicker while the own server stays away and the other answers', () => {
    src.emit(ws('storage', 'ping'));
    for (let i = 0; i < 4; i += 1) {
      src.emit(ws('storage', 'disconnected'));
      src.emit(ws('inbox', 'ping'));
    }
    expect(statuses()).toEqual(['online', 'offline', 'server-unreachable']);
  });

  it('keeps settled once there has been evidence', () => {
    src.emit(oldWs('storage', 'disconnected'));
    src.emit({ isOnline: true });
    expect(monitor.current().server).toBe('unknown');
    expect(monitor.current().settled).toBe(true);
  });

});

describe('connectivity monitor: the listeners', () => {

  it('are called on a change only, with the snapshot before it', () => {
    const listener = vi.fn();
    monitor.watch(listener);

    src.emit(ws('storage', 'connected'));
    src.emit(ws('storage', 'ping'));
    src.emit(ws('storage', 'ping'));
    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0][0].server).toBe('up');
    expect(listener.mock.calls[0][1].server).toBe('unknown');
  });

  // One break may be reported twice.
  it('see one change for two disconnected in a row', () => {
    src.emit(ws('storage', 'ping'));
    src.emit(ws('storage', 'disconnected'));
    src.emit(ws('storage', 'disconnected'));
    expect(statuses()).toEqual(['online', 'offline']);
  });

  it('are not called after their unsubscribe, nor after stop', () => {
    const listener = vi.fn();
    const unsubscribe = monitor.watch(listener);
    unsubscribe();
    src.emit(ws('storage', 'ping'));
    expect(listener).not.toHaveBeenCalled();

    monitor.stop();
    expect(src.observers).toHaveLength(0);
    src.emit(ws('storage', 'disconnected'));
    expect(monitor.current().server).toBe('up');
  });

  it('do not stop each other by throwing', () => {
    const second = vi.fn();
    monitor.watch(() => {
      throw new Error('a listener fails');
    });
    monitor.watch(second);
    src.emit(ws('storage', 'ping'));
    expect(second).toHaveBeenCalledOnce();
  });

});

describe('connectivity monitor: the app\'s own request to the server', () => {

  it('an answer means the server is up', () => {
    monitor.reportServerReachability(true);
    expect(monitor.current()).toEqual({
      server: 'up', network: 'up', status: 'online', settled: true,
    });
  });

  it('no answer means it is down, with nothing heard from the socket', () => {
    monitor.reportServerReachability(false);
    expect(monitor.current().server).toBe('down');
  });

  // Seen on a phone: the request ran out of its own time on a name resolver
  // that did not answer, while the socket kept getting its pings. The status
  // went to "server unavailable" and back once a minute.
  it('no answer does not overrule a socket that is alive', () => {
    src.emit(ws('storage', 'ping'));
    monitor.reportServerReachability(false);
    expect(monitor.current().status).toBe('online');
    expect(statuses()).toEqual(['online']);
  });

  it('no answer counts after the socket broke, and after it went silent', () => {
    src.emit(ws('storage', 'ping'));
    src.emit(ws('storage', 'disconnected'));
    monitor.reportServerReachability(true);
    expect(monitor.current().server).toBe('up');
    monitor.reportServerReachability(false);
    expect(monitor.current().server).toBe('down');

    src.emit(ws('storage', 'ping'));
    vi.advanceTimersByTime(SOCKET_SILENCE_MS);
    monitor.reportServerReachability(true);
    monitor.reportServerReachability(false);
    expect(monitor.current().server).toBe('down');
  });

});

describe('connectivity monitor: silence of a socket', () => {

  it('takes the server for out of reach once the own socket stops talking', () => {
    src.emit(ws('storage', 'ping'));
    vi.advanceTimersByTime(SOCKET_SILENCE_MS - 1);
    expect(monitor.current().server).toBe('up');
    vi.advanceTimersByTime(1);
    expect(monitor.current().server).toBe('down');
  });

  it('is counted from the last event', () => {
    src.emit(ws('storage', 'ping'));
    vi.advanceTimersByTime(SOCKET_SILENCE_MS - 1);
    src.emit(ws('storage', 'ping'));
    vi.advanceTimersByTime(SOCKET_SILENCE_MS - 1);
    expect(monitor.current().server).toBe('up');
  });

  it('is counted from an answer of the server too, once the socket has spoken', () => {
    src.emit(ws('storage', 'ping'));
    vi.advanceTimersByTime(SOCKET_SILENCE_MS - 1);
    monitor.reportServerReachability(true);
    vi.advanceTimersByTime(SOCKET_SILENCE_MS - 1);
    expect(monitor.current().server).toBe('up');
  });

  it('does not start with an answer of the server alone', () => {
    monitor.reportServerReachability(true);
    vi.advanceTimersByTime(SOCKET_SILENCE_MS * 3);
    expect(monitor.current().server).toBe('up');
  });

  it('of the other socket takes away the proof of the network', () => {
    src.emit(ws('inbox', 'ping'));
    src.emit(ws('storage', 'disconnected'));
    expect(monitor.current().status).toBe('server-unreachable');
    vi.advanceTimersByTime(SOCKET_SILENCE_MS);
    expect(monitor.current().status).toBe('offline');
  });

  it('is not awaited after a break', () => {
    src.emit(ws('inbox', 'ping'));
    src.emit(ws('storage', 'ping'));
    src.emit(ws('storage', 'disconnected'));
    monitor.reportServerReachability(true);
    vi.advanceTimersByTime(SOCKET_SILENCE_MS - 1);
    src.emit(ws('inbox', 'ping'));
    vi.advanceTimersByTime(SOCKET_SILENCE_MS - 1);
    expect(monitor.current().server).toBe('up');
  });

  // A hidden window has its timers held back, on a phone for as long as the
  // app is in the background.
  it('proves nothing while suspended, and is counted anew on resume', () => {
    src.emit(ws('storage', 'ping'));
    monitor.suspend();
    vi.advanceTimersByTime(SOCKET_SILENCE_MS * 10);
    expect(monitor.current().server).toBe('up');

    monitor.resume();
    vi.advanceTimersByTime(SOCKET_SILENCE_MS - 1);
    expect(monitor.current().server).toBe('up');
    vi.advanceTimersByTime(1);
    expect(monitor.current().server).toBe('down');
  });

  it('is not counted for a socket first heard while suspended, until resume', () => {
    monitor.suspend();
    src.emit(ws('storage', 'ping'));
    vi.advanceTimersByTime(SOCKET_SILENCE_MS * 2);
    expect(monitor.current().server).toBe('up');
    monitor.resume();
    vi.advanceTimersByTime(SOCKET_SILENCE_MS);
    expect(monitor.current().server).toBe('down');
  });

});

describe('connectivity monitor: nextServerUp', () => {

  async function settled(wait: Promise<boolean>): Promise<boolean | 'pending'> {
    return Promise.race([wait, Promise.resolve('pending' as const)]);
  }

  it('resolves to true at the next live event of the own socket', async () => {
    const wait = monitor.nextServerUp(60000);
    src.emit(ws('inbox', 'ping'));
    src.emit(ws('storage', 'disconnected'));
    expect(await settled(wait)).toBe('pending');
    src.emit(ws('storage', 'connected'));
    expect(await wait).toBe(true);
  });

  // The caller comes after a failed request, and a state that was up before
  // that request is not a reason to try again at once.
  it('does not resolve on the server being up already', async () => {
    src.emit(ws('storage', 'ping'));
    const wait = monitor.nextServerUp(60000);
    expect(await settled(wait)).toBe('pending');
    src.emit(ws('storage', 'ping'));
    expect(await wait).toBe(true);
  });

  it('resolves to true at an answer of the server', async () => {
    const wait = monitor.nextServerUp(60000);
    monitor.reportServerReachability(false);
    expect(await settled(wait)).toBe('pending');
    monitor.reportServerReachability(true);
    expect(await wait).toBe(true);
  });

  it('resolves to false on the timeout', async () => {
    const wait = monitor.nextServerUp(60000);
    vi.advanceTimersByTime(59999);
    expect(await settled(wait)).toBe('pending');
    vi.advanceTimersByTime(1);
    expect(await wait).toBe(false);
  });

  it('resolves to false when the stream of events fails, and on stop', async () => {
    const onError = vi.fn();
    src = makeSource();
    monitor = makeConnectivityMonitor({ ownService: 'storage', source: src.source, onError });
    const first = monitor.nextServerUp(60000);
    src.fail(new Error('watch is broken'));
    expect(await first).toBe(false);
    expect(onError).toHaveBeenCalledOnce();

    const second = monitor.nextServerUp(60000);
    monitor.stop();
    expect(await second).toBe(false);
  });

  it('only waits out the timeout without the connectivity cap', async () => {
    monitor = makeConnectivityMonitor({ ownService: 'storage', source: null });
    const wait = monitor.nextServerUp(60000);
    vi.advanceTimersByTime(60000);
    expect(await wait).toBe(false);
    expect(monitor.current().status).toBe('offline');
  });

});

describe('connectivity monitor: events of older platforms', () => {

  it.each([
    ['heartbeat', 'up'],
    ['connected', 'up'],
    ['heartbeat-skip', 'down'],
    ['disconnected', 'down'],
  ])('reads an own %s as the server being %s', (type, server) => {
    src.emit(oldWs('storage', type));
    expect(monitor.current().server).toBe(server);
  });

  // isOnline of such a platform could be wrong, and must not take away what
  // the socket itself proves.
  it('stays online on pings whatever isOnline says', () => {
    src.emit(oldWs('storage', 'heartbeat', false));
    src.emit({ isOnline: false });
    expect(monitor.current().status).toBe('online');
    expect(statuses()).toEqual(['online']);
  });

  it('takes the network from a tick when the server is away', () => {
    src.emit(oldWs('storage', 'disconnected', true));
    expect(monitor.current().status).toBe('offline');
    src.emit({ isOnline: true });
    expect(monitor.current().status).toBe('server-unreachable');
    src.emit({ isOnline: false });
    expect(monitor.current().status).toBe('offline');
  });

  it('does not take the network from isOnline of a socket event', () => {
    src.emit(oldWs('storage', 'disconnected', true));
    src.emit(oldWs('inbox', 'disconnected', true));
    expect(monitor.current().network).toBe('down');
  });

  it('counts a tick saying online as a sign for nextServerUp', async () => {
    const wait = monitor.nextServerUp(60000);
    src.emit({ isOnline: false });
    src.emit({ isOnline: true });
    expect(await wait).toBe(true);
  });

});

describe('connectivity monitor: the platform\'s own cap', () => {

  afterEach(() => {
    delete (globalThis as { w3n?: unknown }).w3n;
  });

  it('is used when no source is given', () => {
    src = makeSource();
    (globalThis as { w3n?: unknown }).w3n = { connectivity: src.source };
    monitor = makeConnectivityMonitor({ ownService: 'storage' });
    src.emit(ws('storage', 'ping'));
    expect(monitor.current().status).toBe('online');
  });

  it('may be absent', () => {
    (globalThis as { w3n?: unknown }).w3n = {};
    monitor = makeConnectivityMonitor({ ownService: 'storage' });
    expect(monitor.current().status).toBe('offline');
  });

});
