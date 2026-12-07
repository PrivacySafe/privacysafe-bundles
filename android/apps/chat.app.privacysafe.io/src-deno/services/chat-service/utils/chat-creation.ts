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
  ChatSrvEmit,
  DB,
  FileStoreService,
  GroupChatDbEntry,
  MsgDbEntry,
  OTOChatDbEntry,
} from '../../../types/index.ts';
import type {
  GroupChatStatus,
  GroupChatView,
  SingleChatStatus,
  SingleChatView,
} from '../../../../types/chat.types.ts';
import type {
  AcceptedInvitationReference,
  ChatIdObj,
  ChatIncomingMessage,
  ChatInvitationMsgV1,
  ChatMessageId,
  GroupChatParameters,
  OneToOneChatParameters,
  UpdatedMembersInvitationData,
} from '../../../../types/asmail-msgs.types.ts';
import type { OpenChatCmdArg } from '../../../../types/chat-commands.types.ts';
import { LOGO_ICON_AS_ARRAY } from '../../../../src-main/common/constants/files.ts';
import { AppSettings } from '../../../utils/app-settings.ts';
import {
  sendChatInvitation,
  makeInvitationPhantom,
  makeInvitationAcceptedPhantom,
  queueSyncPhantom,
} from '../../mail-sending-service/index.ts';
import { makeDbRecordException } from '../../../utils/exceptions.ts';
import { replaceSystemNotification } from '../../../utils/system-notifications.ts';
import { generateChatMessageId } from '../../../../shared-libs/chat-ids.ts';
import { areAddressesEqual, includesAddress } from '../../../../shared-libs/address-utils.ts';
import { toCanonicalAddress } from '../../../../shared-libs/address-utils.ts';
import { inviteChatId, serializeInvitation } from './_common.ts';
import { chatIdOfGroupChat, chatIdOfOTOChat, excludeAddrFrom } from './_chats-related-methods.ts';
import { makeMsgDbEntry, removeMessageFromInbox } from './_msgs-related-methods.ts';
import { processOrphanedForChatCreation } from './handle-incoming-sync.ts';
import type { ResyncCtx } from './msg-resync.ts';
import { chatEntityId } from './sync-versions.ts';
import { findMemberKey, isAddressList, isMembersRecord, normalizeChatName } from './peer-input-checks.ts';
import { makeLogger } from '../../../../shared-libs/logger.ts';

const log = makeLogger('ChatCreation');

/**
 * The user's own latest invitation among a chat's non-regular records: the one
 * an acceptance answers.
 */
export function latestOwnInvitation(msgs: MsgDbEntry[]): MsgDbEntry | undefined {
  let latest: MsgDbEntry | undefined;
  for (const msg of msgs) {
    if ((msg.chatMessageType !== 'invitation') || msg.isIncomingMsg) { continue; }
    if (!latest || (msg.timestamp > latest.timestamp)) {
      latest = msg;
    }
  }
  return latest;
}

/** Id prefix of the displayable "has accepted the invitation" record. */
const ACCEPTANCE_RECORD_PREFIX = 'accept-invitation:';

/**
 * Whether the chat already shows `sender`'s acceptance by a record made from
 * some other incoming message than `inboxMsgId`.
 *
 * That is a duplicate acceptance - an acceptance is resent when its delivery
 * reported a failure (invitation-resend.ts), and one the server did take in
 * spite of the reported failure arrives twice. The same inbox message seen
 * again (catch-up scans list it for as long as it stays in the inbox) is not a
 * duplicate here: its record has its own id and is left to the usual path.
 */
export function hasAcceptanceRecordFromOtherMsg(
  msgs: MsgDbEntry[],
  sender: string,
  inboxMsgId: string,
): boolean {
  const ownRecordId = `${ACCEPTANCE_RECORD_PREFIX}${inboxMsgId}`;
  return msgs.some(msg => {
    if ((msg.chatMessageType !== 'system') || !msg.chatMessageId.startsWith(ACCEPTANCE_RECORD_PREFIX)) {
      return false;
    }
    if (msg.chatMessageId === ownRecordId) {
      return false;
    }
    try {
      const { event, value } = JSON.parse(msg.body ?? '') as { event?: string; value?: { sender?: string } };
      return (event === 'accept:invitation') && !!value?.sender && areAddressesEqual(value.sender, sender);
    } catch {
      return false;
    }
  });
}

