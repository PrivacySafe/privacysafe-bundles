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
<!--
  What an admin can do with one member of a group chat, behind a button on that
  member's row.

  It used to be reachable by a right click or a long press on the row alone,
  with nothing on screen to suggest either, so admins took it for missing
  (2026-12-03). A right click and a long press still open it - the parent drives
  `open` for those - but the button is what tells that it is there.

  A step that is not allowed now stays in the menu, disabled, with the reason
  written under it: a menu that would not open at all explained nothing.
  Written out rather than put in a tooltip, which a phone cannot show.
-->
<script lang="ts" setup>
  import { useI18n } from 'vue-i18n';
  import { Ui3nButton, Ui3nIcon, Ui3nMenu, Ui3nProgressCircular } from '@v1nt1248/3nclient-lib';
  import type { MemberAdminAction } from './types';

  defineProps<{
    action: MemberAdminAction;
    busy?: boolean;
  }>();
  const emits = defineEmits<{
    (event: 'do', value: MemberAdminAction['kind']): void;
  }>();
  const open = defineModel<boolean>('open', { default: false });

  const { t } = useI18n();

  function run(action: MemberAdminAction) {
    if (action.disabledReason) {
      return;
    }
    open.value = false;
    emits('do', action.kind);
  }
</script>

<template>
  <ui3n-progress-circular
    v-if="busy"
    indeterminate
    size="20"
    :class="$style.busy"
  />

  <ui3n-menu
    v-else
    v-model="open"
    position-strategy="fixed"
    :offset-y="4"
    :content-border-radius="12"
  >
    <ui3n-button
      type="icon"
      color="transparent"
      icon="round-more-vert"
      icon-size="20"
      icon-color="var(--color-icon-control-secondary-default)"
      :title="t('chat.info.user.menu.actions')"
      :aria-label="t('chat.info.user.menu.actions')"
    />

    <template #menu>
      <div :class="$style.menu">
        <div
          :class="[$style.menuItem, action.disabledReason && $style.disabled]"
          @click.stop.prevent="run(action)"
        >
          <ui3n-icon
            :icon="action.kind === 'remove:admin' ? 'outline-remove-moderator' : 'outline-add-moderator'"
            size="16"
            color="var(--color-icon-control-primary-default)"
          />

          <div :class="$style.menuItemText">
            <span>
              {{
                t(action.kind === 'remove:admin' ? 'chat.info.user.menu.remove_admin' : 'chat.info.user.menu.make_admin')
              }}
            </span>

            <span
              v-if="action.disabledReason"
              :class="$style.reason"
            >
              {{ t(action.disabledReason) }}
            </span>
          </div>
        </div>
      </div>
    </template>
  </ui3n-menu>
</template>

<style lang="scss" module>
  .busy {
    margin: 0 var(--spacing-xs);
  }

  .menu {
    max-width: 260px;
    padding: var(--spacing-xs);
    background-color: var(--color-bg-control-secondary-default);
    border-radius: var(--spacing-s);
  }

  .menuItem {
    display: flex;
    justify-content: flex-start;
    align-items: flex-start;
    column-gap: var(--spacing-s);
    padding: var(--spacing-s);
    border-radius: var(--spacing-xs);
    cursor: pointer;

    &:hover:not(.disabled) {
      background-color: var(--color-bg-control-secondary-hover);
    }

    &.disabled {
      cursor: default;

      .menuItemText > span:first-child {
        color: var(--color-text-control-secondary-default);
      }
    }
  }

  .menuItemText {
    display: flex;
    flex-direction: column;
    row-gap: 2px;
    font-size: var(--font-13);
    font-weight: 500;
    line-height: var(--font-16);
    color: var(--color-text-control-primary-default);
  }

  .reason {
    font-size: var(--font-12);
    font-weight: 400;
    color: var(--color-text-control-secondary-default);
  }
</style>
