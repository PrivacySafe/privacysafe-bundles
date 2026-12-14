<!--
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
-->
<script lang="ts" setup>
  import { computed } from 'vue';
  import { useI18n } from 'vue-i18n';
  import { Ui3nButton, Ui3nIcon, Ui3nHtml as vUi3nHtml, Ui3nTooltip } from '@v1nt1248/3nclient-lib';
  import type { ChatMessageView, RegularMsgView } from '~/index';
  import { useContactsStore } from '@main/common/store/contacts.store';
  import { recordingExcerpt, recordingOfAttachments } from '@main/common/utils/chat-ui.helper';

  const props = defineProps<{
    msg: ChatMessageView | null;
  }>();

  const emits = defineEmits<{
    (event: 'open'): void;
    (event: 'unpin'): void;
  }>();

  const { t } = useI18n();
  const { getContactName } = useContactsStore();

  const regularMsg = computed<RegularMsgView | null>(() => {
    const msg = props.msg;
    return msg?.chatMessageType === 'regular' ? msg : null;
  });

  const senderName = computed(() => {
    const msg = props.msg;
    return msg ? getContactName(msg.sender) : '';
  });

  const body = computed(() => regularMsg.value?.body ?? '');

  const attachmentsText = computed(() => {
    const attachments = regularMsg.value?.attachments;
    if (!attachments?.length) {
      return '';
    }
    const recording = recordingOfAttachments(attachments);
    return recording ? recordingExcerpt(recording, t) : attachments.map(a => a.name).join(', ');
  });
</script>

<template>
  <div
    :class="$style.pinnedMessage"
    @click="emits('open')"
  >
    <div :class="$style.pinIcon">
      <ui3n-icon
        icon="pinned"
        width="20"
        height="20"
        color="var(--color-icon-block-accent-default)"
      />
    </div>

    <div :class="$style.content">
      <div :class="$style.labelRow">
        <span :class="$style.label">{{ t('chat.message.pinned.title') }}</span>
        <span
          v-if="senderName"
          :class="$style.sender"
        >{{ senderName }}</span>
      </div>

      <div
        v-if="body"
        v-ui3n-html:sanitize="{
          dirty: body,
          allowedAttributes: { '*': ['class', 'data-mention', 'data-href'] },
        }"
        :class="$style.text"
      />
      <div
        v-else-if="attachmentsText"
        :class="$style.text"
      >
        {{ attachmentsText }}
      </div>
    </div>

    <ui3n-tooltip
      :content="t('chat.message.pinned.unpin')"
      placement="top-end"
      position-strategy="fixed"
    >
      <ui3n-button
        type="icon"
        color="transparent"
        icon="pinned-off"
        icon-size="20"
        icon-color="var(--color-icon-control-secondary-default)"
        :class="$style.unpinBtn"
        @click.stop.prevent="emits('unpin')"
      />
    </ui3n-tooltip>
  </div>
</template>

<style lang="scss" module>
  @use '@main/common/assets/styles/mixins' as mixins;

  .pinnedMessage {
    position: relative;
    width: 100%;
    min-height: 48px;
    padding: var(--spacing-xs) var(--spacing-m);
    display: flex;
    justify-content: flex-start;
    align-items: center;
    column-gap: var(--spacing-s);
    background-color: var(--color-bg-block-primary-default);
    border-bottom: 1px solid var(--color-bg-chat-bubble-general-bg);
    cursor: pointer;
  }

  .pinIcon {
    min-width: var(--spacing-l);
    height: var(--spacing-l);
    display: flex;
    justify-content: center;
    align-items: center;
  }

  .content {
    flex-grow: 1;
    min-width: 0;
  }

  .labelRow {
    display: flex;
    justify-content: flex-start;
    align-items: center;
    column-gap: var(--spacing-xs);
    font-size: var(--font-12);
    font-weight: 600;
    line-height: var(--font-16);
    color: var(--color-icon-block-accent-default);
  }

  .label {
    flex-shrink: 0;
  }

  .sender {
    min-width: 0;
    font-weight: 500;
    color: var(--color-text-block-secondary-default);
    @include mixins.text-overflow-ellipsis();
  }

  .text {
    position: relative;
    width: 100%;
    font-size: var(--font-12);
    font-weight: 400;
    line-height: var(--font-16);
    color: var(--color-text-control-primary-default);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    pointer-events: none;
  }

  .unpinBtn {
    flex-shrink: 0;
  }
</style>
