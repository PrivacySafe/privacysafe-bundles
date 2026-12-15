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
// The one place of the app that talks to the platform's connectivity cap and
// knows what its events look like. Everything else - the window's status line,
// the dialogs, the background component - reads the contract below and nothing
// of the platform's own.
//
// THE CONTRACT (Reach, ConnectivityStatus, ConnectivitySnapshot,
// ConnectivityMonitor, makeConnectivityMonitor) IS MEANT TO STAY AS IT IS. When
// the platform changes its events again, the change belongs in the part of this
// file below the contract, and in its tests.
//
// The same file serves the window and the deno component, and every app of the
// family: no Vue, no imports from the rest of the app, and the only parameter
// is which of the two services the app depends on.
//
// What the platform sends, as of core 0.54.3 / electron 0.33.3 / android 0.27.1:
//  - an event per socket of the two services, 'inbox' and 'storage', of the
//    type 'connected', 'ping' (every 15s) or 'disconnected';
//  - 'disconnected' comes again for every failed attempt to reconnect, every
//    15s, and may come twice for one break;
//  - isOnline of an event merely repeats its type ('disconnected' -> false) and
//    says nothing about the network of the device, so it is NOT read here.
// Before that (electron up to 0.33.2, android 0.27.0, and core 0.53 with its
// 'heartbeat' / 'heartbeat-skip' types) isOnline was the device's network, and
// every 30s came an event without wsEvent carrying it. Both forms are handled.

// ---------------------------------------------------------------------------
// The contract
// ---------------------------------------------------------------------------

/** What is known of something being reachable. */
export type Reach = 'unknown' | 'up' | 'down';

export type ConnectivityStatus = 'online' | 'server-unreachable' | 'offline';

export interface ConnectivitySnapshot {
  /** The server this app depends on. */
  server: Reach;
  /** Whether the device has a network, by all the evidence there is. */
  network: Reach;
  /** What a status line shows; follows from server and network. */
  status: ConnectivityStatus;
  /**
   * False until there has been any evidence about the server. The first real
   * reading replaces a guess, and is not news to the user.
   */
  settled: boolean;
}

export type ConnectivityListener = (now: ConnectivitySnapshot, prev: ConnectivitySnapshot) => void;

export interface ConnectivityMonitor {
  /** The state as of now. */
  current(): ConnectivitySnapshot;
  /**
   * Calls the listener whenever the snapshot changes, and only then: repeated
   * events of the platform do not reach it. Answers with an unsubscribe.
   */
  watch(listener: ConnectivityListener): () => void;
  /**
   * Resolves to true at the NEXT evidence that the server answers, or to false
   * once timeoutMs passes. A server already known to be up does not end the
   * wait by itself: the caller comes here after a request has failed, and wants
   * a fresh sign before retrying.
   */
  nextServerUp(timeoutMs: number): Promise<boolean>;
  /** The outcome of the app's own request to the server: it answered, or not. */
  reportServerReachability(reachable: boolean): void;
  /** The window is hidden: silence of the sockets proves nothing meanwhile. */
  suspend(): void;
  /** The window is shown again. */
  resume(): void;
  /** Ends the subscription to the platform and clears all timers. */
  stop(): void;
}

export type ServiceName = 'inbox' | 'storage';

/** The part of the platform's connectivity cap that is used here. */
export interface ConnectivitySource {
  watch(observer: {
    next?: (event: PlatformConnectivityEvent) => void;
    error?: (err: unknown) => void;
    complete?: () => void;
  }): () => void;
}

export interface ConnectivityMonitorOpts {
  /** The service whose server this app depends on. */
  ownService: ServiceName;
  /**
   * Where the events come from; w3n.connectivity when not given. Null stands
   * for an absent cap.
   */
  source?: ConnectivitySource | null;
  /** Told about a failure of the platform's stream of events. */
  onError?: (err: unknown) => void;
}

// ---------------------------------------------------------------------------
// Behind the contract
// ---------------------------------------------------------------------------

/**
 * An event of the platform, typed loosely on purpose: its fields have changed
 * between versions of the platform, and the declarations lag behind.
 */
export interface PlatformConnectivityEvent {
  isOnline?: boolean;
  wsEvent?: {
    service: string;
    type: string;
  };
}

/**
 * How long a socket that has been sending events may stay silent before its
 * last word stops counting: three periods of the platform's ping. For the
 * platforms that do not notice a hung connection themselves, and a safety net
 * for those that do.
 */
export const SOCKET_SILENCE_MS = 45000;

