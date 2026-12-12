/*
 Copyright (C) 2024 - 2025 3NSoft Inc.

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
import { ref } from 'vue';
import { defineStore } from 'pinia';
import { SystemSettings, getActiveTheme, type SettingsJSON } from '@/utils/ui-settings';
import type { Nullable } from '@v1nt1248/3nclient-lib';
import type { ThemeId } from '@v1nt1248/3nclient-lib/plugins';
import type {
  AvailableLanguage,
  ConnectivityStatus,
  AppConfig,
  StorageAppSettings,
  StorageAppConfig,
} from '@shared/types';
import { getOperatingSystem, type OperatingSystem } from '@shared/utils/operating-system';
import { blobFromDataURL } from '@/utils/image-files';
import { getStorageFolderSettings } from '@shared/constants';
import { appStorageSrv } from '@/services/services-provider';
import { useI18n } from 'vue-i18n';
import { makeLogger, setDebugLogging } from '@shared/utils/logger';

const log = makeLogger('AppStore');

export const useAppStore = defineStore('app', () => {
  const appVersion = ref<string>('');
  const connectivityStatus = ref<string>('offline');
  const user = ref<Nullable<string>>(null);
  const lang = ref<AvailableLanguage>('en');
  const colorTheme = ref<ThemeId>('dark');
  const customLogoSrc = ref<string>();
  const appWindowSize = ref<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const operatingSystem = ref<OperatingSystem>(getOperatingSystem());

  const appStorageSettings = ref<StorageAppSettings>(getStorageFolderSettings());
  const storageSettingsStatus = ref<'loading' | 'retrying' | 'ready' | 'error'>('loading');
  const commonLoading = ref<boolean>(false);
  const { locale } = useI18n();

  async function getAppVersion() {
    const v = await w3n.myVersion();
    if (v) {
      appVersion.value = v;
    }
  }

  async function getConnectivityStatus() {
    const status = await w3n.connectivity!.isOnline();
    if (status) {
      const parsedStatus = status.split('_');
      connectivityStatus.value = parsedStatus[0] as ConnectivityStatus;
    }
  }

  function setConnectivityStatus(value: boolean) {
    connectivityStatus.value = value ? 'online' : 'offline';
  }

  async function getUser() {
    user.value = await w3n.mailerid!.getUserId();
  }

  function setAppWindowSize({ width = 0, height = 0 }) {
    appWindowSize.value = {
      ...appWindowSize.value,
      ...(width && { width }),
      ...(height && { height }),
    };
  }

  function setCommonLoading(value: boolean) {
    commonLoading.value = value;
  }

  function setLang(value: AvailableLanguage) {
    lang.value = value;
    locale.value = value;
  }

  function setColorTheme(theme: ThemeId) {
    colorTheme.value = theme;
  }

  async function setCustomLogo(dataURL: AppConfig['customLogo']): Promise<void> {
    // the previous logo's object URL keeps its blob in memory until revoked
    if (customLogoSrc.value) {
      URL.revokeObjectURL(customLogoSrc.value);
    }

    if (dataURL) {
      try {
        const imgBlob = blobFromDataURL(dataURL);
        customLogoSrc.value = URL.createObjectURL(imgBlob);
      } catch (err) {
        log.error(`Parsing dataURL with customLogo throws error:`, err);
      }
    } else {
      customLogoSrc.value = undefined;
    }
  }

  let unsubFromConfigWatch: (() => void) | undefined = undefined;

  /**
   * The app's "developer mode" flag doubles as the switch for diagnostic
   * logging (see shared/utils/logger.ts). It is watched here, so that turning
   * it on in the launcher takes effect without restarting the window.
   */
  function applyDebugLoggingFlag(config: Partial<SettingsJSON>): void {
    setDebugLogging(!!config.allowShowingDevtool);
  }

  async function readAndStartWatchingAppConfig(): Promise<void> {
    try {
      const config = await SystemSettings.makeResourceReader();
      const settings = await config.getAll();
      const { lang, colorTheme, customLogo } = settings;
      applyDebugLoggingFlag(settings);
      setLang(lang);
      setColorTheme(getActiveTheme(colorTheme));
      setCustomLogo(customLogo);
      unsubFromConfigWatch = config.watchConfig({
        next: appConfig => {
          const { lang, colorTheme, customLogo } = appConfig;
          // watchConfig hands over the whole settings file, typed narrower.
          applyDebugLoggingFlag(appConfig as Partial<SettingsJSON>);
          setLang(lang);
          setColorTheme(getActiveTheme(colorTheme));
          setCustomLogo(customLogo);
        },
      });
    } catch (e) {
      log.error('Load the app config error: ', e);
    }
  }

  function stopWatchingAppConfig() {
    unsubFromConfigWatch?.();
    unsubFromConfigWatch = undefined;
  }

  async function readStorageConfig(): Promise<StorageAppConfig> {
    try {
      const saved = await appStorageSrv.loadConfigFile();
      if (!saved) {
        throw new Error('Cannot read Storage settings');
      }
      return saved;
    } catch (err) {
      storageSettingsStatus.value = 'error';
      throw err;
    }
  }

  async function getAppStorageSettings(): Promise<StorageAppConfig | undefined> {
    if (storageSettingsStatus.value !== 'loading') {
      storageSettingsStatus.value = 'retrying';
    }
    try {
      const saved = await readStorageConfig();
      appStorageSettings.value = getStorageFolderSettings(saved);
      storageSettingsStatus.value = 'ready';
      return { ...saved, ...appStorageSettings.value };
    } catch (err) {
      log.error('Loading Storage settings failed. ', err);
    }
  }

  let pendingSettingsWrite = Promise.resolve();

  function setAppStorageSettings(field: keyof ReturnType<typeof getStorageFolderSettings>, value: boolean) {
    const write = pendingSettingsWrite.then(async () => {
      if (storageSettingsStatus.value !== 'ready') {
        throw new Error('Storage settings are unavailable');
      }
      const saved = await readStorageConfig();
      const settings = { ...getStorageFolderSettings(saved), [field]: value };
      await appStorageSrv.saveConfigFile({ ...saved, ...settings });
      appStorageSettings.value = settings;
    });
    pendingSettingsWrite = write.catch(err => {
      log.error('Update Storage settings failed. ', err);
    });
    return write;
  }

  return {
    appVersion,
    operatingSystem,
    connectivityStatus,
    user,
    lang,
    colorTheme,
    customLogoSrc,
    appWindowSize,
    appStorageSettings,
    storageSettingsStatus,
    commonLoading,
    getAppVersion,
    getConnectivityStatus,
    getUser,
    setConnectivityStatus,
    setAppWindowSize,
    setCommonLoading,
    setLang,
    setColorTheme,
    setCustomLogo,
    readAndStartWatchingAppConfig,
    stopWatchingAppConfig,
    getAppStorageSettings,
    setAppStorageSettings,
  };
});
