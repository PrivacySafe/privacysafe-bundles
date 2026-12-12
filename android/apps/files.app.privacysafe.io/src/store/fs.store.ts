/*
 Copyright (C) 2025-2026 3NSoft Inc.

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
import { shallowRef, ref, defineAsyncComponent, computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { defineStore } from 'pinia';
import isEmpty from 'lodash/isEmpty';
import { appStorageSrv } from '@/services/services-provider';
import { createFileBaseOnOsFileSystemFile as _createFileBaseOnOsFileSystemFile } from './fs-operations/create-file-based-on-os-file-system-file';
import { downloadEntities as _downloadEntities } from './fs-operations/download-entities';
import { useAppStore } from '@/store/app.store';
import type { FileW, FsListItem, ListingEntryExtended, RootFsFolderView } from '@shared/types';
import { START_OF_SYSTEM_FS_ID, USER_FS, USER_LOCAL_FS } from '@shared/constants';
import { getListFolder, makeLinkAwareFs, type FsLocation, type LinkAwareFS } from '@shared/utils/fs-utils';
import { isFsRootVisible } from '@shared/utils/fs-grouping';
import { formatPath, prepareFolderPath } from '@shared/utils/various';
import { makeLogger } from '@shared/utils/logger';
import { isRiskyFileName } from '@/utils/risky-file';

const log = makeLogger('FsStore');

const HOME_MOUNT_PATH = ['Home'];

export interface FolderLocationInfo extends Pick<FsLocation, 'writable' | 'hasHops' | 'segments'> {
  fsId: string;
  rootFolderId: string;
  fullPath: string;
}

const FILE_OPEN_REPEAT_DELAY_MS = 1000;
const FILE_OPEN_PENDING_LOG_DELAY_MS = 5000;

interface MountedFileOpenRequest {
  id: number;
  startedAt: number;
  mountRevision: number;
}

function isMountException(err: unknown): err is web3n.shell.mounts.MountException {
  return typeof err === 'object' && err !== null && 'type' in err && err.type === 'mount';
}

function isUnmountCleanupError(err: unknown): boolean {
  if (typeof err === 'string') {
    return err.includes('node.removeChildren is not a function');
  }

  return (
    typeof err === 'object' &&
    err !== null &&
    'message' in err &&
    typeof err.message === 'string' &&
    err.message.includes('node.removeChildren is not a function')
  );
}

export const useFsStore = defineStore('fs', () => {
  const { t } = useI18n();
  const appStore = useAppStore();
  const { $dialogs, $createNotice } = appStore;

  const {
    getFsList,
    getFsRootFolderList,
    getTrashFolderName,
    isEntityPresent,
    getEntityStats,
    getSyncedStatus,
    makeFolder,
    moveEntity,
    moveEntities,
    copyEntities,
    copyMoveEntities,
    getFolderContentList,
    getFolderContentFilledList: _getFolderContentFilledList,
    renameEntity,
    deleteEntities,
    restoreEntities: _restoreEntities,
    setFolderAsFavorite,
    unsetFolderAsFavorite,
    removeFavoriteFolderFromList,
  } = appStorageSrv;

  const fsList = shallowRef<Record<string, FsListItem>>({});
  const folderLocations = ref<Partial<Record<'1' | '2', FolderLocationInfo>>>({});
  const folderLocationRequests: Record<'1' | '2', number> = { '1': 0, '2': 0 };
  const fsFolderList = ref<RootFsFolderView[]>([]);
  const fsRootsStatus = ref<'loading' | 'ready' | 'error'>('loading');

  const trashFolderName = ref<string | null>(null);
  const isMountAvailable = !!w3n.shell?.mounts;

  // Missing entries display as unmounted until an operation confirms the state.
  // This is a UI default: the platform provides no mount-status query.
  const fsMountStatus = ref<Partial<Record<string, 'mounted' | 'unmounted'>>>({});
  const fsMountBusy = ref<Record<string, boolean>>({});
  const fsMountOperations = new Map<string, Promise<void>>();
  const fsMountRequests = new Map<string, Promise<void>>();

  // Explicit controls invalidate pending opens; automatic mounting does not.
  const fsMountRevisions = new Map<string, number>();

  // Successful mounts allow delayed notMounted replies to reuse the new mount.
  const fsMountedRevisions = new Map<string, number>();

  const openingFiles = new Map<string, Map<string, MountedFileOpenRequest>>();
  let fileOpenRequestId = 0;

  function canMountFs(fsId: string): boolean {
    return isMountAvailable && (fsId === USER_FS || fsId.startsWith(START_OF_SYSTEM_FS_ID));
  }

  function getFsMountPath(fsId: string): string[] {
    if (fsId === USER_FS) {
      return [...HOME_MOUNT_PATH];
    }

    // Stable untranslated identifiers avoid collisions between system roots.
    return ['System', fsId];
  }

  async function runFsMountOperation(fsId: string, action: () => Promise<void>): Promise<void> {
    fsMountBusy.value[fsId] = true;
    const previous = fsMountOperations.get(fsId) || Promise.resolve();
    const operation = previous.then(action);
    const settledOperation = operation.then(
      () => undefined,
      () => undefined,
    );
    fsMountOperations.set(fsId, settledOperation);

    try {
      await operation;
    } finally {
      if (fsMountOperations.get(fsId) === settledOperation) {
        fsMountOperations.delete(fsId);
        fsMountBusy.value[fsId] = false;
      }
    }
  }

  async function mountFs(fsId: string): Promise<void> {
    const mounts = w3n.shell?.mounts;
    if (!mounts || !canMountFs(fsId)) {
      throw new Error('Filesystem mounting is unavailable');
    }

    const pendingMount = fsMountRequests.get(fsId);
    if (pendingMount) {
      await pendingMount;
      return;
    }

    const mounting = runFsMountOperation(fsId, async () => {
      try {
        await mounts.mountFolder(getFsMountPath(fsId), getRawFs(fsId));
      } catch (err) {
        if (!isMountException(err) || !err.alreadyMounted) {
          throw err;
        }
      }
      fsMountStatus.value[fsId] = 'mounted';
      fsMountedRevisions.set(fsId, (fsMountedRevisions.get(fsId) || 0) + 1);
    });
    fsMountRequests.set(fsId, mounting);

    try {
      await mounting;
    } finally {
      if (fsMountRequests.get(fsId) === mounting) {
        fsMountRequests.delete(fsId);
      }
    }
  }

  async function setFsMounted(fsId: string, mounted: boolean): Promise<void> {
    const mounts = w3n.shell?.mounts;
    if (!mounts || !canMountFs(fsId) || fsMountBusy.value[fsId]) {
      return;
    }

    log.debug('[Mount FS] mount change requested', { fsId, mounted });
    fsMountRevisions.set(fsId, (fsMountRevisions.get(fsId) || 0) + 1);

    try {
      if (mounted) {
        await mountFs(fsId);
      } else {
        await runFsMountOperation(fsId, async () => {
          try {
            await mounts.unmountFolder(getRawFs(fsId));
          } catch (err) {
            if (!isMountException(err) || !err.notMounted) {
              throw err;
            }
            log.debug('[Mount FS] platform reports already unmounted', { fsId });
          }
          fsMountStatus.value[fsId] = 'unmounted';
        });
      }
      log.debug('[Mount FS] mount change completed', { fsId, mounted });
      $createNotice({
        type: 'success',
        withIcon: true,
        content: t(mounted ? 'fs.mount.message.success.mount' : 'fs.mount.message.success.unmount'),
      });
    } catch (err) {
      log.error(`Unable to change the mount of the '${fsId}' filesystem. `, err);
      if (!mounted && isUnmountCleanupError(err)) {
        // Keep the last confirmed state: this error does not prove an OS unmount.
        $createNotice({
          type: 'error',
          withIcon: true,
          content: t('fs.mount.message.error.unmount_unconfirmed'),
        });
        return;
      }
      $createNotice({
        type: 'error',
        withIcon: true,
        content: t(mounted ? 'fs.mount.message.error.mount' : 'fs.mount.message.error.unmount'),
      });
    }
  }

  const fsAvailableFolderList = computed(() =>
    fsFolderList.value.filter(folder => isFsRootVisible(folder, appStore.appStorageSettings)),
  );

  /** The FS object itself, for platform APIs (mounts): they take no logical paths. */
  function getRawFs(fsId: string): web3n.files.WritableFS {
    const fs = fsList.value[fsId];
    if (!fs) {
      throw new Error(`No FS found for id ${fsId}`);
    }

    return fs.entity;
  }

  const linkAwareFsList = new WeakMap<web3n.files.WritableFS, LinkAwareFS>();

  /** The FS whose methods take logical paths, i.e. paths that may go through links to folders. */
  function getFs(fsId: string): LinkAwareFS {
    const raw = getRawFs(fsId);
    let fs = linkAwareFsList.get(raw);
    if (!fs) {
      fs = makeLinkAwareFs(raw);
      linkAwareFsList.set(raw, fs);
    }
    return fs;
  }

  /** Where a logical folder path leads: undefined when it cannot be resolved. */
  async function getFolderLocation(
    fsId: string,
    path: string,
  ): Promise<Pick<FsLocation, 'writable' | 'hasHops' | 'segments'> | undefined> {
    try {
      const { writable, hasHops, segments } = await getFs(fsId).resolveFolder(path);
      return { writable, hasHops, segments };
    } catch (err) {
      log.error(`Resolving the folder '${path}'. `, err);
      return undefined;
    }
  }

  async function getFolderContentFilledList({
    fsId,
    rootFolderId,
    path,
    basePath,
    operatingSystem,
  }: {
    fsId: string;
    rootFolderId: string;
    path: string;
    basePath?: string;
    operatingSystem: 'macos' | 'linux' | 'windows';
  }): Promise<{ rootFolderId: string; path: string; data: ListingEntryExtended[] }> {
    return {
      rootFolderId,
      path,
      data: await _getFolderContentFilledList({ fsId, path, basePath, operatingSystem }),
    };
  }

  async function updateFolderLocation(
    windowNumber: '1' | '2',
    { fsId, rootFolderId, basePath, path }: { fsId: string; rootFolderId: string; basePath: string; path: string },
  ): Promise<void> {
    const fullPath = formatPath(prepareFolderPath([basePath, path]));
    const requestId = (folderLocationRequests[windowNumber] += 1);
    const location = fsId ? await getFolderLocation(fsId, fullPath) : undefined;
    // the window may show another folder by now
    if (requestId !== folderLocationRequests[windowNumber]) {
      return;
    }
    folderLocations.value[windowNumber] = location
      ? { ...location, fsId, rootFolderId, fullPath }
      : { fsId, rootFolderId, fullPath, writable: true, hasHops: false, segments: [] };
  }

  async function saveFileBaseOnOsFileSystemFile({
    fsId,
    uploadedFile,
    folderPath,
    withThumbnail,
    onProgress,
  }: {
    fsId: string;
    uploadedFile: File;
    folderPath: string;
    withThumbnail?: boolean;
    onProgress?: (bytesWritten: number, totalBytes: number) => void;
  }): Promise<void> {
    const fs = getFs(fsId);
    await _createFileBaseOnOsFileSystemFile({
      fsId,
      fs,
      uploadedFile,
      folderPath,
      withThumbnail,
      onProgress,
    });
  }

  /**
   * Uploads files from the OS one by one: a failed file does not stop the others.
   * Failed files are reported by one notice. Returns the number of uploaded files.
   */
  async function uploadOsFiles({
    fsId,
    files,
    folderPath,
    withThumbnail,
    onProgress,
  }: {
    fsId: string;
    files: File[];
    folderPath: string;
    withThumbnail?: boolean;
    /** Reports the written bytes of the file at `fileIndex` in `files`. */
    onProgress?: (fileIndex: number, bytesWritten: number) => void;
  }): Promise<number> {
    // the shown folder may have been renamed or removed: nothing is written by its old path
    if (formatPath(folderPath) && !(await getFs(fsId).checkFolderPresence(folderPath))) {
      $createNotice({
        type: 'error',
        withIcon: true,
        content: t('fs.target_folder_missing', { path: folderPath }),
      });
      return 0;
    }

    const failedNames: string[] = [];
    for (const [fileIndex, uploadedFile] of files.entries()) {
      try {
        await saveFileBaseOnOsFileSystemFile({
          fsId,
          uploadedFile,
          folderPath,
          withThumbnail,
          onProgress: bytesWritten => onProgress?.(fileIndex, bytesWritten),
        });
      } catch (err) {
        failedNames.push(uploadedFile.name);
        log.error(`Error uploading the file '${uploadedFile.name}'. `, err);
      }
    }

    if (failedNames.length > 0) {
      $createNotice({
        type: 'error',
        withIcon: true,
        content: t('fs.upload_error', { names: failedNames.join(', ') }, failedNames.length),
      });
    }
    return files.length - failedNames.length;
  }

  /**
   * "Replace" moves the entities that stood in the way to the trash under free
   * names (e.g. 'a_1795699556746.txt'). Without a word about it, a new entity in
   * the trash looks as if the restored one was renamed and stayed there.
   */
  function notifyAboutReplacedEntities(replaced: Record<string, string> | undefined) {
    const entries = Object.entries(replaced ?? {});
    if (entries.length === 0) {
      return;
    }
    const names = entries
      .map(([originalPath, pathInTrash]) => {
        const originalName = originalPath.split('/').pop();
        const nameInTrash = pathInTrash.split('/').pop();
        return t('fs.entity.message.info.restore_replaced_item', { originalName, nameInTrash });
      })
      .join(', ');
    $createNotice({
      type: 'info',
      withIcon: true,
      duration: 10000,
      content: t('fs.entity.message.info.restore_replaced', { names }, entries.length),
    });
  }

  async function restoreEntities({ fsId, entities }: { fsId: string; entities: ListingEntryExtended[] }) {
    if (![USER_FS, USER_LOCAL_FS].includes(fsId)) {
      return;
    }

    const fs = getFs(fsId);
    const restoredParentFoldersLists = new Map<string, Set<string>>();

    const entitiesForRestore: { simple: ListingEntryExtended[]; extra: ListingEntryExtended[] } = {
      simple: [],
      extra: [],
    };

    const uniqueParentFolders = new Set<string>();
    for (const entity of entities) {
      if (typeof entity.parentFolder === 'string') {
        uniqueParentFolders.add(entity.parentFolder);
      }
    }

    await Promise.all(
      Array.from(uniqueParentFolders).map(async parentFolder => {
        const folderList =
          (await getListFolder({ fs, folderName: parentFolder, vAPI: false, stopErrorPropagate: true })) || [];

        const folderEntitiesNames = new Set(folderList.map(item => item.name));
        restoredParentFoldersLists.set(parentFolder, folderEntitiesNames);
      }),
    );

    for (const entity of entities) {
      const { originalName, parentFolder } = entity;

      if (typeof parentFolder === 'string') {
        const parentFolderEntitiesNames = restoredParentFoldersLists.get(parentFolder);
        const isEntityWithSameName = parentFolderEntitiesNames?.has(originalName!) ?? false;

        if (isEntityWithSameName) {
          entitiesForRestore.extra.push(entity);
        } else {
          entitiesForRestore.simple.push(entity);
        }
      }
    }

    if (!isEmpty(entitiesForRestore.simple)) {
      await _restoreEntities({ fsId, entities: entitiesForRestore.simple });
    }

    if (!isEmpty(entitiesForRestore.extra)) {
      const component = defineAsyncComponent(() => import('@/components/dialogs/restore-fs-entities-dialog.vue'));

      const res = await $dialogs.open<'keep' | 'replace'>(component, {
        entityNames: entitiesForRestore.extra.map(e => e.name),
        dialogProps: {
          title: t('dialog.warning.title'),
          confirmButton: false,
          cancelButton: false,
          closeOnClickOverlay: false,
        },
      });

      const { event, data } = res;
      if (event === 'confirm') {
        const result = await _restoreEntities({ fsId, entities: entitiesForRestore.extra, mode: data });
        notifyAboutReplacedEntities(result?.replaced);
      }
    }

    return Array.from(restoredParentFoldersLists.keys());
  }

  async function downloadEntities({
    fsId,
    entities = [],
  }: {
    fsId: string;
    entities: ListingEntryExtended[];
  }): Promise<void> {
    if (isEmpty(entities)) {
      return;
    }

    try {
      const fs = getFs(fsId);
      await _downloadEntities({ fs, entities });
      $createNotice({
        type: 'success',
        withIcon: true,
        content: t('fs.entity.message.success.download', { count: entities.length }),
      });
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (err) {
      $createNotice({
        type: 'error',
        withIcon: true,
        content: t('fs.entity.message.error.download', { count: entities.length }),
      });
    }
  }

  /**
   * Files come from other devices, other people and other apps, and opening one
   * hands it to the OS default handler. A file that may run code is opened only
   * after the user confirms it.
   */
  async function confirmOpeningRiskyFile(name: string | undefined): Promise<boolean> {
    if (!isRiskyFileName(name)) {
      return true;
    }
    const component = defineAsyncComponent(() => import('@/components/dialogs/confirmation-dialog.vue'));
    const res = await $dialogs.open(component, {
      dialogText: t('fs.entity.risky_file.text', { name }),
      additionalDialogText: t('fs.entity.risky_file.question'),
      dialogProps: {
        title: t('dialog.warning.title'),
        confirmButtonText: t('fs.entity.risky_file.open'),
        confirmButtonBackground: 'var(--error-content-default)',
        confirmButtonColor: 'var(--error-fill-default)',
      },
    });
    return res?.event === 'confirm';
  }

  async function openFile(fsId: string, fullPath: string, isLinkPath = false) {
    if (!(await confirmOpeningRiskyFile(fullPath.split('/').pop()))) {
      return;
    }

    const shell = w3n.shell;
    const openInMounted = shell?.openInMounted;
    // the mounted FS is the root FS: a path through a link to a folder is not a path in it
    const isBehindLinks = await getFs(fsId)
      .isReachedThroughLinks(fullPath)
      .catch(() => false);
    const useMountedFs = !isLinkPath && !isBehindLinks && !!openInMounted && canMountFs(fsId);
    let openingFsFiles = openingFiles.get(fsId);
    let openingRequest: MountedFileOpenRequest | undefined;

    if (useMountedFs) {
      if (!openingFsFiles) {
        openingFsFiles = new Map<string, MountedFileOpenRequest>();
        openingFiles.set(fsId, openingFsFiles);
      }
      const previousRequest = openingFsFiles.get(fullPath);
      const startedAt = Date.now();
      const mountRevision = fsMountRevisions.get(fsId) || 0;
      if (
        previousRequest &&
        previousRequest.mountRevision === mountRevision &&
        startedAt - previousRequest.startedAt < FILE_OPEN_REPEAT_DELAY_MS
      ) {
        log.debug('[Mount FS] duplicate open skipped', { fsId, fullPath, requestId: previousRequest.id });
        return;
      }
      openingRequest = { id: ++fileOpenRequestId, startedAt, mountRevision };
      openingFsFiles.set(fullPath, openingRequest);
      log.debug('[Mount FS] open requested', { fsId, fullPath, requestId: openingRequest.id });
    }

    // A pending platform response must not block later user attempts. Only the
    // latest request in the same mount revision may update state or retry mounting.
    function isCurrentOpeningRequest(): boolean {
      return (
        !!openingRequest &&
        openingFsFiles?.get(fullPath) === openingRequest &&
        (fsMountRevisions.get(fsId) || 0) === openingRequest.mountRevision
      );
    }

    try {
      const fs = getFs(fsId);

      if (useMountedFs && openInMounted && openingRequest) {
        const pathInFS = fullPath.split('/').filter(part => part.length > 0);
        const requestId = openingRequest.id;
        const requestMountedFileOpen = async (attempt: number): Promise<void> => {
          const details = { fsId, fullPath, requestId, attempt };
          log.debug('[Mount FS] platform open started', details);
          const pendingLogTimer = setTimeout(() => {
            log.warn('[Mount FS] platform open still pending after 5 seconds', details);
          }, FILE_OPEN_PENDING_LOG_DELAY_MS);

          try {
            await openInMounted(getRawFs(fsId), pathInFS);
            log.debug('[Mount FS] platform open completed', details);
          } catch (err) {
            log.debug('[Mount FS] platform open failed', { ...details, err });
            throw err;
          } finally {
            clearTimeout(pendingLogTimer);
          }
        };

        // Wait for an existing mount mutation, but never queue the OS opener.
        await fsMountOperations.get(fsId);

        if (!isCurrentOpeningRequest()) {
          log.debug('[Mount FS] superseded open skipped', { fsId, fullPath, requestId });
          return;
        }
        const mountedRevision = fsMountedRevisions.get(fsId) || 0;
        try {
          await requestMountedFileOpen(1);

          if (isCurrentOpeningRequest()) {
            fsMountStatus.value[fsId] = 'mounted';
          }

          return;
        } catch (err) {
          if (!isCurrentOpeningRequest()) {
            log.debug('[Mount FS] stale open failure ignored', { fsId, fullPath, requestId });
            return;
          }
          if (!isMountException(err) || !err.notMounted) {
            throw err;
          }
        }

        // Another open may have mounted this FS while our first response was
        // pending. Otherwise, join or start the shared mount request.
        if ((fsMountedRevisions.get(fsId) || 0) === mountedRevision) {
          fsMountStatus.value[fsId] = 'unmounted';
          await mountFs(fsId);
        }

        if (!isCurrentOpeningRequest()) {
          log.debug('[Mount FS] superseded open retry skipped', { fsId, fullPath, requestId });
          return;
        }

        // Retry once. A pending opener does not keep mount controls busy.
        try {
          await requestMountedFileOpen(2);

          if (isCurrentOpeningRequest()) {
            fsMountStatus.value[fsId] = 'mounted';
          }
        } catch (err) {
          if (!isCurrentOpeningRequest()) {
            log.debug('[Mount FS] stale open failure ignored', { fsId, fullPath, requestId });
            return;
          }
          if (isMountException(err) && err.notMounted) {
            fsMountStatus.value[fsId] = 'unmounted';
          }
          throw err;
        }
        return;
      }

      // Preserve direct opening for devices, other filesystems and resolved links.
      if (!shell?.openFile) {
        throw new Error('External file opening is unavailable');
      }

      const parentPath = fullPath.split('/').slice(0, -1).join('/');
      const isWritable =
        fs.writable && (!isBehindLinks || !!(await getFolderLocation(fsId, parentPath))?.writable);
      const file = isLinkPath
        ? ((await (await fs.readLink(fullPath)).target()) as FileW)
        : await (isWritable ? fs.writableFile(fullPath) : fs.readonlyFile(fullPath));

      // a link may have a harmless name and point to a file that is not
      if (isLinkPath && file.name !== fullPath.split('/').pop() && !(await confirmOpeningRiskyFile(file.name))) {
        return;
      }

      await shell.openFile(file);
    } catch (err) {
      log.error('Unable to open file', err);
      $createNotice({
        type: 'error',
        withIcon: true,
        content: t('fs.entity.message.error.open', { name: fullPath.split('/').pop() || fullPath }),
      });
    } finally {
      if (openingRequest && openingFsFiles?.get(fullPath) === openingRequest) {
        openingFsFiles?.delete(fullPath);
        if (openingFsFiles?.size === 0 && openingFiles.get(fsId) === openingFsFiles) {
          openingFiles.delete(fsId);
        }
      }
    }
  }

  async function initializeFsItems(): Promise<void> {
    fsRootsStatus.value = 'loading';
    try {
      trashFolderName.value = await getTrashFolderName();
      fsList.value = await getFsList();
      fsFolderList.value = await getFsRootFolderList();
      fsRootsStatus.value = 'ready';
    } catch (err) {
      fsRootsStatus.value = 'error';
      throw err;
    }
  }

  return {
    fsList,
    fsFolderList,
    fsRootsStatus,
    fsAvailableFolderList,
    trashFolderName,
    initializeFsItems,
    getFs,
    getRawFs,
    getFolderLocation,
    folderLocations,
    updateFolderLocation,
    isEntityPresent,
    getEntityStats,
    getSyncedStatus,
    makeFolder,
    moveEntity,
    moveEntities,
    copyEntities,
    copyMoveEntities,
    getFolderContentList,
    getFolderContentFilledList,
    saveFileBaseOnOsFileSystemFile,
    uploadOsFiles,
    renameEntity,
    deleteEntities,
    restoreEntities,
    downloadEntities,
    openFile,
    setFolderAsFavorite,
    unsetFolderAsFavorite,
    removeFavoriteFolderFromList,
    isMountAvailable,
    fsMountStatus,
    fsMountBusy,
    canMountFs,
    setFsMounted,
  };
});
