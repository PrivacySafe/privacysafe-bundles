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
  import { computed } from 'vue';
  import { useI18n } from 'vue-i18n';
  import { storeToRefs } from 'pinia';
  import { Ui3nProgressCircular } from '@v1nt1248/3nclient-lib';
  import { areChatIdsEqual } from '@shared/chat-ids';
  import { useChatStore } from '@main/common/store/chat.store';
  import { useNavigation } from '@main/mobile/composables/useNavigation';
  import ChatInfoDialog from '@main/common/components/dialogs/chat-info-dialog/chat-info-dialog.vue';

  const { t } = useI18n();
  const { currentChat } = storeToRefs(useChatStore());
  const { getChatIdFromRoute, closeChatInfo } = useNavigation();

  const chat = computed(() => {
    const chatId = getChatIdFromRoute();
    if (!chatId || !currentChat.value) {
      return null;
    }

    return areChatIdsEqual(currentChat.value, chatId) ? currentChat.value : null;
  });

  const dialogProps = computed(() => ({
    title: t('chat.dialog.info.title'),
    width: 300,
    confirmButton: false,
    cancelButton: false,
  }));

  function handleAction() {
    closeChatInfo();
  }
</script>

<template>
  <div :class="$style.chatInfoPage">
    <chat-info-dialog
      v-if="chat"
      :chat="chat"
      is-mobile-mode
      :dialog-props="dialogProps"
      @action="handleAction"
    />

    <ui3n-progress-circular
      v-else
      indeterminate
      size="32"
    />
  </div>
</template>

<style lang="scss" module>
  .chatInfoPage {
    position: fixed;
    z-index: 1000;
    inset: 0;
    display: flex;
    justify-content: center;
    align-items: center;
    background-color: oklch(25% 0 0deg / 0.75);
    font-family: var(--ui3n-font-family);
  }
</style>
