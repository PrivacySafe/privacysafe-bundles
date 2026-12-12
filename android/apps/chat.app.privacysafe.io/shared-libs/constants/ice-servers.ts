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
 * A constant for now: the servers and credentials will move to the 3NWeb
 * server and be obtained through a platform API.
 *
 * It used to be a file, `ice-servers.json`, exposed to the background instance
 * as an FS resource of the manifest (`exposedFSResources`, `initValueSrc`). The
 * platform copies such a file into the app's storage only when the copy does
 * not exist yet, so an app update never reached devices that already had one:
 * on 2026-12-09 every participant of a group call still dialled with the August
 * configuration, whose only TURN server was down that day, while the shipped
 * file had a working one.
 *
 * NOT re-exported from ./index.ts, and that must stay so: the constants of
 * ./index.ts go into the bundles of windows, and this one carries TURN
 * credentials. Only the background instance imports it
 * (src-deno/services/video-chat-service/ice-config.ts); a window gets its copy
 * in `ChatInfoForCall.rtcConfig` when a call starts.
 *
 * `iceTransportPolicy` stays 'all': host/srflx candidates allowed, TURN as a
 * fallback, so that a dead TURN server does not take direct connections down
 * with it (see doc/05-video-calls.md §2.1).
 */
export const ICE_SERVERS_CONFIG: Readonly<RTCConfiguration> = {
  iceServers: [
    {
      urls: ['stun:45.62.207.107:3000'],
    },
    {
      urls: ['turn:45.62.207.107:3000'],
      username: 'chat-app',
      credential: 'WLIvWVDTrxHpy78GknE6tNsNiqjNNFU5mN4qSUU',
    },
    {
      urls: ['turns:45.62.207.107:443'],
      username: 'chat-app',
      credential: 'WLIvWVDTrxHpy78GknE6tNsNiqjNNFU5mN4qSUU',
    },
  ],
  iceTransportPolicy: 'all',
};
