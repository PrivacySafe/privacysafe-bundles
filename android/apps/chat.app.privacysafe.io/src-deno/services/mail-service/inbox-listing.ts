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
 * What the app has to tolerate in the platform's inbox listing.
 *
 * `inbox.listMsgs()` was seen (Android, core 0.53.24, 2026-12-01) returning the
 * same msgId several times in one listing - up to 11 - and ids of messages that
 * were already removed from the server, whose getMsg() then fails with
 * `msgNotFound`. Both are reported to the platform; until fixed, every walk over
 * a listing goes through these two helpers.
 */

/** The listing with repeated ids dropped, first occurrence kept, order kept. */
export function uniqueByMsgId<T extends { msgId: string }>(listed: T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of listed) {
    if (!seen.has(item.msgId)) {
      seen.add(item.msgId);
      unique.push(item);
    }
  }
  return unique;
}

/**
 * Tells a message that is no longer on the server (the inbox is shared, and
 * another device of the user removed it) from a fetch that failed and is worth
 * retrying.
 */
export function isMsgNotFound(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { msgNotFound?: unknown }).msgNotFound === true;
}
