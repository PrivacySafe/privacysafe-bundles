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
  /**
   * The journal of one participant's connection, in words: what was sent, what
   * came back and when, how many network paths were tried, which kind won.
   *
   * For the person who wants to know why a call took a minute to connect, and
   * for the bug report that follows when it did not connect at all: "Copy"
   * gives the same lines as text. No addresses in it - the route is named by
   * kind (direct or through a relay), never by IP.
   */
  import { computed, inject } from 'vue';
  import { useI18n } from 'vue-i18n';
  import { Ui3nButton, Ui3nIcon } from '@v1nt1248/3nclient-lib';
  import { NOTIFICATIONS_KEY, type NotificationsPlugin } from '@v1nt1248/3nclient-lib/plugins';
  import { CONNECTION_STATUS_I18N_KEY } from '@video/common/utils/connection-status-i18n';
  import type { SetupEvent, SetupLogEntry } from '@video/common/utils/setup-progress';

  const props = defineProps<{
    peerName: string;
    entries: SetupLogEntry[];
    /** Placement, as in call-participants.vue. */
    layout?: 'panel' | 'fullscreen';
  }>();
  const emits = defineEmits<{
    (event: 'close'): void;
  }>();

  const { t } = useI18n();
  const notification = inject<NotificationsPlugin>(NOTIFICATIONS_KEY)!;

  function textOf(event: SetupEvent): string {
    const user = props.peerName;
    switch (event.kind) {
      case 'status':
        return t(CONNECTION_STATUS_I18N_KEY[event.status], { user });
      case 'retry-scheduled':
        return (event.attempt && event.of)
          ? t('call.log.retry_numbered', {
              attempt: event.attempt, of: event.of, seconds: Math.round(event.inMs / 1000),
            })
          : t('call.log.retry', { seconds: Math.round(event.inMs / 1000) });
      case 'reconnect-cycle':
        return t('call.log.reconnect_cycle', {
          attempt: event.attempt, seconds: Math.round(event.inMs / 1000),
        });
      case 'ice-checks':
        return t('call.log.ice_checks', {
          total: event.total, succeeded: event.succeeded, failed: event.failed,
        });
      case 'route':
        return event.relayed ? t('call.log.route_relay') : t('call.log.route_direct');
      default:
        return t(`call.log.event.${event.kind}`, { user });
    }
  }

  function clockOf(at: number): string {
    const d = new Date(at);
    const two = (n: number) => String(n).padStart(2, '0');
    return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  }

  const lines = computed(() =>
    props.entries.map((entry, index) => ({
      key: `${entry.at}-${index}`,
      clock: clockOf(entry.at),
      text: textOf(entry.event),
    })),
  );

  async function copy(): Promise<void> {
    const text = [
      t('call.log.title', { user: props.peerName }),
      ...lines.value.map(line => `${line.clock}  ${line.text}`),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      notification.$createNotice({ type: 'success', content: t('call.log.copied') });
    } catch {
      notification.$createNotice({ type: 'error', content: t('call.log.copy_failed') });
    }
  }
</script>

<template>
  <div :class="[$style.connectionDetails, layout === 'fullscreen' && $style.fullscreen]">
    <div :class="$style.header">
      <div :class="$style.title">
        <ui3n-icon icon="round-info" />
        <span>{{ t('call.log.title', { user: peerName }) }}</span>
      </div>

      <div :class="$style.headerActions">
        <ui3n-button
          type="icon"
          size="small"
          color="var(--color-bg-control-secondary-default)"
          icon="round-content-copy"
          icon-color="var(--color-icon-button-tritery-default)"
          icon-size="16"
          :disabled="lines.length === 0"
          @click.stop.prevent="copy"
        />

        <ui3n-button
          type="icon"
          size="small"
          color="var(--color-bg-control-secondary-default)"
          icon="round-close"
          icon-color="var(--color-icon-button-tritery-default)"
          icon-size="16"
          @click.stop.prevent="() => emits('close')"
        />
      </div>
    </div>

    <div :class="$style.body">
      <div
        v-if="lines.length === 0"
        :class="$style.empty"
      >
        {{ t('call.log.empty') }}
      </div>

      <div
        v-for="line in lines"
        :key="line.key"
        :class="$style.line"
      >
        <span :class="$style.clock">{{ line.clock }}</span>
        <span :class="$style.text">{{ line.text }}</span>
      </div>
    </div>
  </div>
</template>

<style lang="scss" module>
  .connectionDetails {
    --connection-details-header: 40px;

    position: fixed;
    top: var(--spacing-m);
    left: var(--spacing-m);
    bottom: 64px;
    width: 320px;
    max-width: calc(100% - 2 * var(--spacing-m));
    z-index: 3;
    border-radius: var(--spacing-m);
    background-color: var(--color-bg-control-secondary-default);
    box-shadow: 0 0 2px 2px var(--shadow-key-1);

    &.fullscreen {
      inset: 0;
      width: auto;
      max-width: none;
      border-radius: 0;
      box-shadow: none;
      z-index: 4;
    }
  }

  .header {
    display: flex;
    width: 100%;
    height: var(--connection-details-header);
    justify-content: space-between;
    align-items: center;
    column-gap: var(--spacing-s);
    padding-left: var(--spacing-m);
    padding-right: var(--spacing-xs);
    border-bottom: 1px solid var(--color-border-block-primary-pressed);
  }

  .title {
    display: flex;
    align-items: center;
    column-gap: var(--spacing-xs);
    min-width: 0;
    font-size: var(--font-12);
    font-weight: 600;
    color: var(--color-text-block-primary-default);

    span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }

  .headerActions {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    column-gap: var(--spacing-xs);
  }

  .body {
    width: 100%;
    height: calc(100% - var(--connection-details-header));
    padding: var(--spacing-s) var(--spacing-m);
    overflow-y: auto;
  }

  .empty {
    font-size: var(--font-12);
    color: var(--color-text-control-primary-disabled);
  }

  .line {
    display: flex;
    column-gap: var(--spacing-s);
    padding: 2px 0;
    font-size: var(--font-12);
    line-height: 1.35;
    color: var(--color-text-control-primary-default);
  }

  .clock {
    flex: 0 0 auto;
    font-variant-numeric: tabular-nums;
    color: var(--color-text-control-primary-disabled);
  }

  .text {
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
