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
  import { onBeforeMount } from 'vue';
  import { storeToRefs } from 'pinia';
  import { useI18n } from 'vue-i18n';
  import { Ui3nButton, Ui3nMenu, Ui3nIcon } from '@v1nt1248/3nclient-lib';
  import { AVAILABLE_NETWORKS } from '@/common/constants';
  import { useNetwork } from '@/common/composables/useNetwork';
  import { useNetworkStore } from '@/common/store/network.store';

  const networkStore = useNetworkStore();
  const { active, saved, status } = storeToRefs(networkStore);

  const { t } = useI18n();

  defineProps({
    isMobile: Boolean,
  });
  const { setUpProxy, changeNetwork, isSupported, deleteProxyConfig } = useNetwork();

  const onion = w3n.system?.networks?.onion;
  const torSupported = typeof onion?.setTorProxy === 'function' && typeof onion?.testConnection === 'function';
  const networkOptions = Object.values(AVAILABLE_NETWORKS).filter(item => item.value !== 'tor' || torSupported);

  onBeforeMount(() => {
    void networkStore.refresh();
  });
</script>
<template>
  <!-- Networks section/block -->
  <div :class="[isMobile && $style.mobileView, $style.block, !isSupported() && $style.disabled]">
    <div :class="[isMobile && $style.mobileView, $style.blockHeader]">
      {{ t('settings.network.section_title') }}
    </div>

    <div :class="[isMobile && $style.mobileView, isMobile ? $style.row : $style.rowBody]">
      <div :class="[isMobile && $style.mobileView, $style.rowBodyLabel]">
        {{ t('settings.network.regular_network_label') }}
      </div>

      <div :class="[isMobile && $style.mobileView, $style.rowBodyValue]">
        <ui3n-menu
          :offset-x="isMobile ? -4 : -24"
          :offset-y="4"
          :allow-flip="false"
          :content-border-radius="16"
          :content-styles="isMobile ? { width: '100%' } : {}"
          :disabled="!isSupported()"
        >
          <ui3n-button
            :disabled="!isSupported()"
            type="custom"
            :size="isMobile ? 'large' : 'regular'"
            :block="!!isMobile"
            color="var(--color-bg-control-secondary-default)"
            text-color="var(--color-text-button-tritery-default)"
            icon="outline-arrow-drop-down"
            icon-size="16"
            icon-color="var(--color-icon-button-tritery-default)"
            icon-position="right"
          >
            {{ t(AVAILABLE_NETWORKS[active.type]?.label ?? 'settings.network.undefined_proxy') }}
          </ui3n-button>

          <template #menu>
            <div
              v-for="item in networkOptions"
              :key="item.value"
              :class="[isMobile && $style.mobileView, $style.menuItem]"
              role="menuitem"
              tabindex="0"
              :aria-current="item.value === active.type ? 'true' : undefined"
              @click="changeNetwork(item.value)"
              @keydown.enter.prevent="changeNetwork(item.value)"
              @keydown.space.prevent="changeNetwork(item.value)"
            >
              {{ t(item.label) }}
            </div>
          </template>
        </ui3n-menu>

        <div :class="$style.rowBtn">
          <ui3n-icon
            v-if="saved.socks5 && status.socks5 !== 'unknown'"
            :icon="
              {
                ok: 'round-check-circle-outline',
                checking: 'spinner',
                fail: 'round-close',
              }[status.socks5] || ''
            "
            :size="24"
            :color="
              status.socks5 === 'ok' || status.socks5 === 'checking'
                ? 'var(--success-content-default)'
                : 'var(--error-content-default)'
            "
          />
          <ui3n-button
            v-if="saved.socks5 || active.type === 'socks5'"
            type="tertiary"
            icon="outline-info"
            icon-position="left"
            @click="setUpProxy('socks5')"
          >
            {{ t('settings.network.setup_btn') }}
          </ui3n-button>

          <ui3n-button
            v-if="saved.socks5"
            type="icon"
            icon="outline-delete"
            :icon-color="active.type === 'socks5' ? 'transparent' : 'var(--error-content-default)'"
            color="transparent"
            :disabled="active.type === 'socks5'"
            icon-size="20"
            @click="deleteProxyConfig('socks5')"
          />
        </div>
      </div>
    </div>

    <div
      v-if="torSupported || saved.tor || active.type === 'tor'"
      :class="[isMobile && $style.mobileView, isMobile ? $style.row : $style.rowBody]"
    >
      <div :class="[isMobile && $style.mobileView, $style.rowBodyLabel]">
        {{ t('settings.network.onion_network_label') }}
      </div>

      <div :class="[isMobile && $style.mobileView, $style.rowBodyValue]">
        <div :class="$style.rowBtn">
          <ui3n-icon
            v-if="saved.tor && status.tor !== 'unknown'"
            :icon="
              {
                ok: 'round-check-circle-outline',
                checking: 'spinner',
                fail: 'round-close',
              }[status.tor] || ''
            "
            :size="24"
            :color="
              status.tor === 'ok' || status.tor === 'checking'
                ? 'var(--success-content-default)'
                : 'var(--error-content-default)'
            "
          />

          <ui3n-button
            v-if="saved.tor || active.type === 'tor'"
            type="tertiary"
            icon="outline-info"
            icon-position="left"
            :disabled="!torSupported"
            @click="setUpProxy('tor')"
          >
            {{ t('settings.network.setup_btn') }}
          </ui3n-button>

          <ui3n-button
            v-if="saved.tor"
            type="icon"
            icon="outline-delete"
            :icon-color="active.type === 'tor' ? 'transparent' : 'var(--error-content-default)'"
            color="transparent"
            icon-size="20"
            :disabled="active.type === 'tor'"
            @click="deleteProxyConfig('tor')"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style lang="scss" module>
  .block {
    position: relative;
    width: 100%;
    margin-bottom: var(--spacing-m);
  }

  .blockHeader {
    display: flex;
    width: 100%;
    height: var(--spacing-ml);
    justify-content: center;
    align-items: center;
    font-size: var(--font-12);
    font-weight: 500;
    line-height: var(--font-20);
    color: var(--color-text-block-primary-default);
    text-transform: capitalize;
  }

  .rowBody {
    display: flex;
    width: 100%;
    height: var(--spacing-xl);
    padding: 0 var(--spacing-m);
    justify-content: space-between;
    align-items: center;
  }

  .rowBodyValue {
    display: flex;
    gap: 4px;
    align-items: center;
  }

  .rowBodyLabel {
    font-size: var(--font-14);
    font-weight: 500;
    line-height: var(--font-20);
    color: var(--color-text-control-primary-default);
    text-transform: capitalize;
  }

  .menuItem {
    display: flex;
    width: 120px;
    height: var(--spacing-l);
    padding: 0 12px;
    justify-content: flex-start;
    align-items: center;
    font-size: var(--font-13);
    font-weight: 500;
    color: var(--color-text-control-primary-default);
    cursor: pointer;

    &:hover {
      background-color: var(--color-bg-control-primary-hover);
    }
  }

  .rowBtn {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .disabled {
    pointer-events: none;
    opacity: 0.5;
    user-select: none;
  }

  .mobileView {
    &.block {
      position: relative;
      width: 100%;
      border: 1px solid var(--color-border-block-primary-default);
      border-radius: var(--spacing-m);
      padding: var(--spacing-m) 0;
      margin-bottom: var(--spacing-m);
    }

    &.blockHeader {
      font-size: var(--font-16);
      font-weight: 600;
      line-height: var(--font-20);
      color: var(--color-text-block-primary-default);
      text-transform: capitalize;
      text-align: center;
      margin-bottom: var(--spacing-s);
    }

    &.row {
      --ui3n-button-height-large: 40px;

      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      align-items: stretch;
      row-gap: var(--spacing-s);
      width: 100%;
      padding: var(--spacing-s);
    }

    &.rowBodyLabel {
      font-size: var(--font-12);
      font-weight: 500;
      line-height: var(--font-20);
      color: var(--color-text-control-primary-default);
      text-transform: capitalize;
      margin-bottom: var(--spacing-s);
    }

    &.rowBodyValue {
      position: relative;
      display: flex;
      justify-content: center;
      align-items: center;
      gap: var(--spacing-s);
      flex-direction: column;

      div[data-ui3n='menu'] {
        width: 100% !important;
      }
    }

    &.menuItem {
      display: flex;
      width: 100%;
      height: var(--spacing-xl);
      padding: 0 12px;
      justify-content: flex-start;
      align-items: center;
      font-size: var(--font-13);
      font-weight: 500;
      color: var(--color-text-control-primary-default);
      cursor: pointer;

      &:hover {
        background-color: var(--color-bg-control-primary-hover);
      }
    }
  }
</style>
