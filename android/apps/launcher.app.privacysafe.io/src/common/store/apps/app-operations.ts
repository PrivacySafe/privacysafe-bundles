/*
 Copyright (C) 20243NSoft Inc.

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

import { ProcessesPlace } from '@/common/store/apps/processes';
import { defer } from '@v1nt1248/3nclient-lib/utils';

type PostInstallState = web3n.system.apps.PostInstallState;

/**
 * Installs the given app version and tracks the operation as an 'installing'
 * process for the UI.
 * @param appId app's identifier
 * @param version app's version to install
 * @param delProcess removes a process from the processes place
 * @param upsertProcess adds or updates a process in the processes place
 * @param onInstalled optional callback called right after a successful
 * install, before the 'installing' process is removed, so that the UI never
 * shows the app as idle and still not updated in between
 * @returns post-install state reported by the installer
 */
export async function installApp(
  appId: string,
  version: string,
  delProcess: ProcessesPlace['delProcess'],
  upsertProcess: ProcessesPlace['upsertProcess'],
  onInstalled?: () => void,
): Promise<PostInstallState> {
  try {
    upsertProcess(appId, {
      procType: 'installing',
      version,
    });
    const postInstallState = await w3n.system!.apps!.installer!.installApp(appId, version);
    onInstalled?.();
    return postInstallState;
  } finally {
    delProcess(appId, 'installing');
  }
}

/**
 * Time given to a download for anything that isn't a file transfer: locating
 * the app, listing its files, and moving the pack into place at the end.
 */
export const DOWNLOAD_STALL_BASE_MILLIS = 60 * 1000;

/**
 * The slowest connection on which a file download is still waited for.
 */
const DOWNLOAD_SLOWEST_BYTES_PER_SEC = 20 * 1024;

/**
 * Tells how long to wait for the next download event. The platform sends one
 * event per file, not per chunk of bytes, so the wait grows with the size of
 * the file in progress.
 * @param currentFileSize size of the file being downloaded, when there is one
 */
export function downloadStallTimeoutMillis(currentFileSize?: number): number {
  if (!currentFileSize || currentFileSize <= 0) {
    return DOWNLOAD_STALL_BASE_MILLIS;
  }
  return DOWNLOAD_STALL_BASE_MILLIS + Math.ceil((currentFileSize / DOWNLOAD_SLOWEST_BYTES_PER_SEC) * 1000);
}

export interface DownloadStalledError extends Error {
  downloadStalled: true;
  appId: string;
  version: string;
}

function makeDownloadStalledError(appId: string, version: string): DownloadStalledError {
  const err = new Error(`Download of app ${appId} version ${version} got no events for too long`);
  return Object.assign(err, { downloadStalled: true as const, appId, version });
}

export function isDownloadStalledError(err: unknown): err is DownloadStalledError {
  return !!err && (err as DownloadStalledError).downloadStalled === true;
}

export interface DownloadAppOpts {
  /**
   * Downloader to use instead of the platform's one. Tests pass a fake here.
   */
  downloader?: Pick<web3n.system.apps.AppsDownloader, 'downloadWebApp'>;
  /**
   * Replaces {@link downloadStallTimeoutMillis}. Tests pass short waits here.
   */
  stallTimeoutMillis?: (currentFileSize?: number) => number;
}

/**
 * Downloads the given app version and tracks the operation as a 'downloading'
 * process for the UI.
 *
 * A failed download on the platform may never tell its observer about the
 * failure (platform-issues N38). Waiting for it forever would also block every
 * later attempt to update the same app, so a download that stays silent for
 * too long is rejected here with a {@link DownloadStalledError}.
 * @param appId app's identifier
 * @param version app's version to download
 * @param delProcess removes a process from the processes place
 * @param upsertProcess adds or updates a process in the processes place
 * @param opts optional replacements for the downloader and the stall timeout
 */
export async function downloadApp(
  appId: string,
  version: string,
  delProcess: ProcessesPlace['delProcess'],
  upsertProcess: ProcessesPlace['upsertProcess'],
  opts: DownloadAppOpts = {},
): Promise<void> {
  const downloader = opts.downloader ?? w3n.system!.apps!.downloader!;
  const stallTimeoutMillis = opts.stallTimeoutMillis ?? downloadStallTimeoutMillis;
  const deferred = defer<void>();
  let stallTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  let stopObserving: (() => void) | undefined = undefined;

  function armStallTimer(currentFileSize?: number): void {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      try {
        stopObserving?.();
      } catch {
        // the download is given up on in any case
      }
      deferred.reject(makeDownloadStalledError(appId, version));
    }, stallTimeoutMillis(currentFileSize));
  }

  upsertProcess(appId, {
    procType: 'downloading',
    version,
    progressValue: 0,
  });
  armStallTimer();
  try {
    stopObserving = downloader.downloadWebApp(appId, version, {
      next: ev => {
        const { totalBytes, bytesLeft, currentFileSize } = ev;
        armStallTimer(currentFileSize);
        const progressValue = Math.floor(((totalBytes - bytesLeft) / totalBytes) * 100);
        upsertProcess(appId, {
          procType: 'downloading',
          version,
          progressValue,
        });
      },
      complete: () => {
        deferred.resolve();
      },
      error: err => deferred.reject(err),
    });
    await deferred.promise;
  } finally {
    clearTimeout(stallTimer);
    delProcess(appId, 'downloading');
  }
}
