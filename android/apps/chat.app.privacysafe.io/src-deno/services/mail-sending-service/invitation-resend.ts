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
 * Sending an invitation, an acceptance or a members update again when its
 * delivery to some recipient failed.
 *
 * Each of them goes out once, and a lost one is not noticed by anybody: an
 * acceptance that did not get through leaves the inviter with "pending" while
 * the invitee, whose chat is already on, writes into it. On the test stand of
 * 2026-12-06, with 3nweb.net timing out, 14 of 87 such deliveries failed, two
 * of them acceptances. The platform does not retry: `retryRecipient` of
 * DeliveryOptions is stored with the message and used nowhere
 * (core/asmail/delivery/msg.ts).
 *
 * The platform's delivery list is what keeps a pending resend: it is saved on
 * disk and restored at start, `localMeta` included, so a failed delivery is
 * left in it until its resend has been handed over. A resend lost to a closed
 * app is picked up by the reconcile sweep after the next start
 * (delivery-reconcile.ts).
 */

import type { ChatInvitationMsgV1, LocalMetadataInDelivery } from '../../../types/index.ts';
import type { DB } from '../../types/index.ts';
import { addMessageToDeliveryList } from './sending-primitives.ts';
import { removeMsgFromDelivery } from '../../utils/inbox-utils.ts';
import { makeLogger } from '../../../shared-libs/logger.ts';

const log = makeLogger('InvitationResend');

/**
 * Pauses before each resend. Longer than those of sync phantoms: the recipient
 * is somebody else, and the failure may be on their server.
 */
export const RESEND_DELAYS_MILLIS: readonly number[] = [
  30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000,
];

/**
 * Refusals that another attempt will not change: the address does not exist,
 * the recipient does not accept the user, the message cannot be taken at all.
 */
const PERMANENT_FAILURE_FLAGS = [
  'unknownRecipient',
  'domainNotFound',
  'noServiceRecord',
  'senderNotAllowed',
  'msgTooBig',
  'badRedirect',
  'recipientPubKeyFailsValidation',
] as const;

export function isRetryableDeliveryError(err: unknown): boolean {
  if (!err || (typeof err !== 'object')) {
    return true;
  }
  const flags = err as Record<string, unknown>;
  return !PERMANENT_FAILURE_FLAGS.some(flag => !!flags[flag]);
}

export interface InvitationResendPlan {
  body: ChatInvitationMsgV1;
  recipients: string[];
  /** Number of this resend, from 1. */
  attempt: number;
  delayMillis: number;
}

/**
 * What to send again after a finished delivery, or undefined when nothing is:
 * everybody got it, the failures are permanent, the attempts are spent, or the
 * delivery carries no body (one handed over before resending existed).
 */
export function planInvitationResend(
  progress: web3n.asmail.DeliveryProgress,
): InvitationResendPlan | undefined {
  if (!progress.allDone) {
    return;
  }
  const meta = progress.localMeta as LocalMetadataInDelivery | undefined;
  const body = meta?.invitationBody;
  if (!body) {
    return;
  }
  const recipients = Object.entries(progress.recipients ?? {})
    .filter(([, r]) => !!r?.err && isRetryableDeliveryError(r.err))
    .map(([addr]) => addr);
  if (recipients.length === 0) {
    return;
  }
  const attempt = (meta.resendAttempt ?? 0) + 1;
  if (attempt > RESEND_DELAYS_MILLIS.length) {
    return;
  }
  return { body, recipients, attempt, delayMillis: RESEND_DELAYS_MILLIS[attempt - 1] };
}

/**
 * Whether the attempts of this delivery are spent, for saying so in the log.
 */
export function isLastResendSpent(progress: web3n.asmail.DeliveryProgress): boolean {
  const meta = progress.localMeta as LocalMetadataInDelivery | undefined;
  return !!meta?.invitationBody && ((meta.resendAttempt ?? 0) >= RESEND_DELAYS_MILLIS.length);
}

/** Deliveries with a resend waiting, by the id of the failed delivery. */
const scheduledResends = new Map<string, ReturnType<typeof setTimeout>>();

export function isInvitationResendScheduled(deliveryId: string): boolean {
  return scheduledResends.has(deliveryId);
}

/**
 * Sends the plan's body again after its pause, to the failed recipients only,
 * and only then takes the failed delivery off the list - so that a resend cut
 * short by a closed app is planned again from that delivery after a restart.
 */
export function scheduleInvitationResend({
  deliveryId,
  progress,
  plan,
  data,
}: {
  deliveryId: string;
  progress: web3n.asmail.DeliveryProgress;
  plan: InvitationResendPlan;
  data: DB;
}): void {
  if (scheduledResends.has(deliveryId)) {
    return;
  }
  const meta = progress.localMeta as LocalMetadataInDelivery;
  const what = `${meta.invitationKind ?? 'invitation'} ${meta.chatMessageId ?? '(no id)'}`
    + ` in chat ${meta.chatId.chatId}`;

  log.warn(
    `Resending ${what} to ${plan.recipients.join(', ')} in ${Math.round(plan.delayMillis / 1000)}s, `
      + `attempt ${plan.attempt} of ${RESEND_DELAYS_MILLIS.length}`,
  );

  const timer = setTimeout(async () => {
    try {
      if (!data.findChat(meta.chatId)) {
        log.info(`Not resending ${what}: the chat is gone`);
        await removeMsgFromDelivery(deliveryId);
        return;
      }
      await addMessageToDeliveryList(
        { msgType: 'chat', jsonBody: plan.body },
        plan.recipients,
        { ...meta, resendAttempt: plan.attempt },
      );
      await removeMsgFromDelivery(deliveryId);
    } catch (err) {
      // The failed delivery stays on the list, and the reconcile sweep plans
      // it again once this entry is cleared below.
      log.error(`Resend of ${what} could not be handed to delivery`, err);
    } finally {
      scheduledResends.delete(deliveryId);
    }
  }, plan.delayMillis);
  scheduledResends.set(deliveryId, timer);
}

export function stopInvitationResends(): void {
  for (const timer of scheduledResends.values()) {
    clearTimeout(timer);
  }
  scheduledResends.clear();
}
