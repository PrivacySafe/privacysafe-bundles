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
import { MultiConnectionIPCWrap } from '../shared/ipc/ipc-service.js';
import { sleep } from '../shared/processes/sleep.ts';
import { ObserversSet } from '../shared/utils/observer-utils.ts';
import { round } from '../shared/utils/round.ts';
import { RECENT_FILE_NAME, GROUPS_FILE_NAME, IMAGES_FOLDER } from '../shared/constants.ts';
import { debounce } from '../shared/utils/debounce.ts';
import { setupGlobalReportingOfUnhandledErrors } from './utils/error-handling.ts';
import { syncUpload } from './utils/sync-upload.ts';
import { checkServerConnection } from './utils/check-server-connection.ts';
import { assertSafeFileId, treasureFileSrv } from './treasure-file-srv.ts';
import { isSafeFileId } from './utils/record-input-checks.ts';
import { treasureSyncSrv } from './treasure-sync-srv.ts';
import { treasureBackupSrv } from './treasure-backup-srv.ts';
import { handleFolderChangeSyncStatus } from './utils/handle-folder-change-sync-status.ts';
import { handleFileChangeSyncStatus } from './utils/handle-file-change-sync-status.ts';
import { checkSyncFsState } from './utils/check-sync-fs-state.ts';
import { makeImageLoader } from './utils/load-image.ts';
import type {
  ImageLoadResult,
  TreasureCardRecord,
  TreasureEvent,
  TreasureGroup,
  TreasureRecord,
} from '../shared/@types/common.types.ts';
import type { ServerReachability, TreasureDenoSrv, TreasureDenoSrvInternal } from './srv.types.ts';
import { initDebugLogging, makeLogger, setLogUserAddress } from '../shared/logger.ts';
import { wrapWithTimeout } from '../shared/processes/timeouts.ts';

const log = makeLogger('TreasureSrv');

/** Bound on taking the user address for log lines; see treasureDenoSrv. */
const USER_ADDRESS_TIMEOUT_MS = 2000;

