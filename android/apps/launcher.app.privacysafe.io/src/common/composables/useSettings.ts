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
import { inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { storeToRefs } from 'pinia';
import {
  DIALOGS_KEY,
  DialogsPlugin,
  NOTIFICATIONS_KEY,
  NotificationsPlugin,
  type ThemeId,
} from '@v1nt1248/3nclient-lib/plugins';
import { useAppStore } from '@/common/store/app.store';
import { useAppsStore } from '@/common/store/apps.store';
import { SettingsJSON } from '@/common/store/app/ui-settings';
import { readImageFileIntoDataURL, selectOneImageFileWithDialog } from '../utils/image-files';
import TurnAutologinOn from '../dialogs/turn-autologin-on.vue';
import ConfirmWipeData from '../dialogs/confirm-wipe-data.vue';
import { AvailableLanguage } from '@/common/types';
import { makeLogger } from '@/common/utils/logger';

const log = makeLogger('Settings');

export function useSettings() {
  const { t, locale } = useI18n();
  const dialog = inject<DialogsPlugin>(DIALOGS_KEY)!;
  const appStore = useAppStore();
  const { updateSettings } = appStore;
  const { colorTheme, lang, allowShowingDevtool, customLogoSrc } = storeToRefs(appStore);

  const appsStore = useAppsStore();
  const { toggleAutoUpdate } = appsStore;
  const { autoUpdate } = storeToRefs(appsStore);

  const { $createNotice } = inject<NotificationsPlugin>(NOTIFICATIONS_KEY)!;

  async function updateAppConfig(appConfig: Partial<SettingsJSON>) {
    try {
      await updateSettings(appConfig);
      $createNotice({
        type: 'success',
        content: t('settings.messages.save_success'),
      });
    } catch (e) {
      log.error('Settings saving error', e);
      $createNotice({
        type: 'error',
        content: t('settings.messages.save_error'),
      });
    }
  }

  async function changeColorTheme(val: ThemeId) {
    if (colorTheme.value === val) {
      return;
    }

    await updateAppConfig({
      colorTheme: val,
    });
  }

  async function changeLang(val: AvailableLanguage) {
    if (lang.value === val) {
      return;
    }

    await updateAppConfig({
      lang: val,
    });
    locale.value = val;
  }

  /** Saves a setting without a success notice, telling the user only when it fails. */
  async function saveSettingQuietly(appConfig: Partial<SettingsJSON>) {
    try {
      await updateSettings(appConfig);
    } catch (e) {
      log.error('Settings saving error', e);
      $createNotice({
        type: 'error',
        content: t('settings.messages.save_error'),
      });
    }
  }

  async function changeAllowShowingDevtool(val: boolean) {
    await saveSettingQuietly({
      allowShowingDevtool: val,
    });
  }

  async function wipeDataFromDevice() {
    const platform = w3n.system.platform;
    if (!platform) {
      return;
    }
    const { event } = await dialog.$openDialog<boolean>(ConfirmWipeData, {
      dialogProps: {
        title: t('system.data_removal.confirm.title'),
        width: 300,
        confirmButtonText: t('system.data_removal.confirm.ok'),
        cancelButtonText: t('system.data_removal.confirm.cancel'),
        confirmButtonBackground: 'var(--error-fill-default)',
      },
    });
    if (event !== 'confirm') {
      return;
    }
    log.info('Wiping data from this device');
    try {
      await platform.wipeFromThisDevice();
    } catch (err) {
      log.error('Wiping data from this device failed', err);
    }
  }

  async function addCustomLogo() {
    const imgFile = await selectOneImageFileWithDialog(
      t('dialog.select-logo-file.title'),
      t('dialog.select-logo-file.btn'),
      t,
    );
    if (!imgFile) {
      return;
    }
    let customLogo: string;
    try {
      customLogo = await readImageFileIntoDataURL(imgFile);
    } catch (e) {
      log.error(`Reading custom logo file ${imgFile.name} failed`, e);
      $createNotice({
        type: 'error',
        content: t('settings.messages.save_error'),
      });
      return;
    }
    await saveSettingQuietly({ customLogo });
  }

  async function removeCustomLogo() {
    await saveSettingQuietly({
      customLogo: undefined,
    });
  }

  const autoLogin = ref(false);
  const autoLoginSetupOpened = ref(false);

  async function updateAutoLoginRef() {
    const userLogin = w3n.system.userLogin;
    if (!userLogin) {
      return;
    }
    try {
      autoLogin.value = await userLogin.isAutoLoginSet();
      log.debug(`Auto-login is ${autoLogin.value ? 'on' : 'off'}`);
    } catch (err) {
      log.error('Reading auto-login state failed', err);
    } finally {
      autoLoginSetupOpened.value = false;
    }
  }

  async function changeAutoLogin(enable: boolean) {
    log.info(`Turning auto-login ${enable ? 'on' : 'off'}`);
    if (enable) {
      autoLoginSetupOpened.value = true;

      const res = await dialog.$openDialog<string>(TurnAutologinOn, {
        dialogProps: {
          title: t('dialog.settings_dialog_autologin.title'),
        },
      });

      const { event, data } = res;

      if (event === 'confirm') {
        try {
          if (data) {
            await w3n.system.userLogin!.setAutoLogin(data, () => {
              /* empty */
            });
            $createNotice({
              type: 'success',
              content: t('settings.messages.autologin_set_success'),
            });
          }
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
        } catch (e) {
          $createNotice({
            type: 'error',
            content: t('settings.messages.autologin_password_wrong'),
          });
        } finally {
          updateAutoLoginRef();
        }
      } else {
        updateAutoLoginRef();
      }

      autoLoginSetupOpened.value = false;
    } else {
      try {
        await w3n.system.userLogin!.removeAutoLogin();
      } finally {
        updateAutoLoginRef();
      }
    }
  }

  updateAutoLoginRef();

  return {
    t,
    lang,
    changeLang,
    colorTheme,
    changeColorTheme,

    allowShowingDevtool,
    changeAllowShowingDevtool,

    autoUpdate,
    toggleAutoUpdate,

    customLogoSrc,
    addCustomLogo,
    removeCustomLogo,

    autoLogin,
    autoLoginSetupOpened,
    changeAutoLogin,

    wipeDataFromDevice,
  };
}
