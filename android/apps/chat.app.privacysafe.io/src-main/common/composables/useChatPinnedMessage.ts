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
import { computed, nextTick, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import type { ChatMessageView } from '~/index';
import { chatService } from '@main/common/services/external-services';
import { useChatStore } from '@main/common/store/chat.store';
import { useMessagesStore } from '@main/common/store/messages.store';
import { areChatIdsEqual } from '@shared/chat-ids';
import { makeLogger } from '@shared/logger';

const log = makeLogger('ChatPinnedMessage');

export function useChatPinnedMessage() {
  const chatStore = useChatStore();
  const { currentChat, currentChatId } = storeToRefs(chatStore);

  const messagesStore = useMessagesStore();
  const { objOfCurrentChatMessages } = storeToRefs(messagesStore);
  const { loadOlderUntilMessageIsLoaded } = messagesStore;

  const fetchedMessage = ref<ChatMessageView | null>(null);
  const pinnedMsgId = computed(() => currentChat.value?.pinnedMsgId ?? null);

  const pinnedMessage = computed<ChatMessageView | null>(() => {
    const id = pinnedMsgId.value;
    if (!id) {
      return null;
    }
    return objOfCurrentChatMessages.value[id] ?? fetchedMessage.value;
  });

  watch(
    [currentChatId, pinnedMsgId],
    async ([chatId, id]) => {
      fetchedMessage.value = null;
      if (!chatId || !id || objOfCurrentChatMessages.value[id]) {
        return;
      }

      try {
        const msg = await chatService.getPinnedMessage(chatId);
        if (areChatIdsEqual(currentChatId.value, chatId) && (pinnedMsgId.value === id)) {
          fetchedMessage.value = msg;
        }
      } catch (err) {
        log.error(`Failed to read the pinned message of chat ${chatId.chatId}`, err);
      }
    },
    { immediate: true },
  );

  async function scrollToPinnedMessage(): Promise<void> {
    const id = pinnedMsgId.value;
    if (!id) {
      return;
    }
    const loaded = await loadOlderUntilMessageIsLoaded(id);
    if (!loaded) {
      return;
    }
    await nextTick();
    document
      .getElementById(`msg-${id}`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  async function unpinPinnedMessage(): Promise<void> {
    await chatStore.setPinnedMessage(null);
  }

  return {
    pinnedMessage,
    scrollToPinnedMessage,
    unpinPinnedMessage,
  };
}