export async function chatCreation({
  data,
  emit,
  appSettings,
  ownAddr,
  filesStore,
  getAppDeviceId,
  nextSyncStamp,
  resync,
}: {
  data: DB;
  emit: ChatSrvEmit;
  appSettings: AppSettings;
  ownAddr: string;
  filesStore: FileStoreService;
  getAppDeviceId: () => string;
  nextSyncStamp: () => Promise<number>;
  resync?: ResyncCtx;
}) {
  /**
   * Phantoms of this chat's content may have arrived before the chat itself
   * and sit in the orphan buffer. Draining used to happen only when the chat
   * was created from an *own-devices* invitation sync; a chat created from a
   * peer's real invitation (or made locally) left them stuck until the 15-day
   * garbage collection - the chat existed, but stayed empty.
   */
  async function drainOrphanedSyncsOf(chatId: ChatIdObj): Promise<void> {
    try {
      await processOrphanedForChatCreation(data, emit, filesStore, chatId, ownAddr, resync);
    } catch (err) {
      log.error(`Failed to process orphaned syncs buffered before chat ${chatId.chatId} existed`, err);
    }
  }
  /**
   * An invitation phantom carries the chat record itself rather than a change
   * of one of its aspects, so there is no version to stamp - creation is
   * guarded by tombstones instead.
   */
  async function sendInvitationSync(
    chatId: ChatIdObj,
    chatMessageId: string,
    inviteData: ChatInvitationMsgV1['inviteData'],
  ): Promise<void> {
    const syncStamp = await nextSyncStamp();
    await queueSyncPhantom({
      db: data,
      ownAddr,
      phantom: makeInvitationPhantom({
        chatId,
        sourceDeviceId: getAppDeviceId(),
        timestamp: syncStamp,
        chatMessageId,
        inviteData,
      }),
      entity: { entityType: 'chat', entityId: chatEntityId(chatId), aspect: 'record' },
    });
  }

  async function sendInvitationAcceptedSync(
    chatId: ChatIdObj,
    status: GroupChatStatus | SingleChatStatus,
  ): Promise<void> {
    const syncStamp = await nextSyncStamp();
    await queueSyncPhantom({
      db: data,
      ownAddr,
      phantom: makeInvitationAcceptedPhantom({
        chatId,
        sourceDeviceId: getAppDeviceId(),
        timestamp: syncStamp,
        value: { sender: ownAddr, status },
      }),
      versions: [
        {
          entityType: 'chat',
          entityId: chatEntityId(chatId),
          aspect: 'status',
          ts: syncStamp,
          deviceId: getAppDeviceId(),
        },
      ],
    });
  }

  async function showSystemNotification(
    { sender, chatId, chatName }: { sender: string; chatId: ChatIdObj; chatName?: string },
  ) {
    const icon = Uint8Array.from(LOGO_ICON_AS_ARRAY);
    const notificationTitle = chatName
      ? await appSettings.t('app.notification.group_invite', { sender, chatName })
      : await appSettings.t('app.notification.invite', { sender });
    await replaceSystemNotification({
      icon,
      title: notificationTitle,
      cmd: {
        cmd: 'open-chat-with',
        params: [
          {
            chatId,
            peerAddress: sender,
          } as OpenChatCmdArg,
        ],
      },
    });
  }

  /**
   * Puts a peer's acceptance of an invitation into the chat history.
   *
   * `timestamp` is the message's `deliveryTS`, not the moment of processing, and
   * that is the whole point of passing it in: the history is ordered by
   * timestamp alone (ORDER BY timestamp in msgs-db.ts), while this record is
   * created by every one of the user's devices on its own from the same shared
   * inbox message - there is no phantom for it. A device that reads that message
   * an hour later used to stamp it with its own clock, which put the acceptance
   * of an invitation *after* every message that followed it (seen on a device
   * started 13 minutes into a chat, 2026-08-14). deliveryTS is stamped once by
   * the ASMail server, so all devices derive the same one - the same reasoning as
   * for a peer's system events, spelled out in chat-renaming.ts.
   */
  async function createDisplayableSystemMessage({
    chatId,
    sender,
    dedupeKey,
    timestamp,
  }: {
    chatId: ChatIdObj;
    sender: string;
    dedupeKey: string;
    timestamp: number;
  }) {
    const chatMessageId = `${ACCEPTANCE_RECORD_PREFIX}${dedupeKey}`;
    const existingMsg = await data.getMessage({ chatId, chatMessageId });
    if (existingMsg) {
      // Already created - this is a redelivery within the deferred inbox
      // removal window (P1); re-creating would either violate the messages
      // table PK (deterministic id) or, with a fresh random id, silently
      // duplicate this notification in the chat history.
      //
      // A record left by an earlier build carries the processing time instead of
      // deliveryTS, and a redelivery is the one occasion on which that can be
      // repaired: the id is deterministic, so this is the same record, and the
      // message keeps being listed by catch-up scans for the fifteen days it
      // stays in the inbox.
      if (existingMsg.timestamp !== timestamp) {
        const fixed = await data.updateMessageRecord({ chatId, chatMessageId }, { timestamp });
        if (fixed) {
          emit.message.updated(fixed);
          log.info(
            `Restamped the 'invitation accepted' record ${chatMessageId} from ${existingMsg.timestamp} `
              + `to the message's deliveryTS ${timestamp}, so that it sits where it belongs in history.`,
          );
        }
      }
      return;
    }

    const msg: MsgDbEntry = {
      groupChatId: chatId.isGroupChat ? chatId.chatId : null,
      otoPeerCAddr: chatId.isGroupChat ? null : chatId.chatId,
      chatMessageId,
      isIncomingMsg: false,
      incomingMsgId: null,
      groupSender: chatId.isGroupChat ? sender : null,
      body: JSON.stringify({
        event: 'accept:invitation',
        value: { sender },
      }),
      attachments: null,
      chatMessageType: 'system',
      relatedMessage: null,
      status: null,
      timestamp,
      history: null,
      reactions: null,
      settings: null,
      removeAfter: 0,
    };

    await data.addMessage(msg);
    emit.message.added(msg);
  }

  async function createOneToOneChat({
    peerAddr,
    name,
    ownName,
  }: Pick<SingleChatView, 'peerAddr' | 'name'> & { ownName: string }): Promise<ChatIdObj> {
    const existingChat = data.findChat({ isGroupChat: false, chatId: toCanonicalAddress(peerAddr) });

    if (existingChat) {
      return chatIdOfOTOChat(existingChat as OTOChatDbEntry);
    }

    const chat = await data.addOneToOneChat({
      peerAddr,
      name,
      settings: {
        autoDeleteMessages: '1',
      },
      status: 'initiated',
    });
    emit.chat.added(chat);

    // send invitations, recoding it locally as well
    const { chatMessageId, timestamp } = generateChatMessageId();
    const inviteData: OneToOneChatParameters = {
      type: 'oto-chat-invite',
      name: ownName,
    };
    const msg = makeMsgDbEntry('invitation', chatMessageId, {
      otoPeerCAddr: chat.peerCAddr,
      body: JSON.stringify(inviteData),
      timestamp,
    });

    await data.addMessage(msg);
    emit.message.added(msg);

    const chatId = chatIdOfOTOChat(chat);

    // own other devices must learn about this chat regardless of whether the
    // invitation ever reaches the peer
    await sendInvitationSync(chatId, chatMessageId, {
      type: 'oto-chat-invite',
      name, // peer's real display name (chat record), not ownName sent to the peer below
      status: chat.status,
      settings: chat.settings ?? undefined,
    });

    await sendChatInvitation(chatId, [peerAddr], {
      chatMessageId,
      inviteData,
    });

    await drainOrphanedSyncsOf(chatId);

    return chatId;
  }

  async function createGroupChat({
    chatId: groupChatId,
    name,
    members,
    admins,
  }: Pick<GroupChatView, 'chatId' | 'members' | 'admins' | 'name'>): Promise<ChatIdObj> {
    // some checks
    if (!includesAddress(Object.keys(members), ownAddr) || !includesAddress(admins, ownAddr)) {
      throw new Error(`Own address is not among of both members and admins`);
    }

    const existingChat = data.findChat({ isGroupChat: true, chatId: groupChatId });

    if (existingChat) {
      return chatIdOfGroupChat(existingChat as GroupChatDbEntry);
    }

    // create chat db record
    const chat = await data.addGroupChat({
      chatId: groupChatId,
      name,
      members,
      admins,
      settings: {
        autoDeleteMessages: '1',
      },
      status: 'initiated',
    });
    emit.chat.added(chat);
    const chatId = chatIdOfGroupChat(chat);

    // send invitations, recoding it locally as well
    const recipients = excludeAddrFrom(Object.keys(chat.members), ownAddr);
    if (recipients.length > 0) {
      const { chatMessageId, timestamp } = generateChatMessageId();
      const inviteData: GroupChatParameters = {
        type: 'group-chat-invite',
        groupChatId,
        name,
        members,
        admins,
      };

      const msg = makeMsgDbEntry('invitation', chatMessageId, {
        groupChatId: chat.chatId,
        body: JSON.stringify(inviteData),
        timestamp,
      });
      await data.addMessage(msg);
      emit.message.added(msg);

      // own other devices must learn about this chat regardless of whether
      // the invitation ever reaches any peer
      await sendInvitationSync(chatId, chatMessageId, {
        ...inviteData,
        status: chat.status,
        settings: chat.settings ?? undefined,
      });

      await sendChatInvitation(chatId, recipients, { chatMessageId, inviteData });
    }

    await drainOrphanedSyncsOf(chatId);

    return chatId;
  }

  /* Creating a new one-to-one chat based on an invitation message */
  async function handleOTOChatInvitation(
    sender: string,
    chatMessageId: string,
    inviteParams: OneToOneChatParameters,
    incomingMsgId: string,
    deliveryTS: number,
    neverContactedInitiator: boolean,
  ): Promise<void> {
    // create chat db record
    const chat = await data.addOneToOneChat({
      peerAddr: sender,
      name: inviteParams.name,
      settings: {
        autoDeleteMessages: '1',
      },
      status: 'invited',
    });
    emit.chat.added(chat);

    // record locally invitation message
    const msg = makeMsgDbEntry('invitation', chatMessageId, {
      isIncomingMsg: true,
      incomingMsgId,
      otoPeerCAddr: chat.peerCAddr,
      body: serializeInvitation({
        ...inviteParams,
        neverContactedInitiator,
      }),
      status: 'unread',
      timestamp: deliveryTS,
      removeAfter: 0,
      settings: null,
    });

    await data.addMessage(msg);
    emit.message.added(msg);
    await showSystemNotification({ sender, chatId: { isGroupChat: false, chatId: chat.peerCAddr } });
    await drainOrphanedSyncsOf({ isGroupChat: false, chatId: chat.peerCAddr });
  }

  /* Creating a new group chat based on an invitation message */
  async function handleGroupChatInvitation(
    sender: string,
    chatMessageId: string,
    inviteParams: GroupChatParameters,
    incomingMsgId: string,
    deliveryTS: number,
    neverContactedInitiator: boolean,
  ): Promise<void> {
    // create chat db record
    const chat = await data.addGroupChat({
      chatId: inviteParams.groupChatId,
      name: inviteParams.name,
      members: inviteParams.members!,
      admins: inviteParams.admins!,
      settings: {
        autoDeleteMessages: '1',
      },
      status: 'invited',
    });
    emit.chat.added(chat);

    // record locally invitation message
    const msg = makeMsgDbEntry('invitation', chatMessageId, {
      isIncomingMsg: true,
      incomingMsgId,
      groupSender: sender,
      groupChatId: inviteParams.groupChatId,
      body: serializeInvitation({
        ...inviteParams,
        neverContactedInitiator,
      }),
      status: 'unread',
      timestamp: deliveryTS,
      removeAfter: 0,
      settings: null,
    });

    await data.addMessage(msg);
    emit.message.added(msg);
    await showSystemNotification({
      sender,
      chatId: { isGroupChat: true, chatId: chat.chatId },
      chatName: chat.name,
    });
    await drainOrphanedSyncsOf({ isGroupChat: true, chatId: chat.chatId });
  }

  /**
   * A group invitation with its members and admins in a shape that can be
   * stored: valid addresses, canonical keys, no duplicates, admins among the
   * members, a sane size and name. What the inviter says about who is in the
   * group cannot be verified here - only that it makes sense.
   */
  function checkedGroupInvitation(
    inviteData: GroupChatParameters,
  ): (GroupChatParameters & Required<Pick<GroupChatParameters, 'members' | 'admins'>>) | undefined {
    const { members, admins } = inviteData;
    if (!isMembersRecord(members) || !isAddressList(admins) || (typeof inviteData.groupChatId !== 'string')) {
      return;
    }
    // Keys stay as sent (other code looks members up by the exact form), but two
    // spellings of one address would be two members that are one person.
    const seen = new Set<string>();
    const checkedMembers: Record<string, { hasAccepted: boolean }> = {};
    for (const [addr, { hasAccepted }] of Object.entries(members)) {
      const canon = toCanonicalAddress(addr);
      if (seen.has(canon)) {
        return;
      }
      seen.add(canon);
      checkedMembers[addr] = { hasAccepted };
    }
    if (!admins.every(a => seen.has(toCanonicalAddress(a)))) {
      return;
    }
    return {
      ...inviteData,
      name: normalizeChatName(inviteData.name) ?? '',
      members: checkedMembers,
      admins: [...admins],
    };
  }

  async function handleMalformedInvitation(msgId: string): Promise<void> {
    return await removeMessageFromInbox(
      msgId,
      `Incoming chat invitation message ${msgId} is malformed. Removing it from inbox.`,
    );
  }

  async function handleOTOChatInvitationAcceptance(
    chat: OTOChatDbEntry,
    chatMessageId: string,
    chatParams: OneToOneChatParameters,
    msgId: string,
  ): Promise<boolean> {
    const chatId = chatIdOfOTOChat(chat);
    const id: ChatMessageId = { chatId, chatMessageId };

    // Only an invitation this user sent can be accepted. A peer that had itself
    // invited the user ('invited' here) used to switch the chat on by sending an
    // acceptance of its own, without the user ever deciding.
    if (chat.status !== 'initiated') {
      if (chat.status === 'on') {
        // Already applied: the catch-up started by switching the chat on reads
        // this very acceptance again, and a resent one (invitation-resend.ts)
        // may come twice. Neither is anything to be warned about.
        log.info(`Acceptance from ${chat.peerCAddr} of a chat already on; ignoring it`);
      } else {
        log.warn(`Acceptance from ${chat.peerCAddr} of a chat in status ${chat.status}; ignoring it`);
      }
      await data.scheduleInboxMsgRemoval(msgId);
      return false;
    }

    await switchOTOChatOn(chat, id, normalizeChatName(chatParams?.name));

    await data.scheduleInboxMsgRemoval(msgId);
    return true;
  }

  /**
   * What an acceptance does to a one-to-one chat the user started: the chat
   * goes 'on', and the user's own invitation is marked read - which is what
   * the GUI shows as "accepted" in place of "pending".
   */
  async function switchOTOChatOn(
    chat: OTOChatDbEntry,
    invitationId: ChatMessageId | undefined,
    name?: string,
  ): Promise<void> {
    const updatedChat = await data.updateOTOChatRecord(chat.peerCAddr, {
      ...(name && { name }),
      status: 'on',
    });
    updatedChat && emit.chat.updated(updatedChat);

    if (!invitationId) {
      return;
    }
    const msg = await data.getMessage(invitationId);
    if (msg && msg.status !== 'read') {
      // XXX add in history of this message an update of name with acceptance?
      const updatedMsg = await data.updateMessageRecord(invitationId, {
        status: 'read',
      });
      updatedMsg && emit.message.updated(updatedMsg);
    }
  }

  /**
   * Switches on a one-to-one chat the user started when a regular message
   * comes from the invited peer while the chat still waits for the acceptance.
   *
   * The peer's client sends regular messages only after accepting, so such a
   * message is itself the acceptance. Waiting for the acceptance message alone
   * left the user with "pending" and none of the peer's replies whenever that
   * one message was lost, could not be opened, or simply came late (2026-12-06:
   * a user reported exactly this while the peer was already writing). The
   * sender of an ASMail message is vouched for by the platform, and a
   * one-to-one chat id is the peer's address, so only the invited peer can do
   * this, and only in a chat the user opened to them.
   *
   * Returns whether the chat was switched on. The inbox message is not touched:
   * it is an ordinary message and goes on along the ordinary path.
   */
  async function acceptOTOChatImplicitly(
    chat: OTOChatDbEntry,
    message: ChatIncomingMessage,
  ): Promise<boolean> {
    if (chat.status !== 'initiated') {
      return false;
    }
    const chatId = chatIdOfOTOChat(chat);
    const invitation = latestOwnInvitation(data.getNotRegularMessagesByChat(chatId));

    log.warn(
      `Chat with ${chat.peerCAddr} switched on by regular message ${message.msgId}: `
        + `no acceptance of invitation ${invitation?.chatMessageId ?? '(none on record)'} has arrived`,
    );

    await switchOTOChatOn(
      chat,
      invitation && { chatId, chatMessageId: invitation.chatMessageId },
    );
    await createDisplayableSystemMessage({
      chatId,
      sender: message.sender,
      dedupeKey: message.msgId,
      timestamp: message.deliveryTS,
    });
    return true;
  }

  async function handleGroupChatInvitationAcceptance(
    chat: GroupChatDbEntry,
    chatMessageId: string,
    acceptedInvitation: AcceptedInvitationReference,
    incomingMessage: ChatIncomingMessage,
  ): Promise<boolean> {
    const chatId = chatIdOfGroupChat(chat);
    const id: ChatMessageId = { chatId, chatMessageId };

    // Only somebody who was invited accepts. The group id and the message id
    // come from the body, and both are known to anybody who ever was in the
    // group, so without this a removed member put themselves back in - and got
    // every message the user sent to the group from then on.
    const senderKey = findMemberKey(chat.members, incomingMessage.sender);
    if (!senderKey) {
      log.warn(
        `Acceptance from ${incomingMessage.sender}, who is not a member of group ${chat.chatId}; ignoring it`,
      );
      await data.scheduleInboxMsgRemoval(incomingMessage.msgId);
      return false;
    }

    // A second delivery of an acceptance already applied: a second "accepted"
    // record and another members update to everybody would be all it adds.
    // Both conditions, not hasAccepted alone: a phantom from the user's other
    // device may set hasAccepted before this device has made its record.
    if (
      chat.members[senderKey]?.hasAccepted
      && hasAcceptanceRecordFromOtherMsg(
        data.getNotRegularMessagesByChat(chatId), incomingMessage.sender, incomingMessage.msgId,
      )
    ) {
      log.info(
        `Acceptance ${incomingMessage.msgId} from ${incomingMessage.sender} in group ${chat.chatId} `
          + `is a duplicate of one already applied; removing it`,
      );
      await data.scheduleInboxMsgRemoval(incomingMessage.msgId);
      return false;
    }

    const msg = (typeof chatMessageId === 'string') ? await data.getMessage(id) : undefined;

    if (msg && msg.status !== 'read') {
      const updatedMsg = await data.updateMessageRecord(id, {
        status: 'read',
      });

      updatedMsg && emit.message.updated(updatedMsg);
    }

    const chatInitiator = (
      (incomingMessage.jsonBody as ChatInvitationMsgV1).inviteData as AcceptedInvitationReference
    )?.initiator;

    const updatedChatMembers = { ...chat.members };
    msg && (updatedChatMembers[senderKey] = { hasAccepted: true });

    const areAllMembersAccepted = !Object.values(updatedChatMembers).some(data => !data?.hasAccepted);
    const ownKey = findMemberKey(updatedChatMembers, ownAddr);

    let status: GroupChatStatus | undefined;
    if (
      areAllMembersAccepted ||
      (!areAllMembersAccepted && chatInitiator !== ownAddr && !!ownKey && updatedChatMembers[ownKey].hasAccepted)
    ) {
      status = 'on';
    } else {
      status = chatInitiator === ownAddr ? 'partially-on' : chat.status;
    }

    const updatedChat = await data.updateGroupChatRecord(chat.chatId, {
      members: updatedChatMembers,
      status,
    });

    updatedChat && emit.chat.updated(updatedChat);

    await data.scheduleInboxMsgRemoval(incomingMessage.msgId);

    const updateMembersData: UpdatedMembersInvitationData = {
      type: 'updated-members-invitation-data',
      chatId,
      members: Object.keys(updatedChatMembers).reduce((res, addr) => {
        const { hasAccepted } = updatedChatMembers[addr];
        if (hasAccepted) {
          res.push(addr);
        }

        return res;
      }, [] as string[]),
    };

    await sendChatInvitation(
      chatId,
      Object.keys(updatedChatMembers).reduce((res, addr) => {
        if (addr !== ownAddr) {
          res.push(addr);
        }
        return res;
      }, [] as string[]),
      { chatMessageId, inviteData: updateMembersData },
    );
    return true;
  }

  async function handleInvitationAcceptance(
    sender: string,
    acceptedInvitation: AcceptedInvitationReference,
    message: ChatIncomingMessage,
  ): Promise<void> {
    const { groupChat, oneToOneChat, chatMessageId } = acceptedInvitation;
    const chatId = inviteChatId(sender, acceptedInvitation);

    if (!chatId) {
      return await removeMessageFromInbox(
        message.msgId,
        `Incoming chat invitation acceptance message ${message.msgId} is malformed. Removing it from inbox.`,
      );
    }

    const chat = data.findChat(chatId);
    if (!chat) {
      await removeMessageFromInbox(
        message.msgId,
        `Incoming chat invitation acceptance message ${message.msgId} is for unknown chat. Removing it from inbox.`,
      );
      return;
    }

    let applied = false;
    if (oneToOneChat && !chat.isGroupChat) {
      applied = await handleOTOChatInvitationAcceptance(chat, chatMessageId, oneToOneChat, message.msgId);
    } else if (groupChat && chat.isGroupChat) {
      applied = await handleGroupChatInvitationAcceptance(
        chat,
        chatMessageId,
        acceptedInvitation!,
        message,
      );
    }
    if (!applied) {
      return;
    }

    await createDisplayableSystemMessage({
      chatId,
      sender,
      dedupeKey: message.msgId,
      timestamp: message.deliveryTS,
    });
  }

  async function handleUpdateMembersInvitationData(
    sender: string,
    chatId: ChatIdObj,
    acceptedMembers: string[],
    incomingMessage: ChatIncomingMessage,
  ): Promise<void> {
    const chat = data.findChat(chatId);
    if (!chat) {
      await removeMessageFromInbox(
        incomingMessage.msgId,
        `Incoming chat invitation acceptance message ${incomingMessage.msgId} is for unknown chat. Removing it from inbox.`,
      );
      return;
    }

    if (!chat.isGroupChat || !includesAddress(chat.admins, sender) || !isAddressList(acceptedMembers)) {
      await removeMessageFromInbox(
        incomingMessage.msgId,
        `Members update ${incomingMessage.msgId} from ${sender} is not from an admin or is malformed. Removing it from inbox.`,
      );
      return;
    }
    const { members } = chat;

    // An admin tells who of the known members has accepted. It does not speak
    // for this user: whether the user accepted is the user's own decision, and
    // taking it from the list used to switch the chat on before they had.
    const ownKey = findMemberKey(members, ownAddr);
    const hasOwnAccepted = !!ownKey && !!members[ownKey]?.hasAccepted;
    const newAcceptedMembers = Object.keys(members).reduce((res, addr) => {
      const hasAccepted = members[addr]?.hasAccepted;
      if (!hasAccepted && (addr !== ownKey) && includesAddress(acceptedMembers, addr)) {
        res.push(addr);
      }
      return res;
    }, [] as string[]);

    const switchesOn = hasOwnAccepted && includesAddress(acceptedMembers, ownAddr) && (chat.status !== 'on');
    if ((newAcceptedMembers.length === 0) && !switchesOn) {
      await data.scheduleInboxMsgRemoval(incomingMessage.msgId);
      return;
    }

    const updatedChatMembers = { ...members };

    for (const acceptedMember of newAcceptedMembers) {
      if (acceptedMember !== ownAddr) {
        await createDisplayableSystemMessage({
          chatId,
          sender: acceptedMember,
          dedupeKey: `${incomingMessage.msgId}:${acceptedMember}`,
          timestamp: incomingMessage.deliveryTS,
        });
      }

      updatedChatMembers[acceptedMember] = { hasAccepted: true };
    }

    const updatedChat = await data.updateGroupChatRecord(chatId.chatId, {
      members: updatedChatMembers,
      ...(switchesOn && { status: 'on' }),
    });

    updatedChat && emit.chat.updated(updatedChat);

    await data.scheduleInboxMsgRemoval(incomingMessage.msgId);
  }

  /* Creating a new chat based on an invitation message (entry point) */
  async function handleChatInvitation(msg: ChatIncomingMessage): Promise<void> {
    const { sender, jsonBody, deliveryTS, establishedSenderKeyChain } = msg;
    const neverContactedInitiator = !establishedSenderKeyChain;
    const { chatMessageId, inviteData } = jsonBody as ChatInvitationMsgV1;

    if (inviteData.type === 'invite-acceptance') {
      return await handleInvitationAcceptance(sender, inviteData, msg);
    }

    if (inviteData.type === 'updated-members-invitation-data') {
      return await handleUpdateMembersInvitationData(sender, inviteData.chatId, inviteData.members, msg);
    }

    const chatId = inviteChatId(sender, inviteData);

    if (!chatId) {
      return handleMalformedInvitation(msg.msgId);
    }

    if (data.findChat(chatId)) {
      return removeMessageFromInbox(
        msg.msgId,
        `Incoming chat invitation message ${msg.msgId} is for existing chat. Removing it from inbox.`,
      );
    }

    switch (inviteData.type) {
      case 'oto-chat-invite': {
        await handleOTOChatInvitation(
          sender,
          chatMessageId,
          { ...inviteData, name: normalizeChatName(inviteData.name) ?? '' },
          msg.msgId,
          deliveryTS,
          neverContactedInitiator,
        );
        return data.scheduleInboxMsgRemoval(msg.msgId);
      }

      case 'group-chat-invite': {
        const params = checkedGroupInvitation(inviteData);
        if (
          params &&
          includesAddress(Object.keys(params.members), ownAddr) &&
          includesAddress(Object.keys(params.members), sender) &&
          includesAddress(params.admins, sender)
        ) {
          await handleGroupChatInvitation(
            sender,
            chatMessageId,
            params,
            msg.msgId,
            deliveryTS,
            neverContactedInitiator,
          );
          return data.scheduleInboxMsgRemoval(msg.msgId);
        }

        return handleMalformedInvitation(msg.msgId);
      }

      default:
        return handleMalformedInvitation(msg.msgId);
    }
  }

  async function acceptChatInvitation(chatId: ChatIdObj, chatMessageId: string, ownName: string): Promise<void> {
    const chat = data.findChat(chatId);
    const id: ChatMessageId = { chatId, chatMessageId };
    const msg = await data.getMessage(id);

    if (!chat) {
      throw makeDbRecordException({ chatNotFound: true });
    } else if (!msg) {
      throw makeDbRecordException({ invitationNotFound: true });
    } else if (chat.status !== 'invited') {
      return;
    }

    if (msg.status !== 'read') {
      const updatedMsg = await data.updateMessageRecord(id, {
        status: 'read',
      });

      emit.message.updated(updatedMsg);
    }

    // Whom the invitation came from: the address the acceptance goes back to,
    // and `initiator` of AcceptedInvitationReference, by which the receiving
    // side tells whether it is itself the chat's initiator (that decides the
    // status a group chat moves to, see handleGroupChatInvitationAcceptance()).
    // `groupSender` is filled only in group chats, so for a one-to-one chat the
    // initiator is the chat's peer - and it is indeed the side that sent the
    // invitation, since only an incoming invitation puts a chat into the
    // `invited` status checked above.
    const initiator = chatId.isGroupChat ? msg.groupSender : (chat as OTOChatDbEntry).peerAddr;
    if (!initiator) {
      throw makeDbRecordException({
        invalidChatInsertData: true,
        message: `Invitation ${chatMessageId} has no sender recorded, so there is nobody to accept it to`,
      });
    }

    if (chatId.isGroupChat) {
      // Accepting is the one place that says the user has accepted. An admin's
      // list of who accepted no longer does (it does not speak for the user,
      // see handleUpdateMembersInvitationData), and for a week nothing did:
      // the status moved to 'accepted' while the user's own `hasAccepted`
      // stayed false, so the group never switched on, and a call in it was
      // dropped as a call from a chat not accepted here (2026-12-02).
      const members = { ...(chat as GroupChatDbEntry).members };
      const ownKey = findMemberKey(members, ownAddr);
      if (ownKey) {
        members[ownKey] = { ...members[ownKey], hasAccepted: true };
      }
      const updatedChat = await data.updateGroupChatRecord(chatId.chatId, {
        status: 'accepted',
        ...(ownKey ? { members } : {}),
      });
      emit.chat.updated(updatedChat);

      if (updatedChat) {
        await sendInvitationAcceptedSync(chatId, updatedChat.status);
      }

      const inviteData: AcceptedInvitationReference = {
        type: 'invite-acceptance',
        chatMessageId,
        initiator,
        groupChat: {
          type: 'group-chat-invite',
          groupChatId: (chat as GroupChatDbEntry).chatId,
          addr: ownAddr,
          name: ownName,
        },
      };
      await sendChatInvitation(chatId, [initiator], { chatMessageId, inviteData });

      return;
    }

    const updatedChat = await data.updateOTOChatRecord(chatId.chatId, { status: 'on' });
    emit.chat.updated(updatedChat);

    if (updatedChat) {
      await sendInvitationAcceptedSync(chatId, updatedChat.status);
    }

    const inviteData: AcceptedInvitationReference = {
      type: 'invite-acceptance',
      chatMessageId,
      initiator,
      oneToOneChat: {
        type: 'oto-chat-invite',
        name: ownName,
      },
    };
    await sendChatInvitation(chatId, [initiator], { chatMessageId, inviteData });
  }

  return {
    createOneToOneChat,
    createGroupChat,
    handleChatInvitation,
    handleInvitationAcceptance,
    acceptOTOChatImplicitly,
    handleUpdateMembersInvitationData,
    acceptChatInvitation,
  };
}
