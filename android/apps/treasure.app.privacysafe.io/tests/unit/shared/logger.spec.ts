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

/**
 * The shape of a log line, which greps over the platform's log files rely on:
 * `HH:MM:SS.mmm X [user] [Scope] message`, X being E, W, I or D. The same shape
 * as in the chat and contacts apps, so logs of all three read alike.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  composeLine,
  initDebugLogging,
  isDebugLogging,
  makeLogger,
  setDebugLogging,
  setLogUserAddress,
} from '@shared/logger.ts';

function installW3n(extra: Record<string, unknown> = {}) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const log = vi.fn(async (_type: string, _line: string, _details?: unknown) => undefined);
  vi.stubGlobal('w3n', { log, ...extra });
  return log;
}

describe('logger', () => {

  beforeEach(() => {
    setLogUserAddress('');
    setDebugLogging(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setLogUserAddress('');
    setDebugLogging(false);
  });

  it('puts time, level letter, user and scope into a line in a fixed order', () => {
    setLogUserAddress('me@example.com');
    expect(composeLine('E', 'TreasureSrv', 'Could not read the groups file'))
      .toMatch(/^\d\d:\d\d:\d\d\.\d{3} E \[me@example\.com\] \[TreasureSrv\] Could not read the groups file$/);
  });

  it('leaves the user out until it is known', () => {
    expect(composeLine('I', 'Spec', 'm')).toMatch(/^\d\d:\d\d:\d\d\.\d{3} I \[Spec\] m$/);
  });

  it('gives each level its letter; debug goes to the platform as info but is marked D', () => {
    const log = installW3n();
    const logger = makeLogger('Spec');
    setDebugLogging(true);

    logger.error('e');
    logger.warn('w');
    logger.info('i');
    logger.debug('d');

    expect(log.mock.calls.map(c => c[0])).toEqual(['error', 'warning', 'info', 'info']);
    expect(log.mock.calls.map(c => c[1].split(' ')[1])).toEqual(['E', 'W', 'I', 'D']);
  });

  it('passes details on to the platform as they are', () => {
    const log = installW3n();
    const err = new Error('boom');

    makeLogger('Spec').error('failed', err);

    expect(log).toHaveBeenCalledWith('error', expect.stringContaining('[Spec] failed'), err);
  });

  it('keeps debug silent while diagnostics are off', () => {
    const log = installW3n();

    makeLogger('Spec').debug('d');

    expect(log).not.toHaveBeenCalled();
  });

  it('does not throw when the platform log fails, or is missing', async () => {
    vi.stubGlobal('w3n', { log: vi.fn(async () => { throw new Error('no log'); }) });
    expect(() => makeLogger('Spec').info('x')).not.toThrow();
    await Promise.resolve();

    vi.stubGlobal('w3n', {});
    expect(() => makeLogger('Spec').info('x')).not.toThrow();
  });

  describe('initDebugLogging', () => {

    function installSettings(settings: unknown, userId = 'me@example.com') {
      return installW3n({
        mailerid: { getUserId: vi.fn(async () => userId) },
        shell: {
          getFSResource: vi.fn(async () => ({ readJSON: vi.fn(async () => settings) })),
        },
      });
    }

    it('switches diagnostics on by the launcher\'s allowShowingDevtool', async () => {
      installSettings({ allowShowingDevtool: true });
      expect(await initDebugLogging()).toBe(true);
      expect(isDebugLogging()).toBe(true);
    });

    it('leaves diagnostics off when the configuration cannot be read', async () => {
      setDebugLogging(true);
      installW3n({ shell: { getFSResource: vi.fn(async () => { throw new Error('denied'); }) } });
      expect(await initDebugLogging()).toBe(false);
    });

    it('prefixes later lines with the user address', async () => {
      const log = installSettings({ allowShowingDevtool: false });
      await initDebugLogging();

      makeLogger('Spec').info('x');

      expect(log.mock.calls[0][1]).toContain('[me@example.com] [Spec] x');
    });
  });
});
