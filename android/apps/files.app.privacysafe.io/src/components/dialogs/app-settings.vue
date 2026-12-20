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
  import { ref, watch } from 'vue';
  import { useI18n } from 'vue-i18n';
  import { storeToRefs } from 'pinia';
  import {
    Ui3nButton,
    Ui3nDialog,
    Ui3nSwitch,
    type Ui3nDialogComponentProps,
    type Ui3nDialogEvent,
  } from '@v1nt1248/3nclient-lib';
  import { useTutorialStore } from '@/store/tutorial.store';
  import { useAppStore } from '@/store';

  const props = defineProps<{
    forTutorial?: boolean;
    dialogProps?: Ui3nDialogComponentProps<boolean>;
  }>();
  const emits = defineEmits<{
    (event: 'action', value: { event: Ui3nDialogEvent }): void;
  }>();

  const { t } = useI18n();

  const tutorial = useTutorialStore();
  watch(
    () => tutorial.settingsOpen,
    open => {
      if (props.forTutorial && !open) {
        emits('action', { event: 'close' });
      }
    },
  );

  const sections = [
    {
      title: 'app.settings.label.user',
      target: 'userFolders',
      rows: [
        { label: 'app.settings.label.local', field: 'localFoldersDisplaying' },
        { label: 'app.settings.label.device', field: 'deviceFoldersDisplaying' },
      ],
    },
    {
      title: 'app.settings.label.system',
      target: 'systemFolders',
      rows: [
        { label: 'app.settings.label.synced', field: 'systemSyncedFoldersDisplaying' },
        { label: 'app.settings.label.local', field: 'systemLocalFoldersDisplaying' },
        { label: 'app.settings.label.device', field: 'systemDeviceFoldersDisplaying' },
      ],
    },
  ] as const;

  const appStore = useAppStore();
  const { appStorageSettings, storageSettingsStatus } = storeToRefs(appStore);
  const failedSaves = ref(0);
  const saving = ref(false);

  type FolderSetting = (typeof sections)[number]['rows'][number]['field'];

  async function changeSettingItem(field: FolderSetting, value: boolean) {
    if (props.forTutorial || saving.value) {
      return;
    }
    saving.value = true;
    try {
      await appStore.setAppStorageSettings(field, value);
    } catch {
      // Reset the switch's internal value to the last saved preference.
      failedSaves.value += 1;
      appStore.$createNotice({ type: 'error', withIcon: true, content: t('app.settings.save_error') });
    } finally {
      saving.value = false;
    }
  }
</script>

<template>
  <ui3n-dialog
    v-bind="dialogProps"
    :class="$style.dialog"
    @action="emits('action', $event)"
  >
    <template #body>
      <div :class="$style.appSettings">
        <div
          v-if="!forTutorial && storageSettingsStatus === 'error'"
          role="alert"
        >
          <p>{{ t('app.settings.load_error') }}</p>
          <ui3n-button @click="appStore.getAppStorageSettings()">
            {{ t('app.settings.retry') }}
          </ui3n-button>
        </div>
        <section
          v-for="section in sections"
          :key="section.title"
          :data-tutorial="forTutorial ? section.target : undefined"
        >
          <h2 :class="$style.heading">
            {{ t(section.title) }}
          </h2>
          <div
            v-for="row in section.rows"
            :key="row.field"
            :class="$style.row"
          >
            <span :class="$style.label">{{ t(row.label) }}</span>
            <div :class="$style.value">
              <span :class="$style.text">{{ t('app.settings.label.off') }}</span>
              <ui3n-switch
                :key="failedSaves"
                size="16"
                :model-value="!!appStorageSettings[row.field]"
                :disabled="forTutorial || storageSettingsStatus !== 'ready' || saving"
                @change="changeSettingItem(row.field, $event)"
              />
              <span :class="$style.text">{{ t('app.settings.label.on') }}</span>
            </div>
          </div>
        </section>
      </div>
    </template>
  </ui3n-dialog>
</template>

<style lang="scss" module>
  .dialog {
    max-width: calc(100vw - 2 * var(--spacing-m));
    box-sizing: border-box;
  }

  .appSettings {
    display: grid;
    gap: var(--spacing-m);
    padding: var(--spacing-m);
  }

  .heading {
    margin: 0;
    padding-bottom: var(--spacing-s);
    border-bottom: 1px solid var(--color-border-block-primary-default);
    font-size: var(--font-14);
    font-weight: 600;
    color: var(--color-text-control-primary-default);
  }

  .row {
    display: flex;
    width: 100%;
    min-height: var(--spacing-xl);
    gap: var(--spacing-s);
    justify-content: space-between;
    align-items: center;

    &:not(:last-child) {
      border-bottom: 1px solid var(--color-border-block-primary-default);
    }
  }

  .label {
    font-size: var(--font-14);
    font-weight: 500;
    line-height: var(--font-20);
    color: var(--color-text-control-primary-default);
  }

  .value {
    position: relative;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: var(--spacing-s);
  }

  .text {
    font-size: var(--font-12);
    font-weight: 500;
    color: var(--color-text-control-primary-default);
  }
</style>
