/*
 Copyright (C) 2025 3NSoft Inc.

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
import { computed, defineAsyncComponent, inject, onBeforeMount, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { storeToRefs } from 'pinia';
import hasIn from 'lodash/hasIn';
import isEmpty from 'lodash/isEmpty';
import AppSettings from '@/components/dialogs/app-settings.vue';
import { useTutorialStore } from '@/store/tutorial.store';
import { useAppStore, useFsStore, useSyncQueueStore, useFavoriteStore } from '@/store';
import {
  DIALOGS_KEY,
  NOTIFICATIONS_KEY,
  THEME_KEY,
  VUEBUS_KEY,
  type DialogsPlugin,
  type NotificationsPlugin,
  type ThemePlugin,
  type VueBusPlugin,
} from '@v1nt1248/3nclient-lib/plugins';
import type { Ui3nResizeCbArg } from '@v1nt1248/3nclient-lib';
import { makeServiceCaller } from '@shared/utils/ipc/ipc-service-caller';
import {
  AppGlobalEvents,
  StorageConnectionStatusEvent,
  StorageEntityRenameEvent,
  StorageEventPayloadWithPath,
  StorageFavoritesUpdateEvent,
} from '@shared/types';
import type { StorageAppDenoService } from '@deno/types';
import forEach from 'lodash/forEach';
import { STUCK_SYNCHRONIZATION_TIME_CHECKING, USER_FS, USER_TRASH_FOLDER } from '@shared/constants';
import { appStorageSrv } from '@/services/services-provider';
import { createServiceHealthCheck } from '@/utils/service-health';
import { getWindowPathAfterRename } from '@/utils/path-after-rename';
import { getEntityNameAndParent } from '@shared/utils/fs-utils';
import { useNavigation } from '@/composables/useNavigation';
import { makeLogger } from '@shared/utils/logger';

const log = makeLogger('AppView');

export function useAppView() {
  const { t, locale } = useI18n();
  const { $emitter } = inject<VueBusPlugin<AppGlobalEvents>>(VUEBUS_KEY)!;
  const { $openDialog } = inject<DialogsPlugin>(DIALOGS_KEY)!;
  const tutorial = useTutorialStore();
  const { setTheme } = inject<ThemePlugin>(THEME_KEY)!;
  const notifications = inject<NotificationsPlugin>(NOTIFICATIONS_KEY)!;

  // Without the storage service nothing works and progress indicators spin forever,
  // so the user is told once to restart the app.
  const serviceHealth = createServiceHealthCheck({
    ping: () => appStorageSrv.getSyncQueue(),
    onUnavailable: reason => {
      log.error('The storage service does not answer. ', reason);
      notifications.$createNotice({
        type: 'error',
        withIcon: true,
        duration: 0,
        content: t('app.message.service_unavailable'),
      });
    },
  });

  const fsStore = useFsStore();

  const appStore = useAppStore();
  const {
    appVersion,
    user: me,
    connectivityStatus,
    commonLoading,
    customLogoSrc,
    lang,
    colorTheme,
  } = storeToRefs(appStore);
  const {
    getAppStorageSettings,
    readAndStartWatchingAppConfig,
    stopWatchingAppConfig,
    getAppVersion,
    getUser,
    getConnectivityStatus,
    setConnectivityStatus,
    stopConnectivityWatch,
    setAppWindowSize,
  } = appStore;

  const syncQueueStore = useSyncQueueStore();
  const { downloadProcesses, uploadProcesses, syncQueue } = storeToRefs(syncQueueStore);
  const {
    onUpdateQueue,
    onUpsertQueueItem,
    onRemoveQueueItem,
    upsertProcess,
    removeProcess,
    getRootFolderSyncStatus,
  } = syncQueueStore;

  const { setFavoriteFolderListValue } = useFavoriteStore();

  const {
    isSplittedMode,
    window1FsId,
    window1RootFolderId,
    window1FolderPath,
    window2FsId,
    window2RootFolderId,
    window2FolderPath,
    navigateToRouteSingle,
    navigateToRouteDouble,
  } = useNavigation();

  const appElement = ref<HTMLDivElement | null>(null);

  const isFillingUpSyncQueue = ref(false);

  const connectivityStatusText = computed(() =>
    connectivityStatus.value === 'online' ? 'app.status.online' : 'app.status.offline',
  );

  const resizeObserver = new ResizeObserver(entries => {
    for (const entry of entries) {
      const { contentRect, target } = entry;
      const { className } = target;
      const { width, height } = contentRect;
      if (className === 'app') {
        setAppWindowSize({ width, height });
      }
    }
  });

  // Applying of the system level ui-settings is kept in one place: the store
  // holds values, while the theme plugin and i18n are driven by these watchers.
  watch(colorTheme, id => setTheme(id), { immediate: true });
  watch(lang, value => (locale.value = value), { immediate: true });

  function windowPathAfterRename(windowIndex: 1 | 2, renaming: StorageEntityRenameEvent['payload']): string | null {
    const fsId = windowIndex === 1 ? window1FsId.value : window2FsId.value;
    if (fsId !== USER_FS) {
      return null;
    }

    const rootFolderId = windowIndex === 1 ? window1RootFolderId.value : window2RootFolderId.value;
    const windowPath = (windowIndex === 1 ? window1FolderPath.value : window2FolderPath.value) || '';
    return getWindowPathAfterRename({
      windowPath,
      basePath: rootFolderId === USER_TRASH_FOLDER ? (fsStore.trashFolderName ?? '') : '',
      parentPath: renaming.path,
      oldName: renaming.oldName,
      newName: renaming.newName,
    });
  }

  /**
   * A window showing a renamed folder (or a folder inside it) follows it to the new path.
   * Otherwise it stays on the old path, and a new file or folder created there makes a new
   * folder with the old name.
   */
  async function followRenamedFolder(renaming: StorageEntityRenameEvent['payload']) {
    const path = windowPathAfterRename(1, renaming);
    const path2 = isSplittedMode.value ? windowPathAfterRename(2, renaming) : null;
    if (path === null && path2 === null) {
      return;
    }

    if (isSplittedMode.value) {
      await navigateToRouteDouble({
        query: {
          ...(path !== null && { path }),
          ...(path2 !== null && { path2 }),
        },
        replace: true,
      });
    } else {
      await navigateToRouteSingle({ query: { path: path! }, replace: true });
    }
    // the info block may show an entity by its old path
    $emitter.emit('click:breadcrumb', void 0);
  }

  async function appExit() {
    w3n.closeSelf!();
  }

  watch(
    () => tutorial.settingsOpen,
    async open => {
      if (open) {
        await openAppSettings(true);
        if (tutorial.settingsOpen) {
          tutorial.dismiss();
        }
      }
    },
  );

  async function openAppSettings(forTutorial = false) {
    await $openDialog<undefined>(AppSettings, {
      forTutorial,
      dialogProps: {
        title: `${t('app.title')} ${t('app.settings.title')}`,
        icon: {
          icon: 'outline-settings',
          size: 16,
        },
        width: 560,
        cssStyle: { borderRadius: '24px', maxHeight: '95%' },
        contentCssStyle: { borderRadius: '24px' },
        confirmButton: false,
        cancelButton: false,
        closeOnClickOverlay: false,
      },
    });
  }

  function onResize(value: Ui3nResizeCbArg) {
    setAppWindowSize({ width: value.width, height: value.contentHeight });
  }

  let st1: ReturnType<typeof setInterval>;
  let stopWatchingStorageEvents: (() => void) | undefined;
  let closeStorageEventsConnection: (() => void) | undefined;
  onBeforeMount(async () => {
    try {
      await Promise.all([
        getAppStorageSettings(),
        fsStore.initializeFsItems(),
        getAppVersion().catch(err => log.error('Loading app version failed. ', err)),
        getUser().catch(err => log.error('Loading user failed. ', err)),
        getConnectivityStatus().catch(err => log.error('Checking connectivity failed. ', err)),
        readAndStartWatchingAppConfig(),
      ]);

      const storageSrvConnection = await w3n.rpc!.thisApp!('AppStorageInternal');
      const storageSrv = makeServiceCaller(storageSrvConnection, [], ['watchEvent']) as StorageAppDenoService;
      closeStorageEventsConnection = () => storageSrvConnection.close();
      stopWatchingStorageEvents = storageSrv.watchEvent({
        next: async eventObj => {
          const { event, payload } = eventObj;
          const path = hasIn(payload, 'path')
            ? (payload as StorageEventPayloadWithPath).path === '.'
              ? ''
              : (payload as StorageEventPayloadWithPath).path.replace('./', '')
            : null;

          switch (event) {
            case 'connectivity:change': {
              const { isOnline } = payload as StorageConnectionStatusEvent['payload'];
              setConnectivityStatus(isOnline);
              break;
            }

            case 'favorites:update': {
              const { favorites } = payload as StorageFavoritesUpdateEvent['payload'];
              setFavoriteFolderListValue(favorites);
              break;
            }

            case 'sync_queue:update': {
              const { syncQueue: queueFromEvent } = payload;
              onUpdateQueue(Object.values(queueFromEvent));
              isFillingUpSyncQueue.value = !isEmpty(syncQueue.value);
              break;
            }

            case 'sync_queue:item:add': {
              const { item } = payload;
              onUpsertQueueItem(item);
              isFillingUpSyncQueue.value = !isEmpty(syncQueue.value);
              break;
            }

            case 'sync_queue:item:remove': {
              const { path } = payload;
              onRemoveQueueItem(path);
              isFillingUpSyncQueue.value = !isEmpty(syncQueue.value);
              break;
            }

            case 'sync_queue:item:update': {
              const { item } = payload;
              onUpsertQueueItem(item);
              isFillingUpSyncQueue.value = !isEmpty(syncQueue.value);
              break;
            }

            case 'upload:start': {
              upsertProcess({ action: 'upload', path: path!, value: 0 });
              break;
            }

            case 'upload:progress': {
              upsertProcess({ action: 'upload', path: path!, value: payload.progress });
              break;
            }
            case 'upload:end': {
              removeProcess({ action: 'upload', path: path! });
              if ((!path && typeof path === 'string') || path === 'root') {
                await getRootFolderSyncStatus('root');
              } else if (path && path === fsStore.trashFolderName) {
                await getRootFolderSyncStatus('trash');
              }
              break;
            }

            case 'download:start': {
              upsertProcess({ action: 'download', path: path!, value: 0 });
              break;
            }

            case 'download:progress': {
              upsertProcess({ action: 'download', path: path!, value: payload.progress });
              break;
            }

            case 'download:end': {
              removeProcess({ action: 'download', path: path! });
              break;
            }

            case 'adoptRemote:start': {
              upsertProcess({ action: 'adoptRemote', path: path!, value: true });
              break;
            }

            case 'adoptRemote:end': {
              removeProcess({ action: 'adoptRemote', path: path! });
              if ((!path && typeof path === 'string') || path === 'root') {
                await getRootFolderSyncStatus('root');
              } else if (path && path === fsStore.trashFolderName) {
                await getRootFolderSyncStatus('trash');
              }
              if (payload.isNecessaryReread) {
                $emitter.emit('refresh:data', { path: path! });
              }
              break;
            }

            case 'arose:conflict': {
              if ((!path && typeof path === 'string') || path === 'root') {
                await getRootFolderSyncStatus('root');
              } else if (path && path === fsStore.trashFolderName) {
                await getRootFolderSyncStatus('trash');
              }

              if (
                (!path && typeof path === 'string') ||
                path === 'root' ||
                (path && path === fsStore.trashFolderName)
              ) {
                const component = defineAsyncComponent(
                  () => import('@/components/dialogs/resolve-conflicts-dialog/resolve-conflicts-dialog.vue'),
                );
                await $openDialog<boolean>(component, {
                  paths: [path || ''],
                  dialogProps: {
                    title: '',
                    width: 960,
                    cssStyle: { borderRadius: '24px' },
                    contentCssStyle: { borderRadius: '24px' },
                    confirmButton: false,
                    cancelButton: false,
                    closeOnClickOverlay: false,
                  },
                });
                $emitter.emit('refresh:data', { path: '', withoutVerify: true });
              } else if (path) {
                // the window showing the folder shows the banner, its parent shows the new status
                $emitter.emit('sync:conflict', { path });
                $emitter.emit('refresh:data', { path: getEntityNameAndParent(path).parentFolder });
              }

              break;
            }

            case 'entity:rename': {
              await followRenamedFolder(payload as StorageEntityRenameEvent['payload']);
              break;
            }

            case 'sync:error': {
              log.error('The storage service reports a sync error. ', payload);
              break;
            }
          }
        },
        error: e => {
          log.error('🔥 Error watching storage events. ', e);
          serviceHealth.reportFailure(e);
        },
        complete: () => storageSrvConnection.close(),
      });
      serviceHealth.start();

      // Hides progress indicators that got no events for a long time. The sync
      // queue itself is managed by the Deno service: removing an item here would
      // silently drop a slow upload (e.g. one paused while offline).
      st1 = setInterval(() => {
        forEach(Object.fromEntries(uploadProcesses.value), (data, path) => {
          if (Date.now() - data.lastUpdate > STUCK_SYNCHRONIZATION_TIME_CHECKING) {
            removeProcess({ action: 'upload', path });
          }
        });

        forEach(Object.fromEntries(downloadProcesses.value), (data, path) => {
          if (Date.now() - data.lastUpdate > STUCK_SYNCHRONIZATION_TIME_CHECKING) {
            removeProcess({ action: 'download', path });
          }
        });
      }, 60000);
    } catch (e) {
      log.error('🔥 Error while mounted the app. ', e);
      throw e;
    }
  });

  onMounted(() => {
    if (appElement.value) {
      const { width, height } = appElement.value.getBoundingClientRect();
      setAppWindowSize({ width, height });
      resizeObserver.observe(appElement.value as Element);
    }
  });

  onBeforeUnmount(() => {
    tutorial.cleanup();
    stopWatchingAppConfig();
    resizeObserver.disconnect();
    // first: closing the connection below must not be reported as an unavailable service
    serviceHealth.stop();
    stopWatchingStorageEvents?.();
    closeStorageEventsConnection?.();
    stopConnectivityWatch();

    if (st1) {
      clearInterval(st1);
    }
  });

  return {
    appElement,
    appVersion,
    me,
    customLogoSrc,
    connectivityStatus,
    connectivityStatusText,
    commonLoading,
    isFillingUpSyncQueue,
    onResize,
    openAppSettings,
    appExit,
  };
}