interface ConnectivityState {
  /** The server this app depends on, by the latest evidence. */
  server: Reach;
  /** The last word of the own socket; 'unknown' with none, or after silence. */
  socket: Reach;
  /** The last word of the other service's socket. */
  otherSocket: Reach;
  /** isOnline of the events without wsEvent, which only older platforms send. */
  networkHint: boolean;
  /** Once true, stays true. */
  settled: boolean;
}

const INITIAL_STATE: ConnectivityState = {
  server: 'unknown',
  socket: 'unknown',
  otherSocket: 'unknown',
  networkHint: false,
  settled: false,
};

function withServer(state: ConnectivityState, server: Reach): ConnectivityState {
  return { ...state, server, settled: state.settled || (server !== 'unknown') };
}

/**
 * Whether an event of a socket says the socket works. Everything but a break
 * does: 'ping' and 'connected' now, 'heartbeat' before core 0.54, and whatever
 * a later platform may add to tell that the socket is alive.
 */
function socketLink(type: string): 'up' | 'down' {
  return ((type === 'disconnected') || (type === 'heartbeat-skip')) ? 'down' : 'up';
}

/** The state after one event of the platform. */
function nextConnectivityState(
  prev: ConnectivityState,
  event: PlatformConnectivityEvent,
  ownService: ServiceName,
): ConnectivityState {
  const { wsEvent } = event;

  if (!wsEvent) {
    // A tick of an older platform: the network of the device, nothing else.
    const networkHint = !!event.isOnline;
    // The network is back while the socket still says broken. Whether the
    // server answers is not known any more - that socket may never be restarted
    // by such a platform - so the server is no longer claimed to be down.
    if (networkHint && (prev.server === 'down') && (prev.socket === 'down')) {
      return { ...prev, networkHint, server: 'unknown' };
    }
    return (networkHint === prev.networkHint) ? prev : { ...prev, networkHint };
  }

  const link = socketLink(wsEvent.type);
  if (wsEvent.service === ownService) {
    return withServer({ ...prev, socket: link }, link);
  }
  return (prev.otherSocket === link) ? prev : { ...prev, otherSocket: link };
}

/**
 * The state after the app's own request to the server.
 *
 * An answer proves the server. No answer does not disprove a socket that is
 * alive: such a request can run out of its own time on the way to the server -
 * on a name resolver that does not answer, for one - while the server keeps
 * answering the pings. Taking that for an outage made the status flicker.
 */
function withServerReachability(prev: ConnectivityState, reachable: boolean): ConnectivityState {
  if (reachable) {
    return withServer(prev, 'up');
  }
  return (prev.socket === 'up') ? prev : withServer(prev, 'down');
}

/** The state after a socket that used to send events has gone silent. */
function withSocketSilence(prev: ConnectivityState, which: 'own' | 'other'): ConnectivityState {
  if (which === 'own') {
    const state: ConnectivityState = { ...prev, socket: 'unknown' };
    return (prev.server === 'up') ? withServer(state, 'down') : state;
  }
  return (prev.otherSocket === 'up') ? { ...prev, otherSocket: 'unknown' } : prev;
}

function toSnapshot(state: ConnectivityState): ConnectivitySnapshot {
  const { server, settled } = state;
  const isNetworkSeen = (server === 'up') || (state.otherSocket === 'up') || state.networkHint;
  const network: Reach = isNetworkSeen ? 'up' : ((server === 'down') ? 'down' : 'unknown');
  const status: ConnectivityStatus = (server === 'up')
    ? 'online'
    : (isNetworkSeen ? 'server-unreachable' : 'offline');
  return { server, network, status, settled };
}

function isSameSnapshot(a: ConnectivitySnapshot, b: ConnectivitySnapshot): boolean {
  return (a.server === b.server) && (a.network === b.network)
    && (a.status === b.status) && (a.settled === b.settled);
}

/**
 * Whether an event is by itself a sign that the server answers: a live event of
 * the own socket, or - from an older platform - a tick saying the device is
 * online, which is all such a platform could tell.
 */
function isSignOfServer(event: PlatformConnectivityEvent, ownService: ServiceName): boolean {
  const { wsEvent } = event;
  if (!wsEvent) {
    return !!event.isOnline;
  }
  return (wsEvent.service === ownService) && (socketLink(wsEvent.type) === 'up');
}

function platformSource(): ConnectivitySource | null {
  const w3nObj = (globalThis as { w3n?: { connectivity?: ConnectivitySource } }).w3n;
  return w3nObj?.connectivity?.watch ? w3nObj.connectivity : null;
}

