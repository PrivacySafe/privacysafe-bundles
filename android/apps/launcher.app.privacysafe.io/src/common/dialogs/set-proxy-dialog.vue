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
<script setup lang="ts">
  import { ref, onMounted } from 'vue';
  import { storeToRefs } from 'pinia';
  import { Ui3nDialog, Ui3nInput, Ui3nButton } from '@v1nt1248/3nclient-lib';
  import type { Ui3nDialogEvent, Ui3nDialogComponentProps } from '@v1nt1248/3nclient-lib';
  import { useI18n } from 'vue-i18n';
  import type { ConnectionStatus, ProxyForm } from '@/common/types';
  import { normalizeHostname } from '@/common/services/network-service';
  import { useNetworkStore } from '@/common/store/network.store';
  import { AVAILABLE_NETWORKS } from '@/common/constants';

  const { t } = useI18n();
  const networkStore = useNetworkStore();
  const { active } = storeToRefs(networkStore);

  const props = defineProps<{
    data: ProxyForm;
    dialogProps?: Ui3nDialogComponentProps<ProxyForm>;
  }>();

  const emits = defineEmits<{
    (e: 'action', payload: { event: Ui3nDialogEvent<'activate' | 'save'>; data?: ProxyForm }): void;
  }>();

  const localForm = ref<ProxyForm>({ ...props.data });
  const isValid = ref<boolean>(false);

  const portRule = (v: unknown): boolean | string => {
    const port = Number(v);
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? true : t('settings.network.port_invalid');
  };

  const isValidIPv4 = (value: string): boolean => {
    const parts = value.split('.');
    if (parts.length !== 4) {
      return false;
    }
    return parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
  };

  const isValidIPv6 = (value: string): boolean => {
    const clean = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;

    if (!clean.includes(':') || !/^[0-9a-fA-F:.]+$/.test(clean)) {
      return false;
    }

    try {
      const url = new URL(`http://[${clean}]`);
      return url.hostname.startsWith('[') && url.hostname.endsWith(']');
    } catch {
      return false;
    }
  };

  const isValidDomain = (value: string): boolean => {
    if (value.length > 253) {
      return false;
    }
    const domainRegex = /^(?!-)[a-zA-Z0-9-]{1,63}(?<!-)(\.(?!-)[a-zA-Z0-9-]{1,63}(?<!-))*$/;
    return domainRegex.test(value) && !/^\d+$/.test(value.split('.').pop() || '');
  };

  const hostnameRule = (v: unknown): boolean | string => {
    if (typeof v !== 'string' || !v.trim()) {
      return t('settings.network.hostname_required');
    }

    const host = normalizeHostname(v);
    const isValidHostname = isValidIPv4(host) || isValidIPv6(host) || isValidDomain(host);

    return isValidHostname || t('settings.network.hostname_invalid');
  };

  const connectStatus = ref<ConnectionStatus>('unknown');
  const applyError = ref<string | undefined>();

  function getFormData(): ProxyForm {
    return {
      type: localForm.value.type,
      hostname: normalizeHostname(localForm.value.hostname),
      port: localForm.value.port,
    };
  }

  function onInput() {
    connectStatus.value = 'unknown';

    if (localForm.value.type === 'socks5') {
      isValid.value =
        localForm.value.hostname.trim().length > 0 &&
        hostnameRule(localForm.value.hostname) === true &&
        portRule(localForm.value.port) === true;
    } else if (localForm.value.type === 'tor') {
      isValid.value = portRule(localForm.value.port) === true;
    }
  }

  async function submitForm(eventDetail: { event: Ui3nDialogEvent<'activate' | 'save'>; data?: ProxyForm }) {
    const isChecking = connectStatus.value === 'checking';
    if (isChecking) {
      return;
    }

    switch (eventDetail.event) {
      case 'save':
        if (!isValid.value) {
          return;
        }
        connectStatus.value = 'unknown';
        emits('action', {
          event: 'save',
          data: getFormData(),
        });
        break;

      case 'activate': {
        if (!isValid.value) {
          return;
        }

        if (props.data.onActivate) {
          connectStatus.value = 'checking';
          applyError.value = '';
          const form = getFormData();
          const result = await props.data.onActivate({
            ...form,
            port: Number(form.port),
          });
          if (result.ok) {
            connectStatus.value = 'ok';
            emits('action', {
              event: 'activate',
              data: form,
            });
          } else {
            connectStatus.value = 'fail';
            applyError.value = result.error;
          }
        }
        break;
      }

      default:
        emits('action', eventDetail);
        break;
    }
  }

  onMounted(() => {
    onInput();
  });
