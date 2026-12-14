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
 * Recovery of message records whose sync carrier never arrived.
 *
 * A buffered orphan (see bufferOrphanedSync) assumes its target record is on
 * its way. That assumption can silently fail: an inbox message can be lost for
 * good (e.g. a delivery that was started and never completed is unretrievable
 * by every device), and then the orphan just ages out - the record exists on
 * other devices, this one never learns of it.
 *
 * This module makes the wait active: the device missing a record asks its own
 * other devices to repeat the record's phantom ('resync:msg-record' event, own
 * -devices channel only), and a device that has the record answers with a
 * repeated record phantom. Receiving a repeated record is idempotent, so
 * duplicate answers from several devices are safe; the answer carries the
 * record's original timestamp, so it cannot outrank changes made since.
 */

import {
  makeSystemEventPhantom,
  queueSyncPhantom,
} from '../../mail-sending-service/index.ts';
import {
  createSyncMsgBasedOnInvitationMsg,
  createSyncMsgBasedOnRegularMsg,
  createSyncMsgBasedOnSystemMsg,
} from './_msgs-related-methods.ts';
import { msgEntityId } from './sync-versions.ts';
import type {
  ChatIdObj,
  ChatInvitationMsgV1,
  ChatSystemMsgV1,
} from '../../../../types/asmail-msgs.types.ts';
import type { DB } from '../../../types/index.ts';
import type { SyncPhantom } from '../../mail-sending-service/sync-phantoms.ts';
import { MAX_RESYNC_ASKS_PER_SESSION } from '../../../../shared-libs/constants/index.ts';
import { makeLogger } from '../../../../shared-libs/logger.ts';

const log = makeLogger('MsgResync');

export interface ResyncCtx {
  db: DB;
  ownAddr: string;
  getAppDeviceId: () => string;
  nextSyncStamp: () => Promise<number>;
  /**
   * Targets already asked for in this session. One ask per session is enough:
   * every start-up repeats the ask for still-missing targets, so a record that
   * can be recovered is recovered, and one that cannot (no device has it) is
   * not asked for on every arriving update.
   */
  requestedTargets: Set<string>;
  /**
   * Targets already answered in this session. Asks live in the shared inbox
   * for as long as any other message, so a catch-up scan can replay one long
   * after it was answered - without this, every replay would send the record
   * again.
   */
  answeredTargets: Set<string>;
  /**
   * Tells that resync traffic must yield right now - a call is going on, and
   * its signalling shares the same ASMail delivery. Both asking and answering
   * step aside without marking their target done, so the work is picked up
   * when the coast is clear. Mutable: the check becomes available only after
   * the video chat service starts (see setResyncBusyCheck in chat-service.ts).
   */
  isBusy?: () => boolean;
  /**
   * Chats already asked for with 'resync:chats' in this session, by
   * chatIdToString(); '*' stands for the ask for all of them. See
   * chat-resync.ts - the same "once per session" reasoning as requestedTargets.
   */
  requestedChats: Set<string>;
  /**
   * 'resync:chats' asks whose answer had to wait for a call to end, so that a
   * replayed ask does not schedule a second wait.
   */
  deferredChatsAnswers: Set<string>;
  /**
   * The persisted side of 'resync:chats' (in the local data file). Absent in
   * the specs that do not exercise it; without it this device neither asks
   * for all chats on its first run nor remembers what it answered.
   */
  chatsResyncState?: ChatsResyncState;
}

export interface ChatsResyncState {
  /** This device is new, has had no answer yet, and the last ask is old enough. */
  isInitialAskDue(): Promise<boolean>;
  noteInitialAsked(requestId: string): Promise<void>;
  /** Ends the wait if `requestId` is one of the asks; returns whether it did. */
  noteInitialAnswered(requestId: string): Promise<boolean>;
  /** Keys of answered asks: a requestId, or `all@<deviceId>` for an ask for all chats. */
  wasAnswered(key: string): boolean;
  noteAnswered(key: string): Promise<void>;
}

export function makeResyncCtx(
  ctx: Omit<ResyncCtx, 'requestedTargets' | 'answeredTargets' | 'requestedChats' | 'deferredChatsAnswers'>,
): ResyncCtx {
  return {
    ...ctx,
    requestedTargets: new Set(),
    answeredTargets: new Set(),
    requestedChats: new Set(),
    deferredChatsAnswers: new Set(),
  };
}

/**
 * Asks the user's other devices to repeat the record of the given message.
 * Failure to ask must never break the processing that noticed the missing
 * record, so errors are only logged.
 *
 * Returns false when the ask was not sent - because it already went out this
 * session, the per-session cap is reached, or a call is on. Only the first of
 * those marks the target as requested; the other two leave it for a later
 * pass or the next session.
 */
export async function requestMsgRecordResync(
  ctx: ResyncCtx,
  chatId: ChatIdObj,
  chatMessageId: string,
): Promise<boolean> {
  const entityId = msgEntityId(chatId, chatMessageId);
  if (ctx.requestedTargets.has(entityId)) {
    return false;
  }
  if (ctx.isBusy?.()) {
    return false;
  }
  if (ctx.requestedTargets.size >= MAX_RESYNC_ASKS_PER_SESSION) {
    return false;
  }
  ctx.requestedTargets.add(entityId);

  try {
    await queueSyncPhantom({
      db: ctx.db,
      ownAddr: ctx.ownAddr,
      phantom: makeSystemEventPhantom({
        chatId,
        sourceDeviceId: ctx.getAppDeviceId(),
        timestamp: await ctx.nextSyncStamp(),
        chatSystemData: {
          event: 'resync:msg-record',
          value: { chatMessageId },
        },
      }),
      entity: { entityType: 'msg', entityId, aspect: 'record' },
    });
    log.info(`Requested resync of message record ${chatMessageId}`);
    return true;
  } catch (err) {
    log.error(`Failed to request resync of message record ${chatMessageId}`, err);
    return false;
  }
}

