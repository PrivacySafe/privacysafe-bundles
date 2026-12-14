/*
 Copyright (C) 2024 - 2026 3NSoft Inc.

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
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { makeProcessesPlace } from './apps/processes';
import { AppInfo, ChannelVersion } from '@/common/types';
import { downloadApp, installApp, isDownloadStalledError } from './apps/app-operations';
import { runWithConcurrency } from '@/common/utils/concurrency';
import { SingleProc, makeSyncedFunc } from '@v1nt1248/3nclient-lib/utils';
import { makeRestartInfoPlace } from './apps/restart-info';
import { makeAppsAndLaunchersInfoPlace } from './apps/apps-and-launchers-info';
import { makePlatform } from './apps/platform';
import { compare as compareSemVer } from 'semver';
import { debouncedFnCall } from '@/common/utils/debounce';
import { makeConfs } from './apps/system-info/confs';
import { observerToGeneratorPipe } from '../utils/observer-utils';
import { makeLogger } from '@/common/utils/logger';

const log = makeLogger('AppsStore');

/**
 * Number of apps checked for updates at the same time. A check of one app is
 * a chain of requests, each of which may wait seconds for the app's server to
 * be located (platform-issues N48), so checking apps one by one adds it all up.
 */
const UPDATE_CHECKS_IN_PARALLEL = 4;

function canUpdateBundle(current: BundleVersions, latestAvailable: BundleVersions): boolean {
  const platDiff = compareSemVer(current.platform, latestAvailable.platform);
  if (platDiff < 0) {
    return true;
  } else if (platDiff > 0) {
    return false;
  }

  const currBundleNum = bundleNumFromVersion(current.bundle);
  const latestBundleNum = bundleNumFromVersion(latestAvailable.bundle);
  if (currBundleNum >= latestBundleNum) {
    return false;
  }

  for (const [appId, version] of Object.entries(latestAvailable.apps)) {
    const currVer = current.apps[appId];
    if (currVer === undefined || compareSemVer(currVer, version) < 0) {
      return true;
    }
  }

  return false;
}

function bundleNumFromVersion(v: string): number {
  return parseInt(v.substring(v.lastIndexOf(v.includes('+') ? '+' : '.') + 1));
}

