<!--
 Copyright (C) 2025 3NSoft Inc.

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
-->
<script lang="ts" setup>
  import { computed, inject, watch } from 'vue';
  import { useI18n } from 'vue-i18n';
  import { storeToRefs } from 'pinia';
  import { Ui3nProgressCircular } from '@v1nt1248/3nclient-lib';
  import { NOTIFICATIONS_KEY, type NotificationsPlugin } from '@v1nt1248/3nclient-lib/plugins';
  import { areChatIdsEqual } from '@shared/chat-ids';
  import type { RegularMsgView } from '~/index';
  import { useChatStore } from '@main/common/store/chat.store';
  import { useMessagesStore } from '@main/common/store/messages.store';
  import { useNavigation } from '@main/mobile/composables/useNavigation';
  import ChatMessageInfo from '@main/common/components/messages/chat-message/chat-message-info/chat-message-info.vue';

  const { t } = useI18n();
  const notifications = inject<NotificationsPlugin>(NOTIFICATIONS_KEY)!;

  const { route, getChatIdFromRoute, closeMessageInfo } = useNavigation();

  const { currentChat } = storeToRefs(useChatStore());
  const messagesStore = useMessagesStore();
  const { currentChatMessages, isFetchingMessages } = storeToRefs(messagesStore);
  const { loadOlderUntilMessageIsLoaded } = messagesStore;

  const chatMessageId = computed(() => route.params.chatMessageId as string);

  const chatMatches = computed(() => {
    const chatId = getChatIdFromRoute();
    return !!chatId && !!currentChat.value && areChatIdsEqual(currentChat.value, chatId);
  });

  const message = computed<RegularMsgView | null>(() => {
    if (!chatMatches.value || !chatMessageId.value) {
      return null;
    }

    const found = currentChatMessages.value.find(msg => msg.chatMessageId === chatMessageId.value);
    return found?.chatMessageType === 'regular' ? (found as RegularMsgView) : null;
  });

  let missingMessageCheckRunning = false;

  watch(
    [chatMatches, isFetchingMessages, message, chatMessageId],
    async ([isChatCurrent, isFetching, msg, msgId]) => {
      if (msg) {
        missingMessageCheckRunning = false;
        return;
      }

      if (!isChatCurrent || isFetching || !msgId || missingMessageCheckRunning) {
        return;
      }

      missingMessageCheckRunning = true;
      const found = await loadOlderUntilMessageIsLoaded(msgId).catch(() => false);

      if (!found) {
        notifications.$createNotice({
          type: 'info',
          content: t('chat.message.action_message.error.original_not_reachable'),
        });
        await closeMessageInfo();
      }

      missingMessageCheckRunning = false;
    },
    { immediate: true },
  );
</script>

<template>
  <div :class="$style.chatMessageInfoPage">
    <chat-message-info
      v-if="message"
      :msg="message"
      @close="closeMessageInfo"
    />

    <ui3n-progress-circular
      v-else
      indeterminate
      size="32"
    />
  </div>
</template>

<style lang="scss" module>
  .chatMessageInfoPage {
    position: absolute;
    inset: 0;
    z-index: 100;
    display: flex;
    justify-content: center;
    align-items: center;
    background-color: var(--color-bg-chat-bubble-general-bg);
  }
</style>
