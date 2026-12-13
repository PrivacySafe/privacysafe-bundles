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
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { ActiveProxy, ProxyType, SavedProxies, ConnectionStatus } from '@/common/types';
import {
  getActive,
  isSupported,
  testSocks5,
  testTor,
  applySocks5,
  applyTor,
  applyNone,
} from '@/common/services/network-service';
import { SettingsJSON, makeAppConfigsInternal } from '@/common/store/app/ui-settings';
import { useAppStore } from '@/common/store/app.store';
import { makeLogger } from '@/common/utils/logger';
import { SingleProc } from '@v1nt1248/3nclient-lib/utils';

export const useNetworkStore = defineStore('network', () => {
  const supported = ref<boolean>(false);
  const active = ref<ActiveProxy>({ type: 'none' });
  const saved = ref<SavedProxies>({});
  const status = ref<Record<ProxyType, ConnectionStatus>>({
    socks5: 'unknown',
    tor: 'unknown',
  });
  const appStore = useAppStore();
  const log = makeLogger('AppSettings');

  const CACHE_MS = 5 * 60 * 1000; // 5 minutes
  let lastCheckedAt: number | null = null;
  let checkPromise: Promise<void> | null = null;
  let configVersion = 0;

  let syncSeq = 0;
  const statusGen: Record<ProxyType, number> = {
    socks5: 0,
    tor: 0,
  };

  const syncProc = new SingleProc();
  async function withBusy<T>(fn: () => Promise<T>): Promise<T> {
    return await syncProc.startOrChain(() => fn());
  }

  async function _syncActive(): Promise<void> {
    const currentSeq = ++syncSeq;
    const platformActive = await getActive();

    if (currentSeq !== syncSeq) {
      return;
    }

    active.value = platformActive;
  }

  async function syncActiveAfterApply(applied: ActiveProxy): Promise<void> {
    try {
      await _syncActive();
    } catch (error) {
      log.error('Failed to read active proxy after applying it', error);
      active.value = applied;
    }
  }

  async function _getSavedProxies(): Promise<void> {
    const config = await makeAppConfigsInternal();
    const { socks5, tor } = await config.getAll();
    saved.value = {
      socks5,
      tor,
    };
  }

  async function _saveConfig(appConfig: Partial<SettingsJSON>): Promise<void> {
    const next = await appStore.updateSettings(appConfig);
    saved.value = {
      socks5: next.socks5,
      tor: next.tor,
    };

    configVersion++;
    lastCheckedAt = null;

    if ('socks5' in appConfig) {
      setStatus('socks5', 'unknown');
    }
    if ('tor' in appConfig) {
      setStatus('tor', 'unknown');
    }

    try {
      await _syncActive();
    } catch (error) {
      log.error('Failed to read active proxy after saving settings', error);
    }
  }

  async function syncActive(): Promise<void> {
    return withBusy(() => _syncActive());
  }

  async function getSavedProxies(): Promise<void> {
    return withBusy(() => _getSavedProxies());
  }

  let initPromise: Promise<void> | null = null;

  function init(): Promise<void> {
    if (!initPromise) {
      initPromise = doInit().catch(e => {
        initPromise = null;
        throw e;
      });
    }
    return initPromise;
  }

  async function doInit(): Promise<void> {
    try {
      await withBusy(async () => {
        supported.value = isSupported();
        if (!supported.value) {
          return;
        }

        await _getSavedProxies();
        await _syncActive();
      });

      if (supported.value) {
        await checkConnections();
      }
    } catch (error: unknown) {
      initPromise = null;
      log.error('Initialization failed:', error);
      if (status.value.socks5 === 'checking') {
        setStatus('socks5', 'unknown');
      }
      if (status.value.tor === 'checking') {
        setStatus('tor', 'unknown');
      }
    }
  }

  async function refresh(): Promise<void> {
    await init();
    if (!supported.value) {
      return;
    }

    try {
      await _syncActive();
    } catch (error) {
      log.error('Failed to read active proxy during refresh', error);
    }

    const isStale = lastCheckedAt === null || Date.now() - lastCheckedAt > CACHE_MS;
    if (isStale) {
      await checkConnections();
    }
  }

  async function saveConfig(appConfig: Partial<SettingsJSON>): Promise<void> {
    return withBusy(() => _saveConfig(appConfig));
  }

  async function deleteConfig(type: ProxyType): Promise<void> {
    return withBusy(async () => {
      try {
        await _syncActive();
      } catch (error) {
        log.error('Failed to sync active proxy before deleting a config', error);
        throw error;
      }

      if (active.value.type === type) {
        throw new Error(`Cannot delete "${type}" configuration while it is active.`);
      }

      if (type === 'socks5') {
        await _saveConfig({ socks5: undefined });
      } else if (type === 'tor') {
        await _saveConfig({ tor: undefined });
      }
    });
  }

  async function activate(setupType: ActiveProxy): Promise<{ ok: true } | { ok: false; reason: 'apply_failed' }> {
    return withBusy(async () => {
      const applied: ActiveProxy =
        setupType.type === 'tor'
          ? {
              type: 'tor',
              port: Number(setupType.port),
            }
          : setupType;

      try {
        switch (applied.type) {
          case 'socks5': {
            await applySocks5(applied);
            await syncActiveAfterApply(applied);
            setStatus('socks5', 'ok');
            break;
          }

          case 'tor': {
            await applyTor({ port: Number(applied.port) });
            await syncActiveAfterApply(applied);
            setStatus('tor', 'ok');
            break;
          }

          default:
            return { ok: true };
        }

        return { ok: true };
      } catch (error) {
        log.error('Error activating proxy ', error);
        if (applied.type === 'socks5' || applied.type === 'tor') {
          setStatus(applied.type, 'unknown');
          lastCheckedAt = null;
        }
        return { ok: false, reason: 'apply_failed' };
      }
    });
  }

  async function deactivate(): Promise<void> {
    return withBusy(async () => {
      await applyNone();
      active.value = { type: 'none' };
    });
  }

  async function checkConnections(): Promise<void> {
    if (checkPromise) {
      return checkPromise;
    }

    const startedVersion = configVersion;
    const run = (async () => {
      try {
        const tasks: Promise<void>[] = [];
        if (saved.value?.socks5) {
          const { hostname, port } = saved.value.socks5;
          tasks.push(
            checkOne('socks5', async () => {
              try {
                return await testSocks5({ hostname, port });
              } catch (error) {
                log.error('SOCKS5 test threw an exception:', error);
                return false;
              }
            }),
          );
        } else {
          setStatus('socks5', 'unknown');
        }

        if (saved.value?.tor) {
          const { port } = saved.value.tor;
          tasks.push(
            checkOne('tor', async () => {
              try {
                return await testTor({ port });
              } catch (error) {
                log.error('Tor test threw an exception:', error);
                return false;
              }
            }),
          );
        } else {
          setStatus('tor', 'unknown');
        }

        await Promise.allSettled(tasks);
        if (startedVersion === configVersion) {
          lastCheckedAt = Date.now();
        }
      } catch (error) {
        log.error('Connection check failed:', error);
      } finally {
        checkPromise = null;
      }

      if (startedVersion !== configVersion) {
        lastCheckedAt = null;
        void checkConnections();
      }
    })();

    checkPromise = run;
    return run;
  }

  function setStatus(type: ProxyType, value: ConnectionStatus): void {
    statusGen[type]++;
    status.value[type] = value;
  }

  async function checkOne(type: ProxyType, test: () => Promise<boolean>) {
    const gen = ++statusGen[type];
    status.value[type] = 'checking';
    let ok = false;
    try {
      ok = await test();
    } catch (e) {
      log.error('Error testing proxy ', e);
    }
    if (gen === statusGen[type]) {
      status.value[type] = ok ? 'ok' : 'fail';
    }
  }

  return {
    supported,
    active,
    saved,
    status,
    refresh,
    init,
    syncActive,
    saveConfig,
    activate,
    deactivate,
    deleteConfig,
    getSavedProxies,
    isSupported,
    checkConnections,
    testSocks5,
    testTor,
  };
});
