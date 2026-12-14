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
// Pinning a chat to the top of the chat list. A choice of the user, not of the
// chat: it goes to the user's other devices as a sync phantom and never to
// peers. The mark is the sync stamp of the change, so every device orders the
// pinned chats the same way - the later pinned, the higher.
import type { ChatIdObj, UpdatedChatPinSysMsgData } from '../../../../types/asmail-msgs.types.ts';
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
import type { PinSyncDeps } from './chat-pinning.ts';

export function writeChatPinnedAt(
  data: DB,
  chat: ChatDbEntry,
  pinnedAt: number | null,
): Promise<GroupChatDbEntry | OTOChatDbEntry | undefined> {
  return chat.isGroupChat
    ? data.updateGroupChatRecord(chat.chatId, { pinnedAt })
    : data.updateOTOChatRecord(chat.peerCAddr, { pinnedAt });
}

/** What an incoming mark may be: a positive finite number, or null (unpinned). */
export function isValidPinnedAt(v: unknown): v is number | null {
  return (v === null) || ((typeof v === 'number') && Number.isFinite(v) && (v > 0));
}

export async function setChatPinned(
  { data, emit, ...deps }: PinSyncDeps & { data: DB; emit: ChatSrvEmit },
  chatId: ChatIdObj,
  pinned: boolean,
): Promise<void> {
  const chat = data.findChat(chatId);
  if (!chat) {
    throw makeDbRecordException({ chatNotFound: true });
  }
  if (!!chat.pinnedAt === pinned) {
    return;
  }

  const timestamp = await deps.nextSyncStamp();
  const pinnedAt = pinned ? timestamp : null;
  const updatedChat = await writeChatPinnedAt(data, chat, pinnedAt);
  if (!updatedChat) {
    return;
  }
  emit.chat.updated(updatedChat);

  const deviceId = deps.getAppDeviceId();
  const chatSystemData: UpdatedChatPinSysMsgData = {
    event: 'update:chatPin',
    value: { pinnedAt },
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
        aspect: 'listPin',
        ts: timestamp,
        deviceId,
      },
    ],
  });
}
