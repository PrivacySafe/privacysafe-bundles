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
 * What a call dials with, as one line of the log: every url and the policy,
 * never the credentials.
 *
 * The line used to say only how many servers there were - "2 server(s)" - and
 * it took a comparison with the history of the shipped file to see that the
 * devices of 2026-12-09 were dialling with the August configuration. With the
 * urls in the line, the logs of a failed call say it on their own.
 */
export function iceConfigSummary(config: RTCConfiguration): string {
  const urls = (config.iceServers ?? [])
    .flatMap(({ urls }) => (typeof urls === 'string' ? [urls] : urls));
  return `${urls.length > 0 ? urls.join(', ') : 'no servers'}; `
    + `policy=${config.iceTransportPolicy ?? 'all (default)'}`;
}
