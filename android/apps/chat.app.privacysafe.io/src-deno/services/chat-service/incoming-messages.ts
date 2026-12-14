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
import type {
  ChatIdObj,
  ChatIncomingMessage,
  ChatInvitationMsgV1,
  ChatSyncMsgV1,
  ChatSystemMsgV1,
  PhantomSyncMsgDataBasedOnRegularMsgV1,
} from '../../../types/asmail-msgs.types.ts';
import type { ChatSrv } from '../../types/index.ts';
import { areAddressesEqual, includesAddress } from '../../../shared-libs/address-utils.ts';
import { areChatIdsEqual, chatIdToString } from '../../../shared-libs/chat-ids.ts';
import {
  canReceiveRegularMessages,
  checkChatMessageJSON,
  removeMessageFromInbox,
} from './utils/_msgs-related-methods.ts';
import { handleIncomingSync } from './utils/handle-incoming-sync.ts';
import { makeIncomingSystemMsgs } from './incoming-system-msgs.ts';
import { latestOwnInvitation } from './utils/chat-creation.ts';
import { refreshListingFloor } from './utils/refresh-floor.ts';
import type { ChatSrvCtx } from './chat-srv-ctx.ts';
import { isMsgNotFound, uniqueByMsgId } from '../mail-service/inbox-listing.ts';
import { makeLogger } from '../../../shared-libs/logger.ts';

const log = makeLogger('IncomingMessages');

/** How many listed messages a force-refresh walks before letting others run. */
const FORCE_REFRESH_YIELD_EVERY = 25;

/**
 * Names a phantom in a log line: its kind, and for a system event the event
 * itself. "Applied a sync message" without this says nothing about what got
 * synchronized, which is the only thing worth reading afterwards.
 */
function describeSyncPhantom(
  syncMsg: ChatSyncMsgV1<PhantomSyncMsgDataBasedOnRegularMsgV1 | ChatSystemMsgV1 | ChatInvitationMsgV1>,
): string {
  const { value } = syncMsg;
  const kind = (value as { chatMessageType?: string }).chatMessageType ?? 'unknown';
  const event = (value as ChatSystemMsgV1).chatSystemData?.event;
  return event ? `${kind}/${event}` : kind;
}

/**
 * Everything that comes into the chat service from the inbox: peers' messages,
 * invitations, and phantoms of the user's other devices - in the live flow and
 * in a refresh of one chat asked for by the user.
 */
