/**
 * The shape of a log line, which greps over the platform's log files rely on:
 * `HH:MM:SS.mmm X [user] [Scope] message`, X being E, W, I or D. The same shape
 * as in the chat, contacts and treasure apps, so logs of all of them read alike.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  composeLine,
  initDebugLogging,
  isDebugLogging,
  makeLogger,
  setDebugLogging,
  setLogUserAddress,
} from '../../../shared/utils/logger.ts';

// The lines must reach w3n.log: only then the platform writes them into
// util/logs/<date>.files.app.privacysafe.io.log.txt.
const w3nLog = () => (w3n as unknown as { log: ReturnType<typeof vi.fn> }).log;

function installW3n(extra: Record<string, unknown> = {}) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const log = vi.fn(async (_type: string, _line: string, _details?: unknown) => undefined);
  vi.stubGlobal('w3n', { log, ...extra });
  return log;
}

describe('makeLogger', () => {
  beforeEach(() => {
    w3nLog().mockClear();
    setLogUserAddress('');
    setDebugLogging(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setDebugLogging(false);
    setLogUserAddress('');
  });

  it('puts time, level letter, user and scope into a line in a fixed order', () => {
    setLogUserAddress('user@example.com');
    const err = new Error('boom');

    makeLogger('SyncService').error('Upload failed. ', err);

    expect(w3nLog()).toHaveBeenCalledWith(
      'error',
      expect.stringMatching(/^\d{2}:\d{2}:\d{2}\.\d{3} E \[user@example\.com\] \[SyncService\] Upload failed\. $/),
      err,
    );
  });

  it('leaves the user out until it is known', () => {
    expect(composeLine('I', 'Spec', 'm')).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3} I \[Spec\] m$/);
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

  it('writes debug lines only when diagnostics are on', () => {
    const log = makeLogger('X');

    log.debug('hidden');
    expect(w3nLog()).not.toHaveBeenCalled();

    setDebugLogging(true);
    log.debug('shown');
    expect(w3nLog()).toHaveBeenCalledWith('info', expect.stringContaining(' D [X] shown'), undefined);
  });

  it('does not throw when the platform log fails, or is missing', async () => {
    w3nLog().mockImplementationOnce(async () => {
      throw new Error('no log');
    });
    expect(() => makeLogger('X').info('line')).not.toThrow();
    await Promise.resolve();

    vi.stubGlobal('w3n', {});
    expect(() => makeLogger('X').info('line')).not.toThrow();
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

    it("switches diagnostics on by the launcher's allowShowingDevtool", async () => {
      installSettings({ allowShowingDevtool: true });
      expect(await initDebugLogging()).toBe(true);
      expect(isDebugLogging()).toBe(true);
    });

    it('leaves diagnostics off when the configuration cannot be read', async () => {
      setDebugLogging(true);
      installW3n({
        shell: {
          getFSResource: vi.fn(async () => {
            throw new Error('denied');
          }),
        },
      });
      expect(await initDebugLogging()).toBe(false);
    });

    it('prefixes later lines with the user address', async () => {
      const log = installSettings({ allowShowingDevtool: false });
      await initDebugLogging();

      makeLogger('Spec').info('x');

      expect(log.mock.calls[0][1]).toContain(' I [me@example.com] [Spec] x');
    });
  });
});

// Security audit 2026-11: a name with a line break, coming from another device, forged log lines.
describe('makeLogger: one line per call', () => {
  beforeEach(() => w3nLog().mockClear());

  it('escapes line breaks and control characters of the message', () => {
    makeLogger('X').error("Error deleting 'a\n12:00:00.000 [Y] fake\r\u0007'. ");

    const line = w3nLog().mock.calls[0][1] as string;
    expect(line).not.toContain('\n');
    expect(line).not.toContain('\r');
    expect(line).not.toContain('\u0007');
    expect(line).toContain("'a\\n12:00:00.000 [Y] fake\\r\\u0007'");
  });
});