export function makeConnectivityMonitor(opts: ConnectivityMonitorOpts): ConnectivityMonitor {
  const { ownService, onError } = opts;
  const source = (opts.source === undefined) ? platformSource() : opts.source;

  let state = INITIAL_STATE;
  let snapshot = toSnapshot(state);
  const listeners = new Set<ConnectivityListener>();
  const waiters = new Set<(isServerUp: boolean) => void>();

  type Timer = ReturnType<typeof setTimeout>;
  const silenceTimers: { own?: Timer; other?: Timer } = {};
  // Which sockets have a silence timer due, kept apart from the timers
  // themselves so that it survives a suspension.
  const isWatched = { own: false, other: false };
  let isSuspended = false;
  let isStopped = false;

  function setState(next: ConnectivityState): void {
    if (next === state) {
      return;
    }
    state = next;
    const now = toSnapshot(state);
    if (isSameSnapshot(now, snapshot)) {
      return;
    }
    const prev = snapshot;
    snapshot = now;
    for (const listener of [...listeners]) {
      try {
        listener(now, prev);
      } catch (err) {
        onError?.(err);
      }
    }
  }

  function settleWaiters(isServerUp: boolean): void {
    for (const settle of [...waiters]) {
      settle(isServerUp);
    }
  }

  function clearSilenceTimer(which: 'own' | 'other'): void {
    if (silenceTimers[which] !== undefined) {
      clearTimeout(silenceTimers[which]);
      silenceTimers[which] = undefined;
    }
  }

  function armSilenceTimer(which: 'own' | 'other'): void {
    clearSilenceTimer(which);
    isWatched[which] = true;
    if (isSuspended || isStopped) {
      return;
    }
    silenceTimers[which] = setTimeout(() => {
      silenceTimers[which] = undefined;
      isWatched[which] = false;
      setState(withSocketSilence(state, which));
    }, SOCKET_SILENCE_MS);
  }

  function dropSilenceTimer(which: 'own' | 'other'): void {
    clearSilenceTimer(which);
    isWatched[which] = false;
  }

  function onEvent(event: PlatformConnectivityEvent): void {
    if (isStopped || !event) {
      return;
    }
    const { wsEvent } = event;
    if (wsEvent) {
      const which = (wsEvent.service === ownService) ? 'own' : 'other';
      if (socketLink(wsEvent.type) === 'up') {
        armSilenceTimer(which);
      } else {
        // A broken socket is not a silent one: its next word is awaited.
        dropSilenceTimer(which);
      }
    }
    setState(nextConnectivityState(state, event, ownService));
    if (isSignOfServer(event, ownService)) {
      settleWaiters(true);
    }
  }

  let unsubscribe: (() => void) | undefined;
  if (source) {
    unsubscribe = source.watch({
      next: onEvent,
      error: err => {
        onError?.(err);
        // Losing the events is not a reason to keep anybody waiting.
        settleWaiters(false);
      },
      complete: () => settleWaiters(false),
    });
  }

  return {
    current: () => snapshot,

    watch(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    nextServerUp(timeoutMs) {
      return new Promise<boolean>(resolve => {
        const settle = (isServerUp: boolean): void => {
          clearTimeout(timer);
          waiters.delete(settle);
          resolve(isServerUp);
        };
        const timer = setTimeout(() => settle(false), timeoutMs);
        waiters.add(settle);
      });
    },

    reportServerReachability(reachable) {
      if (isStopped) {
        return;
      }
      // An answer of the server is as good a sign of life as a ping, but it
      // does not start the watch of a socket that has not spoken yet.
      if (reachable && isWatched.own) {
        armSilenceTimer('own');
      }
      setState(withServerReachability(state, reachable));
      if (reachable) {
        settleWaiters(true);
      }
    },

    suspend() {
      isSuspended = true;
      clearSilenceTimer('own');
      clearSilenceTimer('other');
    },

    resume() {
      if (!isSuspended) {
        return;
      }
      isSuspended = false;
      // Timers of a hidden window may have been held back by the system, and
      // the sockets get their full time again rather than what was left of it.
      if (isWatched.own) {
        armSilenceTimer('own');
      }
      if (isWatched.other) {
        armSilenceTimer('other');
      }
    },

    stop() {
      if (isStopped) {
        return;
      }
      isStopped = true;
      unsubscribe?.();
      unsubscribe = undefined;
      dropSilenceTimer('own');
      dropSilenceTimer('other');
      listeners.clear();
      settleWaiters(false);
    },
  };
}

/** For the tests of this file only. Nothing else may import it. */
export const internals = {
  INITIAL_STATE,
  socketLink,
  nextConnectivityState,
  withServerReachability,
  withSocketSilence,
  toSnapshot,
};
