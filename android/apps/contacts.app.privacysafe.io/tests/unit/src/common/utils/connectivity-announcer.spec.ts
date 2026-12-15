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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ConnectivityAnnouncer,
  RECONNECT_GRACE_MS,
  makeConnectivityAnnouncer,
  makeShownStatus,
  type ShownStatus,
} from '@main/common/utils/connectivity-announcer';

let told: string[];
let announcer: ConnectivityAnnouncer;

beforeEach(() => {
  vi.useFakeTimers();
  told = [];
  announcer = makeConnectivityAnnouncer(status => told.push(status));
});

afterEach(() => {
  announcer.stop();
  vi.useRealTimers();
});

describe('connectivity announcer', () => {

  it('says nothing about the guess, nor about the first real reading', () => {
    announcer.onStatus('offline', false);
    announcer.onStatus('online', true);

    expect(told).toEqual([]);
  });

  it('tells going offline and coming back online at once', () => {
    announcer.onStatus('online', true);
    announcer.onStatus('offline', true);
    announcer.onStatus('online', true);

    expect(told).toEqual(['offline', 'online']);
  });

  // The WiFi turned back on: the inbox socket came back before the storage one.
  it('does not tell the server unavailable on the way from offline to online', () => {
    announcer.onStatus('online', true);
    announcer.onStatus('offline', true);
    announcer.onStatus('server-unreachable', true);
    vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1);
    announcer.onStatus('online', true);
    vi.advanceTimersByTime(RECONNECT_GRACE_MS);

    expect(told).toEqual(['offline', 'online']);
  });

  it('tells the server unavailable once it stays so after the network is back', () => {
    announcer.onStatus('online', true);
    announcer.onStatus('offline', true);
    announcer.onStatus('server-unreachable', true);
    vi.advanceTimersByTime(RECONNECT_GRACE_MS);

    expect(told).toEqual(['offline', 'server-unreachable']);
  });

  it('says nothing when the network goes away again before the server is back', () => {
    announcer.onStatus('offline', true);
    announcer.onStatus('server-unreachable', true);
    announcer.onStatus('offline', true);
    vi.advanceTimersByTime(RECONNECT_GRACE_MS);

    expect(told).toEqual([]);
  });

  it('tells the server unavailable at once when it was online', () => {
    announcer.onStatus('online', true);
    announcer.onStatus('server-unreachable', true);

    expect(told).toEqual(['server-unreachable']);
  });

  it('drops a held notice when stopped', () => {
    announcer.onStatus('offline', true);
    announcer.onStatus('server-unreachable', true);
    announcer.stop();
    vi.advanceTimersByTime(RECONNECT_GRACE_MS);

    expect(told).toEqual([]);
  });

});

describe('shown status', () => {
  let shown: string[];
  let shownStatus: ShownStatus;

  beforeEach(() => {
    shown = [];
    shownStatus = makeShownStatus(status => shown.push(status));
  });

  afterEach(() => {
    shownStatus.stop();
  });

  it('shows the guess, and the first real reading at once', () => {
    shownStatus.onStatus('offline', false);
    shownStatus.onStatus('server-unreachable', true);

    expect(shown).toEqual(['offline', 'server-unreachable']);
  });

  // The WiFi turned back on: the storage socket is back, and the answer of the
  // mail server, asked at once, takes a few seconds.
  it('goes from offline straight to online when the server answers in time', () => {
    shownStatus.onStatus('online', true);
    shownStatus.onStatus('offline', true);
    shownStatus.onStatus('server-unreachable', true);
    vi.advanceTimersByTime(3000);
    shownStatus.onStatus('server-unreachable', true);
    vi.advanceTimersByTime(3000);
    shownStatus.onStatus('online', true);
    vi.advanceTimersByTime(RECONNECT_GRACE_MS);

    expect(shown).toEqual(['online', 'offline', 'online']);
  });

  it('shows the server unavailable once it lasts', () => {
    shownStatus.onStatus('offline', true);
    shownStatus.onStatus('offline', true);
    shownStatus.onStatus('server-unreachable', true);
    vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1);
    expect(shown).toEqual(['offline']);
    vi.advanceTimersByTime(1);

    expect(shown).toEqual(['offline', 'server-unreachable']);
  });

  it('keeps offline when the network goes away again meanwhile', () => {
    shownStatus.onStatus('offline', true);
    shownStatus.onStatus('offline', true);
    shownStatus.onStatus('server-unreachable', true);
    shownStatus.onStatus('offline', true);
    vi.advanceTimersByTime(RECONNECT_GRACE_MS);

    expect(shown).toEqual(['offline']);
  });

  it('shows the server unavailable at once when it was online', () => {
    shownStatus.onStatus('online', true);
    shownStatus.onStatus('server-unreachable', true);
    shownStatus.onStatus('offline', true);

    expect(shown).toEqual(['online', 'server-unreachable', 'offline']);
  });

  it('drops a held status when stopped', () => {
    shownStatus.onStatus('offline', true);
    shownStatus.onStatus('offline', true);
    shownStatus.onStatus('server-unreachable', true);
    shownStatus.stop();
    vi.advanceTimersByTime(RECONNECT_GRACE_MS);

    expect(shown).toEqual(['offline']);
  });

});
