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
import { inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { storeToRefs } from 'pinia';
import {
  DIALOGS_KEY,
  DialogsPlugin,
  NOTIFICATIONS_KEY,
  NotificationsPlugin,
} from '@v1nt1248/3nclient-lib/plugins';
import { ActivateResult, ActiveProxy, AvailableNetworks, ProxyForm, ProxyType } from '@/common/types';
import { normalizeHostname, testSocks5, testTor } from '@/common/services/network-service';
import SetProxy from '../dialogs/set-proxy-dialog.vue';
import ConfirmDeleteproxy from '../dialogs/confirm-delete-proxy.vue';
import { useNetworkStore } from '@/common/store/network.store';
import { makeLogger } from '@/common/utils/logger';

export function useNetwork() {
  const { t } = useI18n();
  const dialog = inject<DialogsPlugin>(DIALOGS_KEY)!;
  const { $createNotice } = inject<NotificationsPlugin>(NOTIFICATIONS_KEY)!;
  const networkStore = useNetworkStore();
  const { saved, active } = storeToRefs(networkStore);
  const { deactivate, saveConfig, activate, isSupported, deleteConfig } = networkStore;
  const log = makeLogger('AppSettings');

  function buildProxyConfig(proxyData: ProxyForm): ActiveProxy | undefined {
    if (proxyData.type === 'tor') {
      return {
        type: 'tor',
        port: proxyData.port ?? undefined,
      };
    }

    if (proxyData.type === 'socks5') {
      return {
        type: 'socks5',
        hostname: normalizeHostname(proxyData.hostname),
        port: proxyData.port!,
      };
    }
  }

  async function persistProxyConfig(config: ActiveProxy): Promise<void> {
    switch (config.type) {
      case 'socks5': {
        const port = Number(config.port);
        if (!config.hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error('SOCKS5 hostname or port is not set');
        }
        await saveConfig({
          socks5: {
            hostname: config.hostname,
            port,
          },
        });
        break;
      }

      case 'tor': {
        const port = Number(config.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error('Tor port is not set');
        }
        await saveConfig({
          tor: {
            port,
          },
        });
        break;
      }

      default:
        break;
    }
  }

  function checkConnectionsInBackground(): void {
    void networkStore
      .checkConnections()
      .catch(error => log.error('Connection check failed after proxy change', error));
  }

  async function handleSaveProxy(proxyData: ProxyForm) {
    try {
      const config = buildProxyConfig(proxyData);
      if (!config || config.type === 'none') {
        throw new Error('Unsupported proxy type');
      }

      await persistProxyConfig(config);
      checkConnectionsInBackground();

      $createNotice({
        type: 'success',
        content: t('settings.messages.save_success'),
      });
    } catch (e) {
      log.error('Error saving settings ', e);
      $createNotice({
        type: 'error',
        content: t('settings.messages.save_error'),
      });
    }
  }

  async function handleActivateProxy(
    proxyData: ProxyForm,
    options: { silent?: boolean } = {},
  ): Promise<ActivateResult> {
    try {
      const normalized: ProxyForm = {
        ...proxyData,
        hostname: normalizeHostname(proxyData.hostname),
        port: Number(proxyData.port),
      };

      let testOk = true;
      try {
        testOk =
          normalized.type === 'socks5'
            ? await testSocks5({ hostname: normalized.hostname, port: Number(normalized.port) })
            : normalized.type === 'tor'
              ? await testTor({ port: Number(normalized.port) })
              : true;
      } catch (error) {
        log.error('Proxy connection test failed with an exception', error);
        testOk = false;
      }

      if (!testOk) {
        const errorMsg = t('settings.network.proxy_test_error');
        if (!options.silent) {
          $createNotice({ type: 'error', content: errorMsg });
        }
        return { ok: false, error: errorMsg };
      }

      const activeProxy = buildProxyConfig(normalized);
      if (!activeProxy || activeProxy.type === 'none') {
        const errorMsg = t('settings.network.activate_error');
        if (!options.silent) {
          $createNotice({ type: 'error', content: errorMsg });
        }
        return { ok: false, error: errorMsg };
      }

      const result = await activate(activeProxy);
      if (!result.ok) {
        const errorMsg = t('settings.network.activate_error');
        if (!options.silent) {
          $createNotice({ type: 'error', content: errorMsg });
        }
        return { ok: false, error: errorMsg };
      }

      let saved = true;
      try {
        await persistProxyConfig(activeProxy);
      } catch (saveError) {
        saved = false;
        log.error('Error saving proxy config:', saveError);
        $createNotice({
          type: 'warning',
          content: t('settings.network.active_not_saved'),
        });
      }

      if (saved) {
        checkConnectionsInBackground();
        $createNotice({
          type: 'success',
          content: t('settings.network.activate_success'),
        });
      }

      return { ok: true };
    } catch (e) {
      log.error('Unexpected error handling proxy config:', e);
      const errorMsg = t('settings.network.activate_error');
      if (!options.silent) {
        $createNotice({ type: 'error', content: errorMsg });
      }
      return { ok: false, error: errorMsg };
    }
  }

  async function setUpProxy(selType: AvailableNetworks) {
    const setupValue: ProxyForm =
      selType === 'socks5'
        ? {
            type: 'socks5',
            hostname:
              saved.value.socks5?.hostname ?? (active.value.type === 'socks5' ? active.value.hostname : ''),
            port: saved.value.socks5?.port ?? (active.value.type === 'socks5' ? active.value.port : null),
          }
        : {
            type: 'tor',
            hostname: '',
            port: saved.value.tor?.port ?? (active.value.type === 'tor' ? (active.value.port ?? null) : null),
          };

    const res = await dialog.$openDialog<ProxyForm, 'activate' | 'save'>(SetProxy, {
      dialogProps: {
        title: t('dialog.settings_set_proxy.title', { netType: selType.toUpperCase() }),
        confirmButton: false,
        cancelButton: false,
      },
      data: {
        ...setupValue,
        onActivate: (form: ProxyForm) => handleActivateProxy(form, { silent: true }),
      },
    });

    if (res.event === 'save' && res.data) {
      await handleSaveProxy(res.data);
    }
  }

  async function changeNetwork(selected: AvailableNetworks) {
    try {
      if (selected === 'none') {
        await deactivate();
      } else {
        await setUpProxy(selected);
      }
    } catch (err) {
      log.error('Error setting proxy', err);
      $createNotice({
        type: 'error',
        content: t('settings.network.setup_error'),
      });
    }
  }

  async function deleteProxyConfig(type: ProxyType) {
    const { event } = await dialog.$openDialog<boolean>(ConfirmDeleteproxy, {
      dialogProps: {
        title: t('settings.network.section_title'),
        width: 300,
        confirmButtonText: t('settings.network.confirm_delete_ok'),
        cancelButtonText: t('settings.network.btn_cancel'),
        confirmButtonBackground: 'var(--error-fill-default)',
      },
    });
    if (event !== 'confirm') {
      return;
    }

    log.info(`Deleting "${type}" proxy setup`);
    try {
      await deleteConfig(type);
      $createNotice({
        type: 'success',
        content: t('settings.network.proxy_deleted'),
      });
    } catch (err) {
      log.error('Error deleting proxy ', err);
      $createNotice({
        type: 'error',
        content: t('settings.network.delete_proxy_error'),
      });
    }
  }

  return {
    setUpProxy,
    changeNetwork,
    isSupported,
    deleteProxyConfig,
  };
}
