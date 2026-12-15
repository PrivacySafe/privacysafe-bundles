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
*/
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeW3n } from '../helpers/fake-w3n.ts';

const { mockCheckSyncFsState, mockCheckServerConnection } = vi.hoisted(() => ({
  mockCheckSyncFsState: vi.fn(async () => undefined),
  mockCheckServerConnection: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
}));

vi.mock('@deno/utils/check-server-connection.ts', () => ({
  checkServerConnection: mockCheckServerConnection,
}));

vi.mock('@deno/utils/check-sync-fs-state.ts', () => ({
  checkSyncFsState: mockCheckSyncFsState,
}));

import { treasureSyncSrv } from '@deno/treasure-sync-srv.ts';
import type { ConnectivityMonitor } from '@shared/utils/connectivity';

let w3n: ReturnType<typeof installFakeW3n>;
let monitor: ConnectivityMonitor;

function ws(service: 'storage' | 'inbox', type: string, isOnline = (type !== 'disconnected')) {
  w3n.emitConnectivity({ isOnline, wsEvent: { service, type } } as any);
}

beforeEach(async () => {
  vi.useFakeTimers();
  mockCheckSyncFsState.mockClear();
  mockCheckServerConnection.mockReset();
  mockCheckServerConnection.mockResolvedValue(true);
  w3n = installFakeW3n();
  monitor = await treasureSyncSrv({ fs: {} as any, fileSrv: {} as any, emitEvent: () => undefined });
});

afterEach(() => {
  monitor.stop();
  w3n.uninstall();
  vi.useRealTimers();
});

describe('treasureSyncSrv', () => {

  // initial() of the service makes the first check.
  it('makes no check at the start', () => {
    ws('storage', 'connected');
    ws('storage', 'ping');

    expect(mockCheckSyncFsState).not.toHaveBeenCalled();
  });

  it('does not check on a break of the inbox socket', () => {
    ws('storage', 'ping');
    ws('inbox', 'disconnected');
    ws('inbox', 'ping');

    expect(mockCheckSyncFsState).not.toHaveBeenCalled();
  });

  it('checks once when the storage is back after a break', () => {
    ws('storage', 'ping');
    ws('storage', 'disconnected');
    ws('storage', 'disconnected');
    ws('inbox', 'ping');
    ws('storage', 'connected');
    ws('storage', 'ping');

    expect(mockCheckSyncFsState).toHaveBeenCalledTimes(1);
  });

  it('checks again after the next break', () => {
    ws('storage', 'ping');
    ws('storage', 'disconnected');
    ws('storage', 'ping');
    ws('storage', 'disconnected');
    ws('storage', 'ping');

    expect(mockCheckSyncFsState).toHaveBeenCalledTimes(2);
  });

  // The WiFi turned back on, and the inbox socket came back before the storage
  // one, which retries every 15s only.
  it('asks the server at once when the network is back, and checks on its answer', async () => {
    const emitEvent = vi.fn();
    monitor.stop();
    monitor = await treasureSyncSrv({ fs: {} as any, fileSrv: {} as any, emitEvent });

    ws('storage', 'ping');
    ws('inbox', 'ping');
    ws('inbox', 'disconnected');
    ws('storage', 'disconnected');
    expect(mockCheckServerConnection).not.toHaveBeenCalled();

    ws('inbox', 'ping');
    await vi.waitFor(() => expect(mockCheckSyncFsState).toHaveBeenCalledTimes(1));
    expect(mockCheckServerConnection).toHaveBeenCalledTimes(1);
    // The window learns the answer through the service's event.
    expect(mockCheckServerConnection.mock.calls[0][1]).toEqual({ emitEvent });

    // The storage socket coming back later is no new return.
    ws('storage', 'connected');
    ws('storage', 'ping');
    expect(mockCheckSyncFsState).toHaveBeenCalledTimes(1);
  });

  it('leaves it to the socket when the server does not answer', async () => {
    mockCheckServerConnection.mockResolvedValue(false);

    ws('storage', 'ping');
    ws('storage', 'disconnected');
    ws('inbox', 'ping');
    await Promise.resolve();
    await Promise.resolve();
    expect(mockCheckServerConnection).toHaveBeenCalledTimes(1);
    expect(mockCheckSyncFsState).not.toHaveBeenCalled();

    ws('storage', 'ping');
    expect(mockCheckSyncFsState).toHaveBeenCalledTimes(1);
  });

  it('does not ask the server at the start: initial() does', () => {
    ws('inbox', 'ping');

    expect(mockCheckServerConnection).not.toHaveBeenCalled();
  });

  // isOnline of core 0.54.3 merely repeats the type of the event.
  it('does not check on isOnline turning true by itself', () => {
    w3n.emitConnectivity({ isOnline: false } as any);
    w3n.emitConnectivity({ isOnline: true } as any);
    ws('inbox', 'ping');

    expect(mockCheckSyncFsState).not.toHaveBeenCalled();
  });

});
