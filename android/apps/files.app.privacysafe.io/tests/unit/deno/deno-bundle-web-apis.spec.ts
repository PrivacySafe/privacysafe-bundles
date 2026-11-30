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
// The background component runs on Android in androidx.javascriptengine: bare
// V8 with timers, URL and core-js from the platform's preload, and nothing of
// TextEncoder, AbortController, Blob, streams, Worker or crypto.subtle. Desktop
// has them all, so a use slips through every test there and breaks only on the
// phone (here: AbortController in executeFunc, crypto in randomStr and in the
// copy probe, all fixed in 0.8.25; in the chat app the calls via TextEncoder).
//
// This scans the built bundle, i.e. everything that really runs, shared code
// and npm packages included. A use is allowed only next to a check that the
// API exists (`typeof X`, `globalThis.X?.`), or when listed in ALLOWED with the
// reason it is safe. Skipped when the bundle has not been built (pnpm build:deno).
// The same check lives in the chat app (ci/deno-bundle-web-apis.test.ts) and
// in the inbox, contacts and treasure apps. Here crypto.getRandomValues is
// checked too: unlike those apps, storage used it unguarded.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const BUNDLE = resolve(import.meta.dirname, '../../../app/storageDenoServices.js');

const MISSING_ON_ANDROID: { api: string; use: RegExp }[] = [
  { api: 'TextEncoder', use: /\bTextEncoder\b/ },
  { api: 'TextDecoder', use: /\bTextDecoder\b/ },
  { api: 'AbortController', use: /\bAbortController\b/ },
  { api: 'AbortSignal', use: /\bAbortSignal\b/ },
  { api: 'Blob', use: /\bnew Blob\b/ },
  { api: 'Response', use: /\bnew Response\b/ },
  { api: 'ReadableStream', use: /\bReadableStream\b/ },
  { api: 'WritableStream', use: /\bWritableStream\b/ },
  { api: 'TransformStream', use: /\bTransformStream\b/ },
  { api: 'CompressionStream', use: /\b(De)?CompressionStream\b/ },
  { api: 'Worker', use: /\bnew Worker\b/ },
  { api: 'crypto', use: /\bcrypto\.(subtle|randomUUID|getRandomValues)\b/ },
];

/** Lines known to be safe though no check stands next to them. */
const ALLOWED: { api: string; line: RegExp; why: string }[] = [];

const GUARD_WINDOW = 2;

function isGuarded(api: string, lines: string[], at: number): boolean {
  const guard = new RegExp(`typeof\\s*\\(?\\s*(globalThis\\.)?${api}\\b|globalThis\\.${api}\\s*\\?\\.`);
  const from = Math.max(0, at - GUARD_WINDOW);
  const to = Math.min(lines.length - 1, at + GUARD_WINDOW);
  for (let i = from; i <= to; i += 1) {
    if (guard.test(lines[i])) {
      return true;
    }
  }
  return false;
}

describe('background bundle', () => {
  it.skipIf(!existsSync(BUNDLE))('uses no Web API missing on Android without a check', () => {
    const lines = readFileSync(BUNDLE, 'utf8').split('\n');
    const offenders: string[] = [];
    lines.forEach((line, i) => {
      for (const { api, use } of MISSING_ON_ANDROID) {
        if (!use.test(line) || isGuarded(api, lines, i)) {
          continue;
        }
        if (ALLOWED.some(a => (a.api === api) && a.line.test(line))) {
          continue;
        }
        offenders.push(`${api} at line ${i + 1}: ${line.trim().slice(0, 160)}`);
      }
    });
    expect(offenders, 'Unchecked use of APIs the Android runtime lacks').toEqual([]);
  });
});
