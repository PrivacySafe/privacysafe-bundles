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
// Which attachments of incoming messages can be read without the server.
//
// The bytes of an incoming attachment stay on the server until something reads
// them; the platform then keeps what it read on this device, and never drops it
// while the message is there (core's MsgOnDisk). The platform does not tell
// whether a file is on the device yet, so the window keeps its own record of
// the files it has read whole: a preview made (kept across restarts, in the
// local database of the service), a download, a view of the whole file.
//
// Without the server, a button that reads a file not yet on the device can only
// end in an error after a wait. Such buttons are disabled instead.
import { reactive } from 'vue';
import type { ConnectivityStatus } from '@common/types';

const onDevice = reactive(new Set<string>());

function keyOf(msgId: string, fileName: string): string {
  return `${msgId}\n${fileName}`;
}

/** The file has been read whole on this device, so it can be read again offline. */
export function markIncomingAttachmentOnDevice(msgId: string, fileName: string): void {
  if (msgId && fileName) {
    onDevice.add(keyOf(msgId, fileName));
  }
}

export function isIncomingAttachmentOnDevice(msgId: string, fileName: string): boolean {
  return onDevice.has(keyOf(msgId, fileName));
}

/**
 * Whether reading this attachment of an incoming message has to wait for the
 * server that cannot be reached now.
 *
 * Not before the status has settled: in the first seconds of a window the
 * status is a guess, and the buttons keep working as they always did.
 */
export function isIncomingAttachmentReadBlocked({
  msgId,
  fileName,
  status,
  isSettled,
}: {
  msgId: string;
  fileName: string;
  status: ConnectivityStatus;
  isSettled: boolean;
}): boolean {
  return isSettled && (status !== 'online') && !isIncomingAttachmentOnDevice(msgId, fileName);
}

/** For the tests only. */
export function forgetIncomingAttachmentsOnDevice(): void {
  onDevice.clear();
}
