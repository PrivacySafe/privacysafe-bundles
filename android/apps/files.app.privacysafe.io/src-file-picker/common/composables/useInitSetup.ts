import { inject, onBeforeMount, onBeforeUnmount } from 'vue';
import { useI18n } from 'vue-i18n';
import { THEME_KEY, type ThemePlugin } from '@v1nt1248/3nclient-lib/plugins';
import { SystemSettings, getActiveTheme, type SettingsJSON } from '@/utils/ui-settings';
import type { AvailableLanguage } from '@shared/types';
import { makeLogger, setDebugLogging } from '@shared/utils/logger';

const log = makeLogger('Picker');

/**
 * Loads app config (lang, theme) and subscribes to live changes.
 *
 * The picker is a standalone component, launched by other apps, so it reads
 * ui-settings on its own and doesn't touch the main app's store.
 */
export function useInitSetup() {
  const { locale } = useI18n();
  const { setTheme } = inject<ThemePlugin>(THEME_KEY)!;

  let unwatch: (() => void) | undefined;

  function applyLang(lang: AvailableLanguage) {
    locale.value = lang;
  }

  /**
   * The launcher's "developer mode" flag is the switch for diagnostic logging
   * (see shared/utils/logger.ts); followed here, so that it takes effect in an
   * open picker too.
   */
  function applyDebugLoggingFlag(config: Partial<SettingsJSON>): void {
    setDebugLogging(!!config.allowShowingDevtool);
  }

  onBeforeMount(async () => {
    try {
      const config = await SystemSettings.makeResourceReader();
      const settings = await config.getAll();
      const { lang, colorTheme } = settings;
      applyDebugLoggingFlag(settings);
      applyLang(lang);
      setTheme(getActiveTheme(colorTheme));

      // watchConfig's return value IS the unsubscribe fn...not a
      // subscription object. See shared/types/app.types.ts AppConfigs.
      unwatch = config.watchConfig({
        next: appConfig => {
          const { lang, colorTheme } = appConfig;
          // watchConfig hands over the whole settings file, typed narrower.
          applyDebugLoggingFlag(appConfig as Partial<SettingsJSON>);
          applyLang(lang);
          setTheme(getActiveTheme(colorTheme));
        },
      });
    } catch (e) {
      // UI settings are non-fatal for the picker. Keep the current/default
      // configuration and allow file selection to remain available.
      log.error('🔥 Error while loading picker app config. ', e);
    }
  });

  onBeforeUnmount(() => {
    unwatch?.();
  });
}