export function makeIncomingMessages(ctx: ChatSrvCtx) {
  const {
    ownAddr,
    data,
    blacklistTracker,
    filesStore,
    syncActivity,
    resyncCtx,
    getAppDeviceId,
    localDataStore: localDataStoreSrv,
    emit: emitEventAfterAction,
    chatCreation,
    msgSending,
  } = ctx;

  /**
   * In-process listeners of incoming call system messages - the video chat
   * service, which needs them as its fallback for a lost 'call-declined' signal.
   * See ChatSrv.onIncomingCallSysMsg for why this is not a watch() subscription.
   */
  const callSysMsgHandlers = new Set<Parameters<ChatSrv['onIncomingCallSysMsg']>[0]>();

  function onIncomingCallSysMsg(
    handler: Parameters<ChatSrv['onIncomingCallSysMsg']>[0],
  ): () => void {
    callSysMsgHandlers.add(handler);
    return () => callSysMsgHandlers.delete(handler);
  }

  const { handleSystemMsg } = makeIncomingSystemMsgs(ctx, callSysMsgHandlers);

  function canReceiveInChat(chatId: ChatIdObj | undefined): boolean {
    const chat = chatId && data.findChat(chatId);
    if (!chat) {
      return false;
    }
    try {
      return canReceiveRegularMessages(chat, ownAddr);
    } catch {
      // A group chat that does not list the user among its members.
      return false;
    }
  }

  const chatsBeingCaughtUp = new Set<string>();

  /**
   * Picks up the regular messages a chat skipped while it could not receive
   * them.
   *
   * An incoming regular message of a chat that is still 'invited' is not
   * handled (see handleIncomingMsg) and the inbox watermark moves past it, so
   * nothing ever came back for it once the chat got switched on - the peer's
   * messages stayed in the inbox and never reached the history. The pass is
   * forceRefreshChat(): it lists the inbox from the chat's latest incoming
   * record, which for such a chat is the invitation itself.
   *
   * Not awaited: it is started from inside the processing of an inbox message,
   * and forceRefreshChat() goes through handleIncomingMsg() itself - the same
   * overlap a refresh asked for by the user has always had with the inbox queue.
   */
  function catchUpChatOpenedForReceiving(chatId: ChatIdObj, reason: string): void {
    const key = chatIdToString(chatId);
    if (chatsBeingCaughtUp.has(key)) {
      return;
    }
    chatsBeingCaughtUp.add(key);
    (async () => {
      try {
        log.info(`Chat ${chatId.chatId} can receive messages now (${reason}); catching up on the inbox`);
        const { listed, applied } = await forceRefreshChat(chatId);
        log.info(`Catch-up of chat ${chatId.chatId}: ${listed} listed, ${applied} added`);
      } catch (err) {
        log.error(`Catch-up of chat ${chatId.chatId} after it was switched on failed`, err);
      } finally {
        chatsBeingCaughtUp.delete(key);
      }
    })().catch(() => {});
  }

  async function handleIncomingMsg(msg: ChatIncomingMessage): Promise<void> {
    // Orphaned messages handling is implemented in handle-incoming-sync.ts
    // and in individual message handlers (handleRegularMsg, handleSystemMsg, etc.)

    const checkMsgBody = checkChatMessageJSON(msg);
    if (!checkMsgBody) {
      return await removeMessageFromInbox(
        msg.msgId,
        `Incoming chat message ${msg.msgId} failed body check. Removing it from inbox.`,
      );
    }

    // A phantom is sent by the user to their own address (sync-phantoms.ts), and
    // the sender of an ASMail message is vouched for by the platform, so the
    // sender is the one thing about a phantom that its body cannot claim. Every
    // other field - chatId, sourceDeviceId, timestamp, the change itself - is
    // whatever the body says, and is applied with the authority of the user's
    // own device: no admin check, no membership check. A 'synchronization' body
    // from anybody else is therefore a forgery, not a phantom, and none of the
    // user's devices needs it, so it goes from the inbox right away.
    if (checkMsgBody.chatMsgBody.chatMessageType === 'synchronization' && !areAddressesEqual(msg.sender, ownAddr)) {
      return await removeMessageFromInbox(
        msg.msgId,
        `Incoming chat message ${msg.msgId} is a sync message from ${msg.sender}, not from the user. Removing it from inbox.`,
      );
    }

    if (blacklistTracker && !areAddressesEqual(msg.sender, ownAddr) && blacklistTracker.isBlacklisted(msg.sender)) {
      // A message the history still holds was received before the blocking, and
      // only the user deletes what they have received. For one with attachments
      // the inbox message is also the only carrier of the file bytes, so taking
      // it off the server would leave the entry pointing at nothing.
      if (data.isMsgKeptForInboxMsg(msg.msgId)) {
        log.info(
          `Incoming chat message ${msg.msgId} is from blacklisted sender ${msg.sender}, but it was received before the blocking; leaving it alone.`,
        );
        return;
      }
      return await removeMessageFromInbox(
        msg.msgId,
        `Incoming chat message ${msg.msgId} is from blacklisted sender ${msg.sender}. Removing it from inbox.`,
      );
    }

    const { chatId, chatMsgBody } = checkMsgBody;

    if (chatMsgBody.chatMessageType === 'invitation') {
      const couldReceive = canReceiveInChat(chatId);
      await chatCreation.handleChatInvitation(msg);
      if (!couldReceive && canReceiveInChat(chatId)) {
        catchUpChatOpenedForReceiving(chatId, `invitation ${msg.msgId}`);
      }
      return;
    }

    if (chatMsgBody.chatMessageType === 'synchronization') {
      const currentDeviceId = getAppDeviceId();
      const syncMsg = chatMsgBody as ChatSyncMsgV1<
        PhantomSyncMsgDataBasedOnRegularMsgV1 | ChatSystemMsgV1 | ChatInvitationMsgV1
      >;
      const { sourceDeviceId } = syncMsg;

      if (currentDeviceId === sourceDeviceId) {
        // Inbox is shared across all of the user's own devices, so this device
        // must not remove it immediately - that would rob every other device of
        // ever seeing it. It is only scheduled for deferred removal (P0-3).
        //
        // The device id is printed, and not just implied by this branch, for a
        // reason that cost a whole debugging session: two app instances started
        // on the same data folder share this file, hence this id, and then every
        // phantom looks like this device's own on both of them - synchronization
        // is dead and no other line says so.
        log.info(
          `Sync message ${msg.msgId} is from this device (${currentDeviceId}). Scheduling deferred removal.`,
        );
        return await data.scheduleInboxMsgRemoval(msg.msgId);
      }

      // Noted on receipt rather than on a successful apply: seeing a phantom
      // from another device is by itself the proof that this user has one, and
      // that is what the indicator waits for before saying anything at all.
      await localDataStoreSrv.noteOtherDeviceSeen(sourceDeviceId);

      const couldReceive = canReceiveInChat(syncMsg.chatId);
      syncActivity.beginApplyingInbound();
      try {
        await handleIncomingSync({
          syncMsg,
          db: data,
          emit: emitEventAfterAction,
          ownAddr,
          filesStore,
          observeSyncStamp: ts => localDataStoreSrv.observeSyncStamp(ts),
          resync: resyncCtx,
        });
      } finally {
        syncActivity.endApplyingInbound();
      }

      if (!couldReceive && canReceiveInChat(syncMsg.chatId)) {
        catchUpChatOpenedForReceiving(syncMsg.chatId, `sync ${msg.msgId}`);
      }

      // Same reasoning: don't remove the phantom right after processing it here -
      // other devices (possibly offline right now) still need to see it.
      log.info(
        `Applied sync ${msg.msgId} from device ${sourceDeviceId} `
          + `(${describeSyncPhantom(syncMsg)}, ts ${syncMsg.timestamp}). Scheduling deferred removal.`,
      );
      return await data.scheduleInboxMsgRemoval(msg.msgId);
    }

    const chat = data.findChat(chatId);

    if (!chat) {
      // Not removed at once: on a fresh device the chat may still be on its way
      // - from an automatic backup, a chats resync or another device's invitation
      // phantom - and the inbox is shared with the user's other devices, which
      // may know the chat. On 2026-12-01 such messages were removed half a
      // minute before the backup restore brought their chats in. Left in the
      // inbox, the message is picked up by the catch-up that a chat able to
      // receive runs (catchUpChatOpenedForReceiving).
      log.info(
        `Incoming chat message ${msg.msgId}, type ${chatMsgBody.chatMessageType} has no known chat. Scheduling deferred removal.`,
      );
      return await data.scheduleInboxMsgRemoval(msg.msgId);
    }

    if (chat.isGroupChat && !includesAddress(Object.keys(chat.members), msg.sender)) {
      return await removeMessageFromInbox(
        msg.msgId,
        `Sender ${msg.sender} of ${msg.msgId} is not a member of group chat ${chat.chatId}. Removing it from inbox.`,
      );
    }

    if (chatMsgBody.chatMessageType === 'system') {
      return await handleSystemMsg(msg, chat, chatMsgBody);
    }

    if (chatMsgBody.chatMessageType === 'regular') {
      // A reply from the peer this user invited is the acceptance itself, even
      // when the acceptance message never came (see acceptOTOChatImplicitly).
      if (!chat.isGroupChat && (chat.status === 'initiated')) {
        if (await chatCreation.acceptOTOChatImplicitly(chat, msg)) {
          // Replies that came earlier were skipped while the chat waited. Started
          // before this message is recorded: the catch-up takes its listing floor
          // from the chat's latest incoming record, synchronously, and with this
          // message in place that floor would skip exactly those earlier replies.
          catchUpChatOpenedForReceiving(chatId, `implicit acceptance by ${msg.msgId}`);
          const switchedOn = data.findChat(chatId);
          if (switchedOn && canReceiveRegularMessages(switchedOn, ownAddr)) {
            await msgSending.handleRegularMsg(msg, switchedOn, chatMsgBody);
          }
          return;
        }
      }
      return canReceiveRegularMessages(chat, ownAddr)
        ? await msgSending.handleRegularMsg(msg, chat, chatMsgBody)
        : void 0;
    }

    return await removeMessageFromInbox(
      msg.msgId,
      `Incoming chat message ${msg.msgId} has unrecognized type. Removing it from inbox.`,
    );
  }

  /**
   * Pulls messages still sitting in the shared inbox for one chat, without the
   * live inbox subscription.
   *
   * The subscription can go quiet (a platform defect seen on 2026-08-16), and
   * then the user receives nothing at all. This method is the way out: the
   * listing starts at the chat's last incoming message - incoming records keep
   * the delivery timestamp, which is exactly what inbox.listMsgs() reads - and
   * every listed message that belongs to this chat goes through the ordinary
   * handleIncomingMsg(), so the database writes, events and notifications are
   * the same as for a message that arrived by itself.
   *
   * Webrtc-call messages are left alone: they belong to VideoChatSrv, and
   * handleIncomingMsg() would not recognize them (it removes an unrecognized
   * message from the inbox). The global inbox watermark is deliberately not
   * touched - the catch-up scan keeps owning it, and reprocessing here is
   * idempotent.
   */
  /**
   * Ids that getMsg() found gone from the server in this session. The listing
   * keeps returning them (2026-12-01: 22 such ids, each fetched 20-22 times by
   * repeated refreshes), and each fetch is a server round for nothing.
   */
  const goneInboxMsgIds = new Set<string>();

  /**
   * A refresh already running for a chat, so that the GUI asking again while
   * one is pending joins it instead of starting a second walk over the inbox.
   */
  const refreshesInFlight = new Map<string, Promise<{ listed: number; applied: number }>>();

  function forceRefreshChat(chatId: ChatIdObj): Promise<{ listed: number; applied: number }> {
    const key = chatIdToString(chatId);
    const running = refreshesInFlight.get(key);
    if (running) {
      return running;
    }
    const refresh = doForceRefreshChat(chatId).finally(() => refreshesInFlight.delete(key));
    refreshesInFlight.set(key, refresh);
    return refresh;
  }

  async function doForceRefreshChat(chatId: ChatIdObj): Promise<{ listed: number; applied: number }> {
    // The chat's last incoming message is the listing floor, so a pass does not
    // walk the whole shared inbox. It is not the measure of "new" though: the
    // listing can turn up system updates and phantoms of this device too, so
    // newness is gauged by the chat's own row count, which only a message that
    // actually adds a record moves.
    const startedAt = Date.now();
    const fromTS = refreshListingFloor(
      data.getLatestIncomingMsgTimestampInChat(chatId),
      latestOwnInvitation(data.getNotRegularMessagesByChat(chatId))?.timestamp,
    );
    const messagesBefore = data.countMessagesInChat(chatId);
    const listed = uniqueByMsgId(await w3n.mail!.inbox.listMsgs(fromTS));

    let walked = 0;
    let fetched = 0;
    let gone = 0;
    let failed = 0;
    for (const { msgId, msgType } of listed) {
      if (msgType !== 'chat') { continue; }
      if (goneInboxMsgIds.has(msgId)) { continue; }

      // A long walk must not starve everything else in this process: on
      // 2026-12-01 a refresh kept the component from answering the GUI's ping.
      walked += 1;
      if (walked % FORCE_REFRESH_YIELD_EVERY === 0) {
        await new Promise(resolve => setTimeout(resolve, 0));
      }

      const msg = await w3n.mail!.inbox.getMsg(msgId).catch(err => {
        if (isMsgNotFound(err)) {
          goneInboxMsgIds.add(msgId);
          gone += 1;
        } else {
          failed += 1;
          log.error(`Force-refresh: fail to get inbox message ${msgId}`, err);
        }
        return undefined;
      });
      if (!msg) { continue; }
      fetched += 1;

      const incoming = msg as ChatIncomingMessage;
      const body = incoming.jsonBody;
      if (body?.chatMessageType === 'webrtc-call') { continue; }

      let msgChatId: ChatIdObj | undefined;
      if (body?.chatMessageType === 'synchronization') {
        // A sync body from somebody else is a forgery (see handleIncomingMsg),
        // and its chatId must not even pick it for this chat. The live path
        // removes such a message from the inbox.
        if (!areAddressesEqual(incoming.sender, ownAddr)) { continue; }
        const syncMsg = body as ChatSyncMsgV1<
          PhantomSyncMsgDataBasedOnRegularMsgV1 | ChatSystemMsgV1 | ChatInvitationMsgV1
        >;
        // A phantom of this very device is the echo of a message sent here, not
        // a new message for the chat.
        if (syncMsg.sourceDeviceId === getAppDeviceId()) { continue; }
        msgChatId = syncMsg.chatId;
      } else {
        msgChatId = checkChatMessageJSON(incoming)?.chatId;
      }

      if (!msgChatId || !areChatIdsEqual(msgChatId, chatId)) { continue; }

      await handleIncomingMsg(incoming);
    }

    const applied = Math.max(0, data.countMessagesInChat(chatId) - messagesBefore);
    // The GUI may have stopped waiting long before this (2026-12-06: one getMsg
    // alone took ~45s to time out), so the pass accounts for itself here.
    log.info(
      `Force-refresh of chat ${chatId.chatId}: ${listed.length} listed from ${fromTS}, `
        + `${fetched} fetched, ${applied} added, ${gone} gone, ${failed} failed to fetch, `
        + `in ${Date.now() - startedAt}ms`,
    );
    return { listed: listed.length, applied };
  }

  return {
    handleIncomingMsg,
    forceRefreshChat,
    onIncomingCallSysMsg,
    canReceiveInChat,
    catchUpChatOpenedForReceiving,
  };
}

export type IncomingMessages = ReturnType<typeof makeIncomingMessages>;
