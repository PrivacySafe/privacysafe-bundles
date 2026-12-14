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
import { computed, defineAsyncComponent, inject, onBeforeMount, provide, ref, watchEffect } from 'vue';
import { useI18n } from 'vue-i18n';
import { storeToRefs } from 'pinia';
import { DIALOGS_KEY, type DialogsPlugin, VUEBUS_KEY, type VueBusPlugin } from '@v1nt1248/3nclient-lib/plugins';
import type { Nullable } from '@v1nt1248/3nclient-lib';
import { getFsRootDisplayName } from '@shared/utils/fs-grouping';
import { groupStorageFsRoots } from '@/utils/group-storage-fs-roots';
import { formatPath } from '@shared/utils/various';
import { joinEntityPath } from '@shared/utils/fs-utils/entity-name';
import { appStorageSrv } from '@/services/services-provider';
import { type CreateLinkDialogData, getCreateLinkErrorKey } from '@/utils/create-link';
import { useNavigation } from '@/composables/useNavigation';
import { useAppStore, useFsStore, useFavoriteStore, useRunModeInfoStore } from '@/store';
import { APP_ROUTES, USER_FS } from '@shared/constants';
import type {
  AppGlobalEvents,
  FavoriteFolder,
  FsEntityInfoProps,
  FsEntityInfoProvideProps,
  RootFsFolderView,
} from '@shared/types';
import UpdateFolderNameDialog from '@/components/dialogs/update-folder-name-dialog.vue';
import { makeLogger } from '@shared/utils/logger';

const log = makeLogger('Dashboard');

