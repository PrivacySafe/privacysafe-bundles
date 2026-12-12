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

/**
 * STUN/TURN configuration of calls.
 *
 * The values are a constant of the background instance -
 * shared-libs/constants/ice-servers.ts, which explains why they stopped being
 * a file in the app's storage. A window never imports them: it is given
 * `rtcConfig` in `ChatInfoForCall` when its call starts
 * (see doc/05-video-calls.md §2.1).
 *
 * Returns a promise although nothing here waits yet: the configuration is to come
 * from the 3NWeb server through a platform API, and then only this function
 * changes, not its callers.
 */

import { ICE_SERVERS_CONFIG } from '../../../shared-libs/constants/ice-servers.ts';
import { makeLogger } from '../../../shared-libs/logger.ts';
import { iceConfigSummary } from './utils/ice-config-summary.ts';

const log = makeLogger('IceConfig');

/**
 * ICE configuration for a call that is about to start. A copy each time, so
 * that nothing down the line can change what the next call gets.
 */
export function iceConfigForNewCall(): Promise<RTCConfiguration> {
  const config = structuredClone(ICE_SERVERS_CONFIG) as RTCConfiguration;
  log.info(`ICE config for call: ${iceConfigSummary(config)}`);
  return Promise.resolve(config);
}
