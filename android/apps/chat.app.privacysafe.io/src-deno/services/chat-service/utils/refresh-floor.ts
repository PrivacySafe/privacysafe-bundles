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

import { INBOX_SCAN_FLOOR_MS } from '../../../../shared-libs/constants/index.ts';

/**
 * Slack under the user's own invitation. Its timestamp is this device's clock,
 * while the listing goes by the server's delivery timestamps, and the two may
 * be apart by minutes.
 */
export const OWN_INVITATION_FLOOR_MARGIN_MS = 60 * 60_000;

/**
 * Where a refresh of one chat starts listing the inbox.
 *
 * From the chat's latest incoming record when there is one. A chat the user
 * started has none until the peer's first message is in, and its refresh -
 * the catch-up run when the acceptance switches it on included - used to walk
 * the whole inbox from the very beginning (54 messages on a live run of
 * 2026-12-06, and more the older the account). Nothing for such a chat can
 * have been delivered before the user invited the peer, so the user's own
 * latest invitation is the floor then, with a margin for clock skew.
 */
export function refreshListingFloor(
  latestIncomingTS: number | undefined,
  ownInvitationTS: number | undefined,
): number {
  if (latestIncomingTS !== undefined) {
    return latestIncomingTS;
  }
  if (ownInvitationTS !== undefined) {
    return Math.max(INBOX_SCAN_FLOOR_MS, ownInvitationTS - OWN_INVITATION_FLOOR_MARGIN_MS);
  }
  return INBOX_SCAN_FLOOR_MS;
}