async function treasureDenoSrv(): Promise<TreasureDenoSrv> {
  setupGlobalReportingOfUnhandledErrors(true);

  // The user address is taken before the first line, so that every line of
  // this component carries it. It is a local call, bounded all the same: a
  // start must not wait on diagnostics, and without the address lines simply
  // go unprefixed.
  try {
    setLogUserAddress(await wrapWithTimeout(
      w3n.mailerid!.getUserId(), USER_ADDRESS_TIMEOUT_MS, () => Error('No user address in time'),
    ));
  } catch {
    // Lines go without the address; initDebugLogging tries once more below.
  }
  // Not awaited: diagnostics must not hold up the start. Lines logged before
  // the launcher's configuration is read are logged as if diagnostics were off.
  void initDebugLogging();
  log.info('treasure deno component process started');

  const fs = await w3n.storage!.getAppSyncedFS();
  const fsLocal = await w3n.storage!.getAppLocalFS();

  if (!(await fs.checkFolderPresence(IMAGES_FOLDER))) {
    await fs.makeFolder(IMAGES_FOLDER);
    await fs.v?.sync?.upload(IMAGES_FOLDER);
    await fs.v?.sync?.upload('');
  }

  if (!(await fsLocal.checkFilePresence(RECENT_FILE_NAME))) {
    await fsLocal.writeJSONFile(RECENT_FILE_NAME, []);
  }

  const fileSrv = await treasureFileSrv(fs, fsLocal);

  const eventsObservers = new ObserversSet<TreasureEvent>();

  /** Kept off the server:reachability events; see getServerReachability. */
  let serverReachability: ServerReachability = 'unknown';

  function emitTreasureEvent(event: TreasureEvent) {
    if (event.event === 'server:reachability') {
      serverReachability = event.payload.reachable ? 'up' : 'down';
    }
    eventsObservers.next(event);
  }

  /**
   * The latest outcome of the service's own requests to the storage server.
   * A window that opens after the startup check has run has missed its event,
   * and reads the outcome here instead.
   */
  async function getServerReachability(): Promise<ServerReachability> {
    return serverReachability;
  }

  function watchEvent(obs: web3n.Observer<TreasureEvent>): () => void {
    eventsObservers.add(obs);
    return () => eventsObservers.delete(obs);
  }

  const backupSrv = await treasureBackupSrv({
    fs,
    fsLocal,
    fileSrv,
    emitEvent: emitTreasureEvent,
  });

  await treasureSyncSrv({ fs, fileSrv, emitEvent: emitTreasureEvent });

  fs.watchTree('', 3, {
    next: async event => {
      const { type, path } = event;
      const processedPath = path.replace('./', '').replace('.', '');
      // console.log(`🔵 WATCH ROOT FOLDER [${processedPath || 'ROOT'}] => `, JSON.stringify(event));

      switch (type) {
        case 'upload-started': {
          emitTreasureEvent({
            event: 'sync:start',
            payload: {
              path: processedPath || 'root',
              type: 'upload',
            },
          });
          break;
        }

        case 'upload-progress': {
          const { bytesLeftToUpload, totalBytesToUpload } = event as web3n.files.UploadProgressEvent;
          const progress = round((totalBytesToUpload - bytesLeftToUpload) / totalBytesToUpload, -3);
          emitTreasureEvent({
            event: 'sync:update',
            payload: {
              path: processedPath || 'root',
              type: 'upload',
              value: progress,
            },
          });
          break;
        }

        case 'upload-done': {
          emitTreasureEvent({
            event: 'sync:end',
            payload: {
              path: processedPath || 'root',
              type: 'upload',
            },
          });

          if (!processedPath) {
            await syncUpload({ fs, path: '', emitEvent: emitTreasureEvent, immediately: true });
          }
          break;
        }

        case 'download-started': {
          emitTreasureEvent({
            event: 'sync:start',
            payload: {
              path: processedPath || 'root',
              type: 'download',
            },
          });
          break;
        }

        case 'download-progress': {
          const { bytesLeftToDownload, totalBytesToDownload } = event as web3n.files.DownloadProgressEvent;
          const progress = round((totalBytesToDownload - bytesLeftToDownload) / totalBytesToDownload, -3);
          emitTreasureEvent({
            event: 'sync:update',
            payload: {
              path: processedPath || 'root',
              type: 'download',
              value: progress,
            },
          });
          break;
        }

        case 'download-done': {
          emitTreasureEvent({
            event: 'sync:end',
            payload: {
              path: processedPath || 'root',
              type: 'download',
            },
          });
          break;
        }

        case 'remote-change': {
          if (!processedPath) {
            await handleFolderChangeSyncStatus({ path: '', fs, emitTreasureEvent });
            return;
          }

          if (processedPath === IMAGES_FOLDER) {
            await handleFolderChangeSyncStatus({ path: IMAGES_FOLDER, fs, emitTreasureEvent });
            return;
          }

          if (processedPath.includes(IMAGES_FOLDER)) {
            await handleFileChangeSyncStatus(processedPath, fs, fileSrv, emitTreasureEvent);
            return;
          }

          if (processedPath === GROUPS_FILE_NAME) {
            await handleFileChangeSyncStatus(GROUPS_FILE_NAME, fs, fileSrv, emitTreasureEvent);
            emitTreasureEvent({
              event: 'update:group',
            });
            return;
          }

          await handleFileChangeSyncStatus(processedPath, fs, fileSrv, emitTreasureEvent);
          emitTreasureEvent({
            event: 'update:record',
            payload: {
              data: processedPath,
            },
          });
          break;
        }

        case 'remote-removal': {
          emitTreasureEvent({
            event: 'remove:record',
            payload: {
              data: [processedPath],
            },
          });
          break;
        }

        // no default
      }
    },
    error: err => log.error('Error watching the root folder. ', err),
  });

  async function rewriteGroups(data: TreasureGroup[], withoutSync?: boolean): Promise<boolean> {
    await fileSrv.saveFile(data, GROUPS_FILE_NAME);
    const isConnectionAvailable = await checkServerConnection(fs, { emitEvent: emitTreasureEvent });

    if (!withoutSync && isConnectionAvailable) {
      await syncUpload({ fs, path: GROUPS_FILE_NAME, emitEvent: emitTreasureEvent });
      return true;
    }

    return false;
  }

  async function getAllTreasureGroups(): Promise<TreasureGroup[] | null | undefined> {
    try {
      return fileSrv.getFile<TreasureGroup[]>(GROUPS_FILE_NAME);
    } catch (err) {
      if ((err as web3n.files.FileException).notFound) {
        return [];
      }

      log.error('Error getting treasure groups', err);
    }
  }

  const loadImageCatchingUp = makeImageLoader({
    fs,
    readImage: id => fileSrv.loadImage(id),
    emitEvent: emitTreasureEvent,
    getServerReachability: () => serverReachability,
  });

  async function loadImage(imageId: string): Promise<ImageLoadResult> {
    return loadImageCatchingUp(imageId);
  }

  async function saveImage(data: { bytes: Uint8Array; id?: string }) {
    return fileSrv.saveImage(data);
  }

  async function deleteImages(imageIds: string[]): Promise<void> {
    imageIds.forEach(assertSafeFileId);
    const fileNames = imageIds.map(id => `${IMAGES_FOLDER}/${id}`);
    return fileSrv.deleteFiles(fileNames);
  }

  async function addRecord(
    data: TreasureRecord,
    withoutUploadParentFolder?: boolean,
  ): Promise<{ id: string; wasSync?: boolean }> {
    const id = await fileSrv.saveFile(data);
    const isConnectionAvailable = await checkServerConnection(fs, { emitEvent: emitTreasureEvent });

    if (isConnectionAvailable) {
      await syncUpload({ fs, path: id, emitEvent: emitTreasureEvent });

      if (!withoutUploadParentFolder) {
        await syncUpload({ fs, path: '', emitEvent: emitTreasureEvent, immediately: true });
      }

      return { id, wasSync: true };
    }

    return { id, wasSync: false };
  }

  async function updateRecord(data: TreasureRecord): Promise<boolean> {
    await fileSrv.updateFile(data);

    const isConnectionAvailable = await checkServerConnection(fs, { emitEvent: emitTreasureEvent });
    if (isConnectionAvailable) {
      await syncUpload({ fs, path: data.id, emitEvent: emitTreasureEvent });
      return true;
    }

    return false;
  }

  async function deleteRecord(data: TreasureRecord, withoutUploadParentFolder?: boolean): Promise<boolean> {
    // Ids in a record name files: one that came from another device or a
    // backup must not name a file that is not its own (audit of 2026-11-26).
    assertSafeFileId(data.id);
    const reference = isSafeFileId(data.reference) ? data.reference : undefined;
    const source = isSafeFileId(data.source) ? data.source : undefined;
    const images: string[] = ((data as TreasureCardRecord).images || []).filter(isSafeFileId);

    await fileSrv.deleteFile(data.id);
    if (reference) {
      const record = await getRecord(reference);
      if (record) {
        record.source && delete record.source;
        await updateRecord(record);
      }
    }

    if (source) {
      const record = await getRecord(source);
      if (record) {
        record.reference && delete record.reference;
        await updateRecord(record);
      }
    }

    if (images.length) {
      const processedImagesPath = images.map(fileId => `${IMAGES_FOLDER}/${fileId}`);
      await fileSrv.deleteFiles(processedImagesPath);
    }

    const isConnectionAvailable = await checkServerConnection(fs, { emitEvent: emitTreasureEvent });
    if (isConnectionAvailable && !withoutUploadParentFolder) {
      await syncUpload({ fs, path: '', emitEvent: emitTreasureEvent, immediately: true });

      if (images.length) {
        await syncUpload({ fs, path: IMAGES_FOLDER, emitEvent: emitTreasureEvent, immediately: true });
      }
      return true;
    }

    return false;
  }

  async function deleteRecords(ids: string[]): Promise<boolean> {
    const pr = [];
    for (let i = 0; i < ids.length; i++) {
      const record = await getRecord(ids[i]);
      if (record) {
        pr.push(deleteRecord(record, i < ids.length - 1));
      }
    }
    const res = await Promise.allSettled(pr);
    return !res.some(item => item.status === 'fulfilled' && !item.value);
  }

  async function getRecord(id: string): Promise<TreasureRecord | null> {
    if (!isSafeFileId(id)) {
      return null;
    }
    const record = await fileSrv.getFile<TreasureRecord>(id);
    if (!record) {
      return null;
    }

    const fileStat = await fs.stat(id);
    return {
      ...record,
      mtime: fileStat.mtime,
    };
  }

  async function getRecordSyncStatus(id: string): Promise<web3n.files.SyncStatus | undefined> {
    const isRecordFilePresent = await fs.checkFilePresence(id);
    if (!isRecordFilePresent) {
      return undefined;
    }

    return fs.v?.sync?.status(id);
  }

  async function getAllRecords(): Promise<{ records: TreasureRecord[]; errors: unknown[] }> {
    const list = await fs.listFolder('');
    const workResultsPromises: Promise<TreasureRecord | null>[] = [];
    for (const item of list) {
      if (item.isFile && item.name !== GROUPS_FILE_NAME && item.name !== 'confs.json') {
        workResultsPromises.push(getRecord(item.name));
      }
    }

    const res = await Promise.allSettled(workResultsPromises);
    return res.reduce(
      (res, item) => {
        if (item.status === 'fulfilled') {
          item.value && item.value.id && res.records.push(item.value);
        } else {
          res.errors.push(item.reason);
        }

        return res;
      },
      { records: [] as TreasureRecord[], errors: [] as unknown[] },
    );
  }

  const debouncedSave = debounce((data: string[]) => {
    fileSrv.saveRecentFile(data);
  }, 2000);

  async function saveRecentFile(data: string[]) {
    debouncedSave(data);
  }

  async function initial() {
    const doesGroupsFileExist = await fs.checkFilePresence(GROUPS_FILE_NAME);
    if (!doesGroupsFileExist) {
      await rewriteGroups([]);
    }

    const isThereConnection = await checkServerConnection(fs, { emitEvent: emitTreasureEvent });
    if (!isThereConnection) {
      setTimeout(() => {
        initial();
        return;
      }, 60000);
    }

    try {
      await checkSyncFsState({ fs, fileSrv, emitEvent: emitTreasureEvent });
    } catch (err) {
      log.error('🔥 Error while initial synchronization process. ', err);
    }
  }

  return {
    emitTreasureEvent,
    watchEvent,

    rewriteGroups,
    getAllTreasureGroups,

    loadRecentFile: fileSrv.loadRecentFile,
    saveRecentFile,

    createBackupArchive: backupSrv.createBackupArchive,
    cancelBackupArchive: backupSrv.cancelBackupArchive,
    restoreBackupArchive: backupSrv.restoreBackupArchive,

    loadImage,
    saveImage,
    deleteImages,
    addRecord,
    updateRecord,
    deleteRecord,
    deleteRecords,
    getRecord,
    getRecordSyncStatus,
    getAllRecords,
    getServerReachability,

    initial,
  };
}

treasureDenoSrv()
  .then(srv => {
    const srvWrapInternal = new MultiConnectionIPCWrap('AppTreasureInternal');

    srvWrapInternal.exposeReqReplyMethods<TreasureDenoSrvInternal>(srv, [
      'rewriteGroups',
      'getAllTreasureGroups',
      'loadRecentFile',
      'saveRecentFile',
      'loadImage',
      'saveImage',
      'deleteImages',
      'addRecord',
      'updateRecord',
      'deleteRecord',
      'deleteRecords',
      'getRecord',
      'getRecordSyncStatus',
      'getAllRecords',
      'getServerReachability',
      'createBackupArchive',
      'cancelBackupArchive',
      'restoreBackupArchive',
      'initial',
    ]);
    srvWrapInternal.exposeObservableMethods<Pick<TreasureDenoSrv, 'watchEvent'>>(srv, ['watchEvent']);

    srvWrapInternal.startIPC();
  })
  .catch(async err => {
    log.error('🔥 Error in a startup of treasure deno service component. ', err);
    // The logger is not awaited: this gives its line time to reach the platform
    // before the component closes.
    await sleep(100);
    w3n.closeSelf();
  });