</script>
<template>
  <ui3n-dialog
    v-bind="dialogProps"
    :is-valid="!!isValid"
    :hide-close-button="connectStatus === 'checking'"
    :close-on-click-overlay="connectStatus !== 'checking'"
    :close-on-esc="connectStatus !== 'checking'"
    @action="submitForm($event)"
  >
    <template #body>
      <div class="dialog-body">
        <div
          v-if="localForm.type === 'socks5'"
          class="form-field"
        >
          <ui3n-input
            v-model="localForm.hostname"
            :placeholder="t('settings.network.hostname_placeholder')"
            :label="t('settings.network.setup_dialog_hostname')"
            :rules="[hostnameRule]"
            @input="onInput"
          />
        </div>
        <div class="form-field">
          <ui3n-input
            :model-value="String(localForm.port ?? '')"
            :placeholder="t('settings.network.port_placeholder')"
            :label="t('settings.network.setup_dialog_port')"
            :rules="[portRule]"
            mask="00000"
            @input="onInput"
            @update:model-value="val => (localForm.port = val === '' ? null : Number(val))"
          />
        </div>
        <div
          v-if="active?.type"
          class="active-proxy"
        >
          <div>
            {{ t('settings.network.active_proxy_label') }}:
            <span v-if="active.type === 'none'">{{ t(AVAILABLE_NETWORKS[active.type].label) }}</span>
          </div>
          <div>
            <span v-if="active.type === 'socks5'">
              {{ t('settings.network.type_proxy_label') }}: {{ t(AVAILABLE_NETWORKS[active.type].label) }} |
              {{ t('settings.network.setup_dialog_hostname') }}: {{ active.hostname }} |
              {{ t('settings.network.setup_dialog_port') }}: {{ active.port }}
            </span>
            <span v-else-if="active.type === 'tor'">
              {{ t('settings.network.type_proxy_label') }}: {{ t(AVAILABLE_NETWORKS[active.type].label) }}
              <template v-if="active.port">
                | {{ t('settings.network.setup_dialog_port') }}: {{ active.port }}
              </template>
            </span>
          </div>
        </div>

        <div
          v-if="connectStatus === 'fail'"
          class="testFail"
        >
          {{ applyError }}
        </div>

        <div class="form-field-btn">
          <ui3n-button
            :disabled="connectStatus === 'checking'"
            @click="submitForm({ event: 'cancel' })"
          >
            {{ t('settings.network.btn_cancel') }}
          </ui3n-button>
          <ui3n-button
            :disabled="!isValid || connectStatus === 'checking'"
            :icon="connectStatus === 'checking' ? 'spinner' : ''"
            @click="submitForm({ event: 'activate' })"
          >
            {{ t('settings.network.btn_activate') }}
          </ui3n-button>
          <ui3n-button
            v-if="active?.type !== data.type"
            :disabled="!isValid || connectStatus === 'checking'"
            @click="submitForm({ event: 'save' })"
          >
            {{ t('settings.network.btn_save') }}
          </ui3n-button>
        </div>
      </div>
    </template>
  </ui3n-dialog>
</template>

<style scoped>
  .dialog-body {
    padding: 24px 16px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .form-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .form-field label {
    font-size: 12px;
    font-weight: 500;
    color: var(--color-text-control-secondary-default);
  }

  .form-field-btn {
    display: flex;
    justify-content: right;
    gap: 8px;
  }

  .testFail {
    text-align: center;
    color: var(--error-content-default);
    font-size: 12px;
    font-weight: bold;
  }

  .active-proxy {
    font-size: 12px;
    color: var(--color-text-control-secondary-default);
  }
</style>