export const useAppsStore = defineStore('apps', () => {
  const initialSetup = ref<
    | {
        total: number;
        installed: number;
        inProgressAppId?: string;
      }
    | undefined
  >(undefined);

  const confs = makeConfs();
  const { processes, delProcess, upsertProcess, emitEvent } = makeProcessesPlace();

  const autoUpdate = ref(true);
  const {
    appLaunchers,
    applicationsInSystem,
    getApp,
    fetchAppsInfo,
    initializeCached,
    needInitialSetup,
    getAppDistInfo,
    getBundleDistInfo,
  } = makeAppsAndLaunchersInfoPlace();
  const { restart, setAppsRestart, setPlatformRestart } = makeRestartInfoPlace();

  const initialSetupCurrentApp = computed<
    | {
        appId: string;
        name: string;
        stage: 'unzipping' | 'installing';
        progressValue?: number;
      }
    | undefined
  >(() => {
    const appId = initialSetup.value?.inProgressAppId;
    if (!appId) {
      return;
    }

    const appProcs = processes.value[appId];
    const proc =
      appProcs?.find(({ procType }) => procType === 'unzipping') ??
      appProcs?.find(({ procType }) => procType === 'installing');
    if (!proc) {
      return;
    }

    const name = applicationsInSystem.value.find(app => app.appId === appId)?.name || appId;
    return {
      appId,
      name,
      stage: proc.procType as 'unzipping' | 'installing',
      progressValue: proc.progressValue,
    };
  });
  const { platform, downloadPlatformUpdate } = makePlatform(
    delProcess,
    upsertProcess,
    restart,
    setPlatformRestart,
  );

  function toggleAutoUpdate(value?: boolean): void {
    if (typeof value === 'boolean') {
      autoUpdate.value = value;
    } else {
      autoUpdate.value = !autoUpdate.value;
    }
    confs.setAutoUpdate(autoUpdate.value).catch(err => log.error('Saving auto-update setting failed', err));
  }

  async function initialize(): Promise<void> {
    await Promise.all([
      initializeCached(),

      confs
        .init()
        .then(async () => {
          autoUpdate.value = await confs.getAutoUpdate();
        })
        .catch(err => log.error(`Initializing launcher confs threw an error`, err)),

      w3n
        .system!.platform!.getCurrentVersion()
        .then(v => {
          platform.value.version = v.bundle;
        })
        .catch(err => log.error(`Initializing launcher info threw an error`, err)),
    ]);
  }

  async function checkAppUpdates(app: AppInfo, forceInfoDownload: boolean): Promise<void> {
    const {
      appId,
      versions: { current },
    } = app;
    upsertProcess(appId, {
      procType: 'update-checking',
    });
    try {
      const distInfo = await getAppDistInfo(appId, forceInfoDownload);
      if (!distInfo) {
        app.updates = undefined;
        if (app.versions.bundled && compareSemVer(current!, app.versions.bundled) < 0) {
          app.updateFromBundle = app.versions.bundled;
        }
        return;
      }

      const updateOpts: NonNullable<AppInfo['updates']> = [];
      for (const [channel, version] of Object.entries(distInfo.versions)) {
        if (compareSemVer(current!, version) < 0) {
          updateOpts.push({ channel, version });
        }
      }
      if (updateOpts.length > 0) {
        app.updates = updateOpts;
      } else if (app.updates) {
        app.updates = undefined;
      }
      if (app.versions.bundled && compareSemVer(current!, app.versions.bundled) < 0) {
        app.updateFromBundle = app.versions.bundled;
      }
    } finally {
      delProcess(appId, 'update-checking');
    }
  }

  async function checkPlatformUpdates(forceInfoDownload: boolean): Promise<void> {
    upsertProcess(null, {
      procType: 'update-checking',
    });
    try {
      const distInfo = await getBundleDistInfo(forceInfoDownload);
      if (!distInfo) {
        return;
      }

      const currentVer = await w3n.system!.platform!.getCurrentVersion();
      const updateOpts: ChannelVersion[] = [];
      for (const [channel, latestChannelVer] of Object.entries(distInfo.versions)) {
        if (canUpdateBundle(currentVer, latestChannelVer)) {
          updateOpts.push({ channel, version: latestChannelVer.bundle });
        }
      }
      if (updateOpts.length > 0) {
        platform.value.availableUpdates = updateOpts;
      }
    } finally {
      delProcess(null, 'update-checking');
    }
  }

  /**
   * Drops the updates an installed version makes stale, right after the install.
   *
   * The app's info gets replaced only when the next refresh reads versions from
   * the platform, and that refresh can wait while other apps are still being
   * downloaded: without this, an updated app kept its "Update" button until all
   * updates started by the user were done.
   */
  function markVersionInstalled(appId: string, version: string): void {
    const app = applicationsInSystem.value.find(a => a.appId === appId);
    if (!app) {
      return;
    }
    log.debug(`App ${appId} version ${version} is installed`);
    // A new object: `versions` is shared with the cached record that the next refresh diffs against.
    (app as { versions: AppInfo['versions'] }).versions = { ...app.versions, current: version };
    const updatesLeft = app.updates?.filter(u => compareSemVer(u.version, version) > 0);
    app.updates = updatesLeft && updatesLeft.length > 0 ? updatesLeft : undefined;
    if (app.updateFromBundle && compareSemVer(app.updateFromBundle, version) <= 0) {
      app.updateFromBundle = undefined;
    }
  }

  const downloadAndInstallApp = debouncedFnCall(
    async function downloadAndInstallApp(app: AppInfo, version: string): Promise<PostInstallState | undefined> {
      try {
        // The given app object may be a stale snapshot (auto-update takes one at
        // its start), so the store's current record and the platform are asked.
        const current = applicationsInSystem.value.find(a => a.appId === app.appId)?.versions.current;
        if (current && compareSemVer(current, version) >= 0) {
          log.info(`App ${app.appId} is already at version ${current}, not installing ${version}`);
          return;
        }
        // Downloading a version that is already in packs ends, on the platform,
        // in a failed move into complete/ that is never reported (platform-issues N38).
        const packs = await w3n.system.apps!.installer!.listAppPacks(app.appId).catch(() => app.versions.packs);
        if (!packs?.includes(version)) {
          await downloadApp(app.appId, version, delProcess, upsertProcess);
        }
        return await installApp(app.appId, version, delProcess, upsertProcess, () =>
          markVersionInstalled(app.appId, version),
        );
      } catch (err) {
        log.error(`Failed to download and install app ${app.appId} version ${version}`, err);
        if (isDownloadStalledError(err)) {
          emitEvent({ 'app:update-stalled': { appId: app.appId, version } });
        }
      }
    },
    (app: AppInfo) => app.appId,
  );

  async function unpackBundledApp(appId: string): Promise<void> {
    upsertProcess(appId, {
      procType: 'unzipping',
      progressValue: 0,
    });
    try {
      const { obs, generator: unpackEvents } = observerToGeneratorPipe<web3n.system.apps.AppUnpackProgress>();
      w3n.system!.apps!.installer!.addPackFromBundledApps(appId, obs);
      for await (const ev of unpackEvents) {
        if (!ev) {
          continue;
        }
        const { numOfFiles, numOfProcessed } = ev;
        const progressValue = Math.floor((numOfProcessed / numOfFiles) * 100);
        upsertProcess(appId, {
          procType: 'unzipping',
          progressValue,
        });
      }
    } finally {
      delProcess(appId, 'unzipping');
    }
  }

  const installBundledApp = debouncedFnCall(
    async function installBundledApp(appId: string, version: string): Promise<boolean> {
      try {
        try {
          await unpackBundledApp(appId);
        } catch (err) {
          log.error(`Failed to unpack bundled version of app ${appId}`, err);
          return false;
        }
        try {
          await installApp(appId, version, delProcess, upsertProcess, () => markVersionInstalled(appId, version));
          return true;
        } catch (err) {
          log.error(`Failed to install app ${appId} version ${version}`, err);
          return false;
        }
      } finally {
        await updateAppsAndLaunchersInfo();
      }
    },
    (appId: string) => appId,
  );

  const installAppFromPack = debouncedFnCall(
    async function installAppFromPack(appId: string, version: string): Promise<void> {
      try {
        try {
          await installApp(appId, version, delProcess, upsertProcess, () => markVersionInstalled(appId, version));
        } catch (err) {
          log.error(`Failed to install app ${appId} version ${version}`, err);
          return;
        }
      } finally {
        await updateAppsAndLaunchersInfo();
      }
    },
    (appId: string) => appId,
  );

  const checkForAllUpdates = debouncedFnCall(async function checkForAllUpdates(
    forceInfoDownload = false,
  ): Promise<void> {
    const installedApps = applicationsInSystem.value.filter(({ versions: { current } }) => !!current);
    const start = Date.now();
    const appDurations: string[] = [];
    try {
      await runWithConcurrency(installedApps, UPDATE_CHECKS_IN_PARALLEL, async app => {
        const appStart = Date.now();
        try {
          await checkAppUpdates(app, forceInfoDownload);
        } finally {
          appDurations.push(`${app.appId} ${Date.now() - appStart} ms`);
        }
      });
      await checkPlatformUpdates(forceInfoDownload);
    } finally {
      log.info(
        `Check for updates${forceInfoDownload ? ' (forced)' : ''} of ${installedApps.length} apps took ${Date.now() - start} ms: ${appDurations.join(', ')}`,
      );
    }
  });

  async function checkAndInstallAllUpdates(applyUpdates?: boolean): Promise<void> {
    await checkForAllUpdates();
    if (applyUpdates || autoUpdate.value) {
      await downloadAndInstallAllAppUpdates();
      await downloadPlatformUpdate();
    }
  }

  async function downloadAndInstallAllAppUpdates(): Promise<void> {
    const appIdsWithUpdates = applicationsInSystem.value.filter(app => !!app.updates).map(app => app.appId);

    const appsToRestart: string[] = [];

    for (const appId of appIdsWithUpdates) {
      // The user may update apps from the UI while this goes on, and app records
      // get replaced on refresh: each app is looked up again just before its turn.
      const app = applicationsInSystem.value.find(a => a.appId === appId);
      const newest = app?.updates?.reduce((u1, u2) => (compareSemVer(u1.version, u2.version) > 0 ? u1 : u2));
      if (!app || !newest) {
        continue;
      }
      const postInstallState = await downloadAndInstallApp(app, newest.version);
      if (postInstallState && postInstallState !== 'all-done') {
        appsToRestart.push(appId);
      }
    }

    setAppsRestart(appsToRestart.length > 0 ? appsToRestart : undefined);

    await updateAppsAndLaunchersInfo();
  }

  const closeOldVersionApps = debouncedFnCall(async () => {
    const appsToClose = restart.value?.apps;
    if (!appsToClose) {
      return;
    }
    setAppsRestart(undefined);
    if (appsToClose.length === 0) {
      return;
    }
    await w3n.system!.apps!.opener!.closeAppsAfterUpdate(appsToClose);
  });

  async function isFirstTimeOpened(): Promise<boolean> {
    return appLaunchers.value.length === 0 && (await needInitialSetup());
  }

  const updateAppsAndLaunchersInfo = makeSyncedFunc(new SingleProc(), undefined, async () => {
    await fetchAppsInfo();
  });

  async function fetchCachedInfo() {
    await fetchAppsInfo(false);
  }

  const installBundledAppsIntoNewSystem = debouncedFnCall(async function installBundledAppsIntoNewSystem() {
    const { 'app-packs': appPacks } = await w3n.system!.platform!.getCurrentVersion();
    const bundledAppsForInstall = Object.entries(appPacks).map(([id, version]) => ({ id, version }));

    if (bundledAppsForInstall.length === 0) {
      log.info(`There are no bundled apps to install on first run`);
      return;
    }

    emitEvent({
      'init-setup:start': {
        bundledAppsForInstall: bundledAppsForInstall.map(({ id }) => id),
      },
    });

    initialSetup.value = {
      total: bundledAppsForInstall.length,
      installed: 0,
    };

    for (const { id, version } of bundledAppsForInstall) {
      try {
        initialSetup.value.inProgressAppId = id;
        const installed = await installBundledApp(id, version);
        if (installed) {
          initialSetup.value.installed += 1;
        }
      } catch (err) {
        log.error(`Error occured during installation of bundled app ${id}, version ${version}`, err);
      }
    }

    initialSetup.value = undefined;
    emitEvent({ 'init-setup:done': null });

    try {
      await w3n.system!.apps!.opener!.triggerAllStartupLaunchers();
    } catch (err) {
      log.error(`Triggering startup launchers failed`, err);
    }

    try {
      await updateAppsAndLaunchersInfo();
    } catch (err) {
      log.error(`Updating apps and launchers info failed`, err);
    }
  });

  /**
   * Unpacks an app pack from a file. Throws when unpacking fails, so that the
   * caller can tell the user. The app id isn't known before the pack is read,
   * so no progress is shown for it.
   */
  async function addAppPackFromFile(file: web3n.files.ReadonlyFile): Promise<void> {
    const { obs, generator: unpackEvents } = observerToGeneratorPipe<web3n.system.apps.AppUnpackProgress>();
    w3n.system.apps!.installer!.addAppPackFromZipFile(file, obs);
    try {
      for await (const ev of unpackEvents) {
        if (ev) {
          log.debug(`App pack unpacking progress`, ev);
        }
      }
    } finally {
      await updateAppsAndLaunchersInfo();
    }
  }

  return {
    autoUpdate,
    appLaunchers,
    applicationsInSystem,
    platform,
    restart,
    processes,
    initialSetup,
    initialSetupCurrentApp,

    getApp,
    toggleAutoUpdate,
    initialize,

    isFirstTimeOpened,
    installBundledAppsIntoNewSystem,

    downloadAndInstallApp,
    installBundledApp,
    installAppFromPack,
    downloadPlatformUpdate,
    checkForAllUpdates,
    checkAndInstallAllUpdates,
    closeOldVersionApps,
    updateAppsAndLaunchersInfo,
    fetchCachedInfo,
    addAppPackFromFile,
  };
});
