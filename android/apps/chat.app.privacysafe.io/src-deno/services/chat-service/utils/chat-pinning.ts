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
import type { ChatIdObj, UpdatedPinnedMsgSysMsgData } from '../../../../types/asmail-msgs.types.ts';
import type {
  ChatDbEntry,
  ChatSrvEmit,
  DB,
  GroupChatDbEntry,
  OTOChatDbEntry,
} from '../../../types/index.ts';
import { makeDbRecordException } from '../../../utils/exceptions.ts';
import { makeSystemEventPhantom, queueSyncPhantom } from '../../mail-sending-service/index.ts';
import { chatEntityId } from './sync-versions.ts';

export interface PinSyncDeps {
  ownAddr: string;
  getAppDeviceId: () => string;
  nextSyncStamp: () => Promise<number>;
}

function writePinnedMessage(
  data: DB,
  chat: ChatDbEntry,
  pinnedMsgId: string | null,
): Promise<GroupChatDbEntry | OTOChatDbEntry | undefined> {
  return chat.isGroupChat
    ? data.updateGroupChatRecord(chat.chatId, { pinnedMsgId })
    : data.updateOTOChatRecord(chat.peerCAddr, { pinnedMsgId });
}

async function queuePinnedMessageChange(
  { data, ...deps }: PinSyncDeps & { data: DB },
  chatId: ChatIdObj,
  pinnedMsgId: string | null,
): Promise<void> {
  const timestamp = await deps.nextSyncStamp();
  const deviceId = deps.getAppDeviceId();
  const chatSystemData: UpdatedPinnedMsgSysMsgData = {
    event: 'update:pinned',
    value: { pinnedMsgId },
  };
  await queueSyncPhantom({
    db: data,
    ownAddr: deps.ownAddr,
    phantom: makeSystemEventPhantom({
      chatId,
      sourceDeviceId: deviceId,
      timestamp,
      chatSystemData,
    }),
    versions: [
      {
        entityType: 'chat',
        entityId: chatEntityId(chatId),
        aspect: 'pinned',
        ts: timestamp,
        deviceId,
      },
    ],
  });
}

export async function setPinnedMessage(
  { data, emit, ...deps }: PinSyncDeps & { data: DB; emit: ChatSrvEmit },
  chatId: ChatIdObj,
  pinnedMsgId: string | null,
): Promise<void> {
  const chat = data.findChat(chatId);
  if (!chat) {
    throw makeDbRecordException({ chatNotFound: true });
  }

  if (pinnedMsgId !== null) {
    const msg = await data.getMessage({ chatId, chatMessageId: pinnedMsgId });
    if (!msg || (msg.chatMessageType !== 'regular')) {
      throw makeDbRecordException({ messageNotFound: true });
    }
  }

  if ((chat.pinnedMsgId ?? null) === pinnedMsgId) {
    return;
  }

  const updatedChat = await writePinnedMessage(data, chat, pinnedMsgId);
  if (!updatedChat) {
    return;
  }

  emit.chat.updated(updatedChat);
  await queuePinnedMessageChange({ data, ...deps }, chatId, pinnedMsgId);
}

export async function clearPinnedMessage(
  { data, emit }: { data: DB; emit: ChatSrvEmit },
  chatId: ChatIdObj,
  opts?: { sync?: PinSyncDeps },
): Promise<boolean> {
  const chat = data.findChat(chatId);
  if (!chat?.pinnedMsgId) {
    return false;
  }

  const updatedChat = await writePinnedMessage(data, chat, null);
  if (!updatedChat) {
    return false;
  }

  emit.chat.updated(updatedChat);
  if (opts?.sync) {
    await queuePinnedMessageChange({ data, ...opts.sync }, chatId, null);
  }
  return true;
}

export async function clearPinnedMessageIfDeleted(
  { data, emit }: { data: DB; emit: ChatSrvEmit },
  chatId: ChatIdObj,
  deletedIds: string[],
  opts?: { sync?: PinSyncDeps },
): Promise<boolean> {
  const chat = data.findChat(chatId);
  const pinnedMsgId = chat?.pinnedMsgId;
  if (!pinnedMsgId || !deletedIds.includes(pinnedMsgId)) {
    return false;
  }

  return await clearPinnedMessage({ data, emit }, chatId, opts);
}