export function useDashboard() {
  const { t, te } = useI18n();
  const bus = inject<VueBusPlugin<AppGlobalEvents>>(VUEBUS_KEY)!;
  const dialogs = inject<DialogsPlugin>(DIALOGS_KEY)!;

  const { route, router, window1RootFolderId, window2RootFolderId, navigateToRouteSingle, navigateToRouteDouble } =
    useNavigation();

  const appStore = useAppStore();
  const { storageSettingsStatus } = storeToRefs(appStore);

  const fsStore = useFsStore();
  const { fsFolderList, fsAvailableFolderList, fsRootsStatus } = storeToRefs(fsStore);
  const { isEntityPresent, makeFolder, uploadOsFiles, removeFavoriteFolderFromList, getFs } = fsStore;

  const favoriteStore = useFavoriteStore();
  const { processedFavoriteFolders } = storeToRefs(favoriteStore);
  const { setFavoriteFolderListValue, getFavoriteFolderList } = favoriteStore;

  const runModeInfoStore = useRunModeInfoStore();
  const { processedPath, currentFsId, parentSelectedFolder } = storeToRefs(runModeInfoStore);

  const groupedFsFolders = computed(() => groupStorageFsRoots(fsAvailableFolderList.value));
  const userFsFolders = computed(() => groupedFsFolders.value.userFsFolders);
  const fsCategories = computed(() => groupedFsFolders.value.fsCategories);
  const ungroupedFsFolders = computed(() => groupedFsFolders.value.ungroupedFsFolders);

  const displayedFsEntityInfo = ref<Nullable<FsEntityInfoProps>>(null);

  const foldersLoaded = computed(
    () => fsRootsStatus.value === 'ready' && storageSettingsStatus.value !== 'loading',
  );
  const selectableFolders = computed(() => fsAvailableFolderList.value.filter(folder => !folder.disabled));
  const firstFolderAvailable = computed(() =>
    selectableFolders.value.some(folder => folder.id === window1RootFolderId.value),
  );
  const secondFolderAvailable = computed(() =>
    selectableFolders.value.some(folder => folder.id === window2RootFolderId.value),
  );
  const dashboardReady = computed(
    () =>
      foldersLoaded.value &&
      firstFolderAvailable.value &&
      (route.name !== APP_ROUTES.DOUBLE || secondFolderAvailable.value),
  );
  const noAvailableFolders = computed(() => foldersLoaded.value && selectableFolders.value.length === 0);

  // A hidden or unavailable root can still be reached through Back or an existing pane.
  watchEffect(async () => {
    if (
      !foldersLoaded.value ||
      dashboardReady.value ||
      !route.matched.some(r => r.name === APP_ROUTES.DASHBOARD)
    ) {
      return;
    }
    const roots = selectableFolders.value;
    const fallback = roots.find(folder => folder.id === `${USER_FS}-root`) ?? roots[0];
    if (!fallback) {
      if (route.name !== APP_ROUTES.DASHBOARD) {
        await router.replace({ name: APP_ROUTES.DASHBOARD });
      }
      return;
    }

    const replaceFirst = !firstFolderAvailable.value;
    if (route.name === APP_ROUTES.DOUBLE) {
      const replaceSecond = !secondFolderAvailable.value;
      if (replaceFirst || replaceSecond) {
        await navigateToRouteDouble({
          params: {
            ...(replaceFirst && { rootFolderId: fallback.id }),
            ...(replaceSecond && { rootFolder2Id: fallback.id }),
          },
          query: {
            ...(replaceFirst && { path: '' }),
            ...(replaceSecond && { path2: '' }),
          },
          replace: true,
        });
      }
    } else if (replaceFirst) {
      await navigateToRouteSingle({ params: { rootFolderId: fallback.id }, query: { path: '' }, replace: true });
    }
  });

  function isFolderSelected(folder: RootFsFolderView) {
    return folder.id === parentSelectedFolder.value;
  }

  async function selectFolder(folder: RootFsFolderView) {
    await navigateToRouteSingle({
      params: {
        rootFolderId: folder.id,
      },
      query: { path: '' },
    });

    bus.$emitter.emit('click:breadcrumb', void 0);
  }

  /** Any entity (a folder, a file, a link) at the path; a failed check counts as free. */
  async function isNameTaken(fs: web3n.files.FS, path: string): Promise<boolean> {
    const presence = await Promise.all([
      fs.checkFolderPresence(path).catch(() => false),
      fs.checkFilePresence(path).catch(() => false),
      fs.checkLinkPresence(path).catch(() => false),
    ]);
    return presence.some(Boolean);
  }

  async function createFolder() {
    // the target folder is fixed when the dialog opens, as the name is checked in it
    const fsId = currentFsId.value!;
    const parentPath = processedPath.value;
    const res = await dialogs.$openDialog<{ oldName: string; newName: string }>(UpdateFolderNameDialog, {
      name: '',
      checkNameTaken: (name: string) => isNameTaken(getFs(fsId), joinEntityPath(formatPath(parentPath), name)),
      dialogProps: {
        title: t('dialog.create_folder.title'),
        confirmButtonText: t('dialog.create_folder.button.confirm'),
      },
    });

    const { event, data = {} } = res || {};
    const { newName } = data as { oldName: string; newName: string };
    if (event === 'confirm' && newName) {
      const newFolderPath = `${parentPath}/${newName}`;
      try {
        // the shown folder may have been renamed or removed: a folder must not be created by its
        // old path, as that would also create a new parent folder with the old name
        if (formatPath(parentPath) && !(await isEntityPresent({ fsId, path: parentPath }))) {
          appStore.$createNotice({
            type: 'error',
            withIcon: true,
            content: t('fs.target_folder_missing', { path: parentPath }),
          });
          return;
        }

        if (await isNameTaken(getFs(fsId), newFolderPath)) {
          appStore.$createNotice({
            type: 'error',
            withIcon: true,
            content: t('fs.name_taken', { name: newName }),
          });
          return;
        }

        await makeFolder({ fsId, path: newFolderPath });
        bus.$emitter.emit('create:folder', { fsId, fullPath: newFolderPath });
      } catch (err) {
        log.error('Error creating a folder. ', err);
        appStore.$createNotice({
          type: 'error',
          withIcon: true,
          content: t('fs.create_folder_error', { name: newName }),
        });
      }
    }
  }

  /**
   * Creates a SymLink in the folder shown in the active window; the folder may
   * itself be behind a link. The target is picked in the dialog with the
   * platform's file dialogs; which targets fit is decided by the platform.
   */
  async function createLink() {
    const component = defineAsyncComponent(() => import('@/components/dialogs/create-link-dialog.vue'));

    // the target folder is fixed when the dialog opens: the user may navigate meanwhile
    const fsId = currentFsId.value!;
    const parentPath = formatPath(processedPath.value);
    const res = await dialogs.$openDialog<CreateLinkDialogData>(component, {
      checkNameTaken: (name: string) => isNameTaken(getFs(fsId), joinEntityPath(parentPath, name)),
      dialogProps: {
        title: t('dialog.create_link.title'),
        confirmButtonText: t('dialog.create_link.button.confirm'),
      },
    });

    const { event, data } = res || {};
    if (event !== 'confirm' || !data?.name || !data.target) {
      return;
    }

    const { name, target } = data;
    const linkPath = joinEntityPath(parentPath, name);
    const notifyError = (key: string) =>
      appStore.$createNotice({ type: 'error', withIcon: true, content: t(key, { name }) });

    try {
      const fs = getFs(fsId);
      if (parentPath && !(await fs.checkFolderPresence(parentPath))) {
        appStore.$createNotice({
          type: 'error',
          withIcon: true,
          content: t('fs.target_folder_missing', { path: parentPath }),
        });
        return;
      }

      // checked in the dialog too; the name may have been taken since
      if (await isNameTaken(fs, linkPath)) {
        notifyError('fs.name_taken');
        return;
      }

      await fs.link(linkPath, target);

      if (fsId === USER_FS) {
        // the new link node and its folder are uploaded by the queue (the path may go through links)
        await appStorageSrv.addSyncQueueItem({
          path: linkPath,
          status: 'pending',
          attempts: 0,
          lastError: '',
          lastChanged: Date.now(),
        });
      }

      bus.$emitter.emit('create:folder', { fsId, fullPath: linkPath });
    } catch (err) {
      log.error(`Error creating the SymLink '${linkPath}'. `, err);
      notifyError(getCreateLinkErrorKey(err));
    }
  }

  async function uploadFile() {
    const component = defineAsyncComponent(() => import('@/components/dialogs/upload-files-dialog.vue'));

    // the target is fixed when the dialog opens: the user may navigate meanwhile
    const fsId = currentFsId.value!;
    const folderPath = processedPath.value;
    const res = await dialogs.$openDialog<File[]>(component, {
      currentFolder: folderPath,
      upload: (files: File[], onProgress: (fileIndex: number, bytesWritten: number) => void) =>
        uploadOsFiles({ fsId, files, folderPath, withThumbnail: true, onProgress }),
      dialogProps: {
        title: '',
        cssStyle: {
          width: '95%',
          height: '90%',
        },
        confirmButton: false,
        cancelButton: false,
        closeOnClickOverlay: false,
      },
    });

    if (res.event === 'confirm') {
      bus.$emitter.emit('upload:file', { fsId, fullPath: folderPath });
    }
  }

  async function goToFavoriteFolder(favoriteFolder: FavoriteFolder) {
    const { fsId, fullPath } = favoriteFolder;

    const parentFolder = fsFolderList.value.find(folder => folder.fsId === fsId && folder.id.includes('-root'));
    if (!foldersLoaded.value || !parentFolder || parentFolder.disabled) {
      appStore.$createNotice({ type: 'error', withIcon: true, content: t('fs.load_error') });
      return;
    }

    if (!fsAvailableFolderList.value.includes(parentFolder)) {
      const [section, storage] = fsId.split('-');
      const name = getFsRootDisplayName(parentFolder);
      const sectionKey = `app.settings.label.${section}`;
      const storageKey = `app.settings.label.${storage}`;
      appStore.$createNotice({
        type: 'error',
        withIcon: true,
        content:
          te(sectionKey) && te(storageKey)
            ? t('favorite_folder.warning.hidden_root', {
                root: te(name) ? t(name) : name,
                section: t(sectionKey),
                storage: t(storageKey),
              })
            : t('favorite_folder.warning.root_unavailable', { root: te(name) ? t(name) : name }),
      });
      return;
    }

    try {
      await getFs(fsId).resolveFolder(fullPath);
    } catch (err) {
      const fileError = err as web3n.files.FileExceptionFlag | null;
      if (!fileError?.notFound && !fileError?.notDirectory) {
        log.error('Opening favorite folder failed. ', err);
        appStore.$createNotice({ type: 'error', withIcon: true, content: t('fs.load_error') });
        return;
      }

      const component = defineAsyncComponent(() => import('@/components/dialogs/confirmation-dialog.vue'));

      const dialogRes = await dialogs.$openDialog(component, {
        dialogText: t('favorite_folder.warning.missing_text', { path: fullPath }),
        additionalDialogText: t('favorite_folder.warning.missing_question'),
        dialogProps: {
          title: t('dialog.warning.title'),
          confirmButtonBackground: 'var(--error-content-default)',
          confirmButtonColor: 'var(--error-fill-default)',
        },
      });
      if (dialogRes.event === 'confirm') {
        const res = await removeFavoriteFolderFromList(favoriteFolder.favId);
        // undefined means a failure: the current list must not be replaced by an empty one
        if (res) {
          setFavoriteFolderListValue(res);
        } else {
          appStore.$createNotice({ type: 'error', withIcon: true, content: t('fs.favorite_error') });
        }
      }
      return;
    }

    return navigateToRouteSingle({
      params: { rootFolderId: parentFolder.id },
      query: { path: fullPath },
    });
  }

  function openFsEntityInfoBlock(data: Nullable<FsEntityInfoProps>) {
    displayedFsEntityInfo.value = data;
  }

  onBeforeMount(async () => {
    await getFavoriteFolderList();
  });

  provide<FsEntityInfoProvideProps>('fsEntityInfo', { displayedFsEntityInfo, openFsEntityInfoBlock });

  return {
    t,
    te,
    processedFavoriteFolders,
    dashboardReady,
    noAvailableFolders,
    fsRootsStatus,
    foldersLoaded,
    userFsFolders,
    fsCategories,
    ungroupedFsFolders,
    displayedFsEntityInfo,
    isFolderSelected,
    selectFolder,
    createFolder,
    createLink,
    uploadFile,
    goToFavoriteFolder,
    openFsEntityInfoBlock,
  };
}