/**
 * How old an ask ('resync:msg-record' or 'resync:chats') may be and still get
 * an answer.
 *
 * An ask stays in the shared inbox long after it was made, and a catch-up scan
 * replays it. Answering such an ask is wasted at best: a device that is still
 * alive repeats its asks on its own starts (see requestChatsResyncAtStartup and
 * the start-up pass over the orphan buffer), so a fresh ask from it is coming
 * anyway, and a device that is gone gets nothing from the answer. On 2026-12-01
 * two fresh devices answered asks of 12 long-gone devices of the same user,
 * a full chats snapshot to each.
 *
 * 24 hours is a first guess, set well above the gap between starts of a
 * device in use; the "Not answering … ask" lines in the log are what to check
 * it against.
 */
export const RESYNC_ASK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Tells an ask too old to answer (see RESYNC_ASK_MAX_AGE_MS). */
export function isStaleResyncAsk(askTimestamp: number | undefined, now: number): boolean {
  return !!askTimestamp && now - askTimestamp > RESYNC_ASK_MAX_AGE_MS;
}

/**
 * Answers a 'resync:msg-record' ask: repeats the record's phantom if this
 * device has the record, stays silent if it doesn't. The phantom carries the
 * record's own timestamp - the answer restores a lost record, it must not
 * outrank changes made after that record was created.
 */
export async function respondToMsgRecordResync(
  ctx: ResyncCtx,
  chatId: ChatIdObj,
  chatMessageId: string,
): Promise<void> {
  const entityId = msgEntityId(chatId, chatMessageId);
  if (ctx.answeredTargets.has(entityId)) {
    // An ask stays in the shared inbox and can be replayed by a catch-up scan
    // long after it was answered; once per session is enough.
    return;
  }
  if (ctx.isBusy?.()) {
    // A record is a sizeable message; it must not compete with the signalling
    // of a call that is on. The asker repeats the ask on its next start.
    return;
  }

  const msg = await ctx.db.getMessage({ chatId, chatMessageId });
  if (!msg) {
    return;
  }

  const sourceDeviceId = ctx.getAppDeviceId();
  let phantom: SyncPhantom;

  if (msg.chatMessageType === 'regular') {
    phantom = createSyncMsgBasedOnRegularMsg({ msg, sourceDeviceId, timestamp: msg.timestamp });
  } else if (msg.chatMessageType === 'system') {
    let chatSystemData: ChatSystemMsgV1['chatSystemData'];
    try {
      chatSystemData = JSON.parse(msg.body!);
    } catch {
      return;
    }
    phantom = createSyncMsgBasedOnSystemMsg({
      chatId,
      sourceDeviceId,
      timestamp: msg.timestamp,
      msg: {
        v: 1,
        chatMessageType: 'system',
        chatMessageId,
        groupChatId: msg.groupChatId || undefined,
        chatSystemData,
      },
    });
  } else if (msg.chatMessageType === 'invitation') {
    let inviteData: ChatInvitationMsgV1['inviteData'];
    try {
      inviteData = JSON.parse(msg.body!);
    } catch {
      return;
    }
    phantom = createSyncMsgBasedOnInvitationMsg({
      chatId,
      sourceDeviceId,
      timestamp: msg.timestamp,
      msg: { chatMessageId, inviteData },
    });
  } else {
    return;
  }

  try {
    await queueSyncPhantom({
      db: ctx.db,
      ownAddr: ctx.ownAddr,
      phantom,
      entity: { entityType: 'msg', entityId, aspect: 'record' },
      // The phantom keeps the record's own time as its ordering token, but it
      // is journalled now: journalled at the record's time, any record older
      // than the synchronization window was aged out in the same pass and never
      // sent (28 answers lost on 2026-12-01).
      journalTs: Date.now(),
    });
    ctx.answeredTargets.add(entityId);
    log.info(`Answered resync ask for message record ${chatMessageId}`);
  } catch (err) {
    log.error(`Failed to answer resync ask for message record ${chatMessageId}`, err);
  }
}

/**
 * Start-up pass: repeats the ask for every record that buffered orphans are
 * still waiting for, up to the per-session cap. Together with the per-session
 * dedup in requestMsgRecordResync() this gives a retry-with-backoff shaped by
 * app restarts, with no extra state.
 *
 * Not part of the start-up critical path: it is fired on a delay, and skipped
 * outright while a call is on (see the timer in src-deno/index.ts) - resync
 * asks share ASMail delivery with the call's signalling.
 */
export async function requestResyncForStuckOrphans(ctx: ResyncCtx): Promise<void> {
  const targets = ctx.db.getStuckOrphanTargets();
  if (targets.length === 0) {
    return;
  }

  log.info(`Asking other devices for ${targets.length} message record(s) buffered orphans wait for`);

  let sent = 0;
  for (const { chatId, targetMessageId } of targets) {
    if (await requestMsgRecordResync(ctx, chatId, targetMessageId)) {
      sent += 1;
    }
  }

  if (sent < targets.length) {
    log.info(
      `Resync pass sent ${sent} ask(s) of ${targets.length}; the rest waits for the next session`,
    );
  }
}
