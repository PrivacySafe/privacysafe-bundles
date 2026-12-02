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

import type { DB, GroupChatDbEntry } from '../../../types/index.ts';
import { findMemberKey } from './peer-input-checks.ts';
import { makeLogger } from '../../../../shared-libs/logger.ts';

const log = makeLogger('ChatService');

/**
 * Marks the user as having accepted the groups they did accept.
 *
 * Between 2026-11-26 and 2026-12-02 accepting a group invitation moved the
 * chat to 'accepted' without setting the user's own `hasAccepted` (see
 * acceptChatInvitation in chat-creation.ts). Such a group never switches on,
 * and calls in it are dropped as coming from a chat not accepted here. The fix
 * covers invitations accepted from now on; this covers the records already
 * written.
 *
 * Only status 'accepted' is taken as proof. It is written by exactly one
 * thing - the user accepting on this device - and by nothing a peer sends.
 * 'partially-on' is not: an acceptance message names its own `initiator`, and
 * one naming this user moves an invited chat there. 'invited' is, of course,
 * left alone.
 *
 * Runs at every start and finds nothing once the records are right.
 */
export async function repairOwnAcceptanceOfGroups(
  data: Pick<DB, 'getChatList' | 'updateGroupChatRecord'>,
  ownAddr: string,
): Promise<string[]> {
  const repaired: string[] = [];
  for (const chat of data.getChatList()) {
    if (!chat.isGroupChat || (chat.status !== 'accepted')) {
      continue;
    }
    const { chatId, members } = chat as GroupChatDbEntry;
    const ownKey = findMemberKey(members, ownAddr);
    if (!ownKey || members[ownKey]?.hasAccepted) {
      continue;
    }
    await data.updateGroupChatRecord(chatId, {
      members: { ...members, [ownKey]: { ...members[ownKey], hasAccepted: true } },
    });
    repaired.push(chatId);
  }
  if (repaired.length > 0) {
    log.info(
      `Marked this user as having accepted ${repaired.length} group chat(s) accepted earlier: `
        + repaired.join(', '),
    );
  }
  return repaired;
}
