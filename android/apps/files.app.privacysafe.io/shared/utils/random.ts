/*
 Copyright (C) 2022 3NSoft Inc.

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
import { bytesToUrlSafeBase64String } from './encodings/base64.ts';

/** A random string of url-safe base64 characters. */
export function randomStr(numOfChars: number): string {
  if (numOfChars < 1) {
    throw new Error(`number of chars is less than one`);
  }
  const byteLen = 3 * (Math.floor(numOfChars / 4) + 1);
  return bytesToUrlSafeBase64String(randomBytes(byteLen)).slice(0, numOfChars);
}

/**
 * Random bytes from crypto.getRandomValues when there is one, and from
 * Math.random when not: the deno component on Android runs in a bare V8
 * isolate (androidx.javascriptengine) without `crypto`. The ids made here
 * (folder node ids, favorites, probe folder names) need to be unique, not
 * secret. The chat app does the same (shared-libs/randomStr.ts).
 */
export function randomBytes(numOfBytes: number): Uint8Array {
  const bytes = new Uint8Array(numOfBytes);
  if ((globalThis as Partial<typeof globalThis>).crypto?.getRandomValues) {
    crypto.getRandomValues(bytes);
    return bytes;
  }
  for (let i = 0; i < numOfBytes; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}
