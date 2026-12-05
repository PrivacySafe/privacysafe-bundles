import type { RootFsFolderView, StorageAppSettings } from '../types/index.ts';
import {
  START_OF_SYSTEM_FS_ID,
  USER_FS,
  USER_LOCAL_FS,
  USER_DEVICE_FS,
  USER_TRASH_FOLDER,
  USER_TRASH_LOCAL_FOLDER,
  getStorageFolderSettings,
} from '../constants/index.ts';

type SystemCategoryKey = 'system-synced' | 'system-local' | 'device-system';
export type FsCategoryKey = 'home' | 'local' | 'device' | SystemCategoryKey;

export interface FsCategory {
  key: FsCategoryKey;
  labelKey: string;
  mode: 'single' | 'collection';
  roots: RootFsFolderView[]; // length 1 when mode === 'single'
}

const CATEGORY_LABEL_KEYS: Record<FsCategoryKey, string> = {
  home: 'file_picker.category.home',
  local: 'fs.category.local',
  device: 'file_picker.category.device',
  'system-synced': 'file_picker.category.system_synced',
  'system-local': 'file_picker.category.system_local',
  'device-system': 'file_picker.category.device_system',
};

// Trash shares fsId with Home / Home(local)...fsId equality alone can't
// tell them apart, must exclude by id explicitly.
const EXCLUDED_IDS = new Set<string>([USER_TRASH_FOLDER, USER_TRASH_LOCAL_FOLDER]);

export function isSystemRoot(root: Pick<RootFsFolderView, 'fsId'>): boolean {
  return root.fsId.startsWith(START_OF_SYSTEM_FS_ID);
}

function systemCategory(root: RootFsFolderView): SystemCategoryKey | undefined {
  if (!isSystemRoot(root)) {
    return undefined;
  }
  switch (root.fsId.split('-')[1]) {
    case 'synced':
      return 'system-synced';
    case 'local':
      return 'system-local';
    case 'device':
      return 'device-system';
    default:
      return undefined;
  }
}

const SYSTEM_VISIBILITY_FIELDS = {
  'system-synced': 'systemSyncedFoldersDisplaying',
  'system-local': 'systemLocalFoldersDisplaying',
  'device-system': 'systemDeviceFoldersDisplaying',
} as const satisfies Record<SystemCategoryKey, keyof StorageAppSettings>;

export function isFsRootVisible(folder: RootFsFolderView, saved: StorageAppSettings): boolean {
  const settings = getStorageFolderSettings(saved);
  const { fsId } = folder;
  if (fsId === USER_FS) {
    return true;
  }
  if (fsId === USER_LOCAL_FS) {
    return settings.localFoldersDisplaying;
  }
  if (fsId === USER_DEVICE_FS || fsId.startsWith(`${USER_DEVICE_FS}-`)) {
    return settings.deviceFoldersDisplaying;
  }
  const category = systemCategory(folder);
  return category !== undefined && settings[SYSTEM_VISIBILITY_FIELDS[category]];
}

export function groupFsRoots(fsFolderList: RootFsFolderView[]): FsCategory[] {
  const buckets: Record<FsCategoryKey, RootFsFolderView[]> = {
    home: [],
    local: [],
    device: [],
    'system-synced': [],
    'system-local': [],
    'device-system': [],
  };

  for (const f of fsFolderList) {
    if (EXCLUDED_IDS.has(f.id)) {
      continue;
    }

    if (f.fsId === USER_FS) {
      buckets.home.push(f);
    } else if (f.id === `${USER_LOCAL_FS}-root`) {
      buckets.local.push(f);
    } else if (f.fsId === USER_DEVICE_FS || f.fsId.startsWith(`${USER_DEVICE_FS}-`)) {
      buckets.device.push(f);
    } else {
      const category = systemCategory(f);
      if (category) {
        buckets[category].push(f);
      }
    }
  }

  const order: FsCategoryKey[] = ['home', 'local', 'device', 'system-synced', 'system-local', 'device-system'];

  return order
    .filter(key => buckets[key].length > 0)
    .map(key => ({
      key,
      labelKey: CATEGORY_LABEL_KEYS[key],
      mode: key === 'home' && buckets[key].length === 1 ? 'single' : 'collection',
      roots: buckets[key],
    }));
}

/** Remove only the platform-generated storage suffix when displaying a root. */
export function getFsRootDisplayName(root: Pick<RootFsFolderView, 'fsId' | 'name'>): string {
  const [use, type] = root.fsId.split('-');
  if (!['user', 'system'].includes(use) || !['synced', 'local', 'device'].includes(type)) {
    return root.name;
  }

  const suffix = ` (${use}, ${type})`;
  return root.name.endsWith(suffix) ? root.name.slice(0, -suffix.length) : root.name;
}
