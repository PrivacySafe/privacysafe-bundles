// The deno component on Android runs in a bare V8 isolate
// (androidx.javascriptengine) with core-js: no AbortController and no crypto.
// These utils are on its working path (making folders, favorites, sync, copying)
// and must do without them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeFunc } from '../../../shared/utils/execute-function.ts';
import { randomBytes, randomStr } from '../../../shared/utils/random.ts';
import type { CancelSignal } from '../../../shared/utils/cancel-signal.ts';

describe('without the Web APIs the Android runtime lacks', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('executeFunc runs, and aborts its signal on timeout, with no AbortController', async () => {
    vi.stubGlobal('AbortController', undefined);
    let seen: CancelSignal | undefined;

    const res = await executeFunc({
      fn: async (signal: CancelSignal) => {
        seen = signal;
        return new Promise<string>(() => {});
      },
      fnArgs: [],
      passSignal: true,
      timeoutValue: 10,
      doesErrorPropagateStop: true,
      defaultValue: 'fallback',
    });

    expect(res).toBe('fallback');
    expect(seen?.aborted).toBe(true);
  });

  it('randomStr and randomBytes work with no crypto', () => {
    vi.stubGlobal('crypto', undefined);

    const s = randomStr(24);
    expect(s).toHaveLength(24);
    expect(s).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(randomStr(24)).not.toBe(s);
    expect(randomBytes(7)).toHaveLength(7);
  });
});
