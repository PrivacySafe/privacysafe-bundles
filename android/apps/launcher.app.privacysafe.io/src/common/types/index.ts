/*
 Copyright (C) 2024 - 2025 3NSoft Inc.

 This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

 This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.

 You should have received a copy of the GNU General Public License along with this program. If not, see <http://www.gnu.org/licenses/>.
*/

import type { ThemeId } from '@v1nt1248/3nclient-lib/plugins';

export interface AppInfo {
  readonly appId: string;
  readonly name: string;
  readonly description: string;
  readonly icon: string;
  readonly tags?: string[];

  readonly publisher?: string;

  readonly website?: string;

  readonly contact?: string;

  readonly policy?: string;

  readonly terms?: string;

  readonly license?: string;

  readonly source?: string;

  iconBytes?: Uint8Array;
  readonly versions: {
    latest: string;
    current?: string;
    bundled?: string;
    packs?: string[];
    afterRestart?: string;
  };
  updates?: ChannelVersion[];
  updateFromBundle?: string;
}

export interface ChannelVersion {
  channel: string;
  version: string;
}

export interface Launcher extends web3n.caps.Launcher {
  iconBytes?: Uint8Array;
}

export interface AppLaunchers {
  appId: string;
  version: string;
  name: string;
  tags?: string[];
  description: string;
  icon: string;
  iconBytes?: Uint8Array;
  defaultLauncher?: Launcher;
  staticLaunchers: Launcher[];
  dynamicLaunchers: Launcher[];
}

export type AvailableLanguage = 'en' | 'fr' | 'es';

export interface AppConfig {
  lang: AvailableLanguage;
  colorTheme: ThemeId;
  systemFoldersDisplaying?: boolean;
  allowShowingDevtool?: boolean;
  customLogo?: string;
  socks5?: Socks5Config;
  tor?: TorConfig;
}

export type ConnectivityStatus = 'offline' | 'online';

export interface GlobalEvents {
  'init-setup:start': {
    bundledAppsForInstall: string[];
  };
  'init-setup:done': null;
  'platform:restart-to-update': null;
  /**
   * A download of an app update went silent and was given up on.
   */
  'app:update-stalled': {
    appId: string;
    version: string;
  };
}

export interface AppEventData {
  appId: string | null;
  version: string;
}

export type ProxyType = 'socks5' | 'tor';
export type AvailableNetworks = 'none' | ProxyType;

export interface ActivateResult {
  ok: boolean;
  error?: string;
}

export interface ProxyForm {
  type: ProxyType;
  hostname: string;
  port: number | null;
  onActivate?: (payload: Omit<ProxyForm, 'onActivate'>) => Promise<ActivateResult>;
}

export interface Socks5Config {
  hostname: string;
  port: number;
}

export interface TorConfig {
  port: number;
}

export interface SavedProxies {
  socks5?: Socks5Config;
  tor?: TorConfig;
}

export type ActiveProxy =
  | { type: 'none' }
  | { type: 'socks5'; hostname: string; port: number }
  | { type: 'tor'; port: number | undefined };

export type ConnectionStatus = 'unknown' | 'checking' | 'ok' | 'fail';
