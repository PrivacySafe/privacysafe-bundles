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
import type { LocalMetadataInDelivery } from '../../../../types/chat.types.ts';
import { removeMsgFromDelivery } from '../../chat-service/utils/_msgs-related-methods.ts';
import type { DB } from '../../../types/index.ts';
import { makeLogger } from '../../../../shared-libs/logger.ts';
import {
  isInvitationResendScheduled,
  isLastResendSpent,
  planInvitationResend,
  scheduleInvitationResend,
} from '../invitation-resend.ts';

const log = makeLogger('InvitationDelivery');

/**
 * Log lines for a finished delivery of an invitation-type message: one per
 * recipient that failed, or a single one saying that it went through.
 *
 * Until 2026-12-06 a failed delivery left no trace at all. The invitee's chat
 * is already 'on' when the acceptance is queued (acceptChatInvitation), so an
 * acceptance that never reached the inviter showed nowhere, and the inviter saw
 * "pending" while the invitee was writing.
 */
export function describeInvitationDelivery(
  progress: web3n.asmail.DeliveryProgress,
): { level: 'error' | 'info'; line: string; err?: unknown }[] {
  const meta = progress.localMeta as LocalMetadataInDelivery | undefined;
  const what = `${meta?.invitationKind ?? 'invitation'} ${meta?.chatMessageId ?? '(no id)'}`
    + ` in chat ${meta?.chatId?.chatId ?? '(unknown)'}`;
  const recipients = progress.recipients ?? {};
  const failed = Object.keys(recipients).filter(addr => !!recipients[addr]?.err);
  if (failed.length === 0) {
    return [{ level: 'info', line: `Delivery of ${what} to ${Object.keys(recipients).join(', ')} ok` }];
  }
  return failed.map(addr => ({
    level: 'error' as const,
    line: `Delivery of ${what} to ${addr} failed`,
    // The error as it came: serializeDeliveryError() keeps only the message,
    // and "Cannot connect" without the url and the cause says nothing.
    err: recipients[addr].err,
  }));
}

/**
 * Handles the progress of sending invitation messages.
 *
 * Sync phantoms for invitation-related events are sent explicitly at the
 * point of the local DB change (chat-creation.ts), not from here - this
 * handler logs the outcome, plans a resend to the recipients that failed (see
 * invitation-resend.ts), and otherwise clears the delivery queue.
 *
 * Called by the delivery monitor and by the reconcile sweep, which finds a
 * finished delivery whose event was missed or whose resend a restart cut short.
 */
export async function handleInvitationSendingProgress({
  data,
  db,
}: {
  data: {
    id: string;
    progress: web3n.asmail.DeliveryProgress;
  };
  db: DB;
}) {
  const { id, progress } = data;

  if (!progress.allDone) {
    return;
  }
  // Already handled in this run; the sweep comes back to it every minute.
  if (isInvitationResendScheduled(id)) {
    return;
  }

  for (const { level, line, err } of describeInvitationDelivery(progress)) {
    if (level === 'error') {
      log.error(line, err);
    } else {
      log.info(line);
    }
  }

  const plan = planInvitationResend(progress);
  if (plan) {
    // The failed delivery stays on the list until its resend is handed over.
    scheduleInvitationResend({ deliveryId: id, progress, plan, data: db });
    return;
  }
  if ((progress.allDone === 'with-errors') && isLastResendSpent(progress)) {
    const meta = progress.localMeta as LocalMetadataInDelivery | undefined;
    log.error(
      `Gave up on ${meta?.invitationKind ?? 'invitation'} ${meta?.chatMessageId ?? id} `
        + `in chat ${meta?.chatId?.chatId ?? '(unknown)'}: the last of its resends failed too`,
    );
  }

  await removeMsgFromDelivery(id);
}
