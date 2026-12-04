/*
Copyright (C) 2025 3NSoft Inc.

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
import { computed, inject, onBeforeMount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { storeToRefs } from 'pinia';
import cloneDeep from 'lodash/cloneDeep';
import isEqual from 'lodash/isEqual';
import { DIALOGS_KEY, type DialogsPlugin, NOTIFICATIONS_KEY, NotificationsPlugin } from '@v1nt1248/3nclient-lib/plugins';
import type { Ui3nDialogEvent } from '@v1nt1248/3nclient-lib';
import { areAddressesEqual, includesAddress, toCanonicalAddress } from '@shared/address-utils';
import { areChatIdsEqual } from '@shared/chat-ids';
import { AUTO_DELETE_MESSAGES_BY_ID, autoDeleteOptionIdOf } from '@shared/constants';
import type { ContactsException, GroupChatView, PersonView } from '~/index';
import type { ChatInfoDialogProps, MemberAdminAction } from './types';
import { useAppStore } from '@main/common/store/app.store';
import { useContactsStore } from '@main/common/store/contacts.store';
import { useChatStore } from '@main/common/store/chat.store';
import ConfirmationDialog from '@main/common/components/dialogs/confirmation-dialog.vue';

export function useChatInfo(
  props: ChatInfoDialogProps,
  emits: { (event: 'action', value: { event: Ui3nDialogEvent }): void },
) {
  const { t } = useI18n();
  const { $createNotice } = inject<NotificationsPlugin>(NOTIFICATIONS_KEY)!;
  const dialogs = inject<DialogsPlugin>(DIALOGS_KEY)!;
  const { user: ownAddr } = storeToRefs(useAppStore());

  const contactsStore = useContactsStore();
  const { contactList } = storeToRefs(contactsStore);
  const { fetchContacts, addContact } = contactsStore;

  const chatStore = useChatStore();
  const { currentChat } = storeToRefs(chatStore);
  const { updateGroupMembers, updateGroupAdmins } = chatStore;

  /**
   * The chat as it is now, not as it was when the dialog opened.
   *
   * The desktop opens this dialog with a copy of the chat, so every change made
   * from it - an admin added, a member removed - left it showing the state
   * before, and the dialog closed itself after each one to hide that. The store's
   * current chat follows the chat's updates; the copy is only the fallback for a
   * chat that is not the one open in the window.
   */
  const chat = computed(() => {
    const live = currentChat.value;
    return (live && areChatIdsEqual(live, props.chat)) ? live : props.chat;
  });

  const editMembersMode = ref(false);
  const memberSearch = ref('');
  const userSearch = ref('');
  const isAddingContact = ref(false);
  const initialSelectedUsers = ref<(PersonView & { displayName: string })[]>([]);
  const selectedUsers = ref<(PersonView & { displayName: string })[]>([]);
  /** The member whose actions menu is open; one at a time. */
  const openMenuFor = ref<string | null>(null);
  /** Members whose admin rights are being changed right now. */
  const adminChangesInFlight = ref<string[]>([]);

  const chatCanonicalMembers = computed(() => {
    if (!chat.value.isGroupChat) {
      return {};
    }

    return Object.keys(chat.value.members || {}).reduce(
      (res, addr) => {
        const canonicalAddr = toCanonicalAddress(addr);
        res[canonicalAddr] = cloneDeep((chat.value as GroupChatView).members[addr]);
        return res;
      },
      {} as Record<string, { hasAccepted: boolean }>,
    );
  });

  const dialogWidth = computed(() => (props.isMobileMode ? '300px' : '380px'));

  const autoDeleteMessageInfo = computed(() => {
    const { settings } = chat.value;
    return AUTO_DELETE_MESSAGES_BY_ID[autoDeleteOptionIdOf(settings?.autoDeleteMessages)];
  });

  const allContacts = computed(() => {
    const value = cloneDeep(contactList.value);
    if (chat.value.isGroupChat) {
      for (const addr of Object.keys(chatCanonicalMembers.value)) {
        const isThereUser = value.find(c => toCanonicalAddress(c.mail) === addr);

        if (!isThereUser) {
          value.push({
            id: addr,
            mail: addr,
            displayName: addr,
          });
        }
      }
    } else {
      const addr = toCanonicalAddress(chat.value.peerAddr);
      const isThereUser = value.find(c => toCanonicalAddress(c.mail) === addr);
      if (!isThereUser) {
        value.push({
          id: addr,
          mail: addr,
          displayName: addr,
        });
      }
    }

    return value;
  });

  const members = computed<(PersonView & { displayName: string })[]>(() => {
    const addrsInChat = chat.value.isGroupChat
      ? Object.keys(chat.value.members).map(m => toCanonicalAddress(m))
      : [ownAddr.value, toCanonicalAddress(chat.value.peerAddr)];

    return allContacts.value.filter(c => includesAddress(addrsInChat, toCanonicalAddress(c.mail)));
  });

  const filteredMembers = computed(() =>
    members.value.filter(m => m.displayName.toLowerCase().includes(memberSearch.value.toLowerCase())),
  );

  const nonDeletableUsers = computed(() => {
    const me = contactList.value.find(c => toCanonicalAddress(c.mail) === ownAddr.value);
    return me
      ? [
          {
            ...me,
            displayName: 'Me',
          },
        ]
      : [];
  });

  const addBtnDisable = computed(() =>
    isEqual(initialSelectedUsers.value.slice().sort(), selectedUsers.value.slice().sort()),
  );

  function isUserAdmin(addr: string): boolean {
    if (chat.value.isGroupChat) {
      return includesAddress(chat.value.admins, addr);
    }

    return addr === ownAddr.value;
  }

  function isUserPending(addr: string): boolean {
    if (chat.value.isGroupChat) {
      return !chatCanonicalMembers.value[toCanonicalAddress(addr)]?.hasAccepted;
    }

    return toCanonicalAddress(addr) !== ownAddr.value && chat.value.status !== 'on';
  }

  function closeDialog() {
    emits('action', { event: 'close' });
  }

  async function openEditMode() {
    await fetchContacts();
    editMembersMode.value = true;
    userSearch.value = memberSearch.value;
    selectedUsers.value = cloneDeep(members.value);
    initialSelectedUsers.value = cloneDeep(selectedUsers.value);
  }

  function back() {
    editMembersMode.value = false;
    userSearch.value = '';
  }

  function isContactSelected(contact: PersonView & { displayName: string }): boolean {
    const userIndex = selectedUsers.value.findIndex(u => u.mail === contact.mail);
    return userIndex !== -1;
  }

  function selectUsers(user: PersonView & { displayName: string }) {
    const userIndex = selectedUsers.value.findIndex(u => u.mail === user.mail);
    if (userIndex === -1) {
      selectedUsers.value.push(user);
    } else {
      selectedUsers.value.splice(userIndex, 1);
    }
  }

  /**
   * Adds the address typed into the search to the user's contacts, from the
   * button the contact list shows when nothing matches. The contact list only
   * emits 'add:new'; nothing listened for it here, so the button did nothing,
   * and said nothing either. Same as in the chat creation dialog.
   */
  async function addNewContact(mail: string) {
    if (isAddingContact.value) {
      return;
    }
    isAddingContact.value = true;
    try {
      await addContact(mail);
    } catch (err) {
      const contactsErr = err as Partial<ContactsException>;
      const key = contactsErr?.contactAlreadyExists
        ? 'chat.contact.add.error.exists'
        : (contactsErr?.failASMailCheck
          ? 'chat.contact.add.error.check_failed'
          : 'chat.contact.add.error.unknown');
      console.error(`Failed to add contact ${mail}:`, err);
      $createNotice({
        type: 'error',
        content: t(key, { addr: mail }),
      });
    } finally {
      isAddingContact.value = false;
    }
  }

  function updateMembers() {
    const { members } = chat.value as GroupChatView;
    const updatedMembers = allContacts.value.reduce(
      (res, c) => {
        const { mail } = c;
        if (isContactSelected(c)) {
          const memberKey = memberKeyOf(mail);
          res[mail] = {
            hasAccepted: memberKey ? !!members[memberKey]?.hasAccepted : false,
          };
        }
        return res;
      },
      {} as Record<string, { hasAccepted: boolean }>,
    );

    // Back to the members, rather than closed: the list there follows the
    // chat (see `chat` above), so the change can be seen to have been made.
    updateGroupMembers(chat.value.chatId, updatedMembers).then(applied => {
      if (applied) {
        back();
      }
    });
  }

  /**
   * How a member is keyed in the chat's record. Not necessarily the way the
   * address is written in the contacts the list is built from: `members[mail]`
   * with the contact's spelling came out undefined for some members and threw.
   */
  function memberKeyOf(mail: string): string | undefined {
    if (!chat.value.isGroupChat) {
      return undefined;
    }
    const members = chat.value.members || {};
    return Object.hasOwn(members, mail)
      ? mail
      : Object.keys(members).find(key => areAddressesEqual(key, mail));
  }

  /** Whether the admin's actions are offered on the members' rows at all. */
  const canManageAdmins = computed(() => chat.value.isGroupChat && isUserAdmin(ownAddr.value));

  /**
   * The admin step on a member, and why it cannot be taken, if it cannot. The
   * reason is shown, not acted on silently: the old menu simply did not open
   * for such a member, and nothing said why.
   */
  function adminActionFor(mail: string): MemberAdminAction {
    const kind = isUserAdmin(mail) ? 'remove:admin' : 'make:admin';
    if (!chat.value.isGroupChat) {
      return { kind };
    }
    if ((kind === 'make:admin') && isUserPending(mail)) {
      return { kind, disabledReason: 'chat.info.user.menu.disabled.pending' };
    }
    if ((kind === 'remove:admin') && (chat.value.admins.length <= 1)) {
      return { kind, disabledReason: 'chat.info.user.menu.disabled.only_admin' };
    }
    return { kind };
  }

  function isAdminChangeInFlight(mail: string): boolean {
    return adminChangesInFlight.value.some(addr => areAddressesEqual(addr, mail));
  }

  /** A right click or a long press on a member's row: the same menu as its button. */
  function openMemberMenu({ mail }: { contactId: string; mail: string }) {
    if (!canManageAdmins.value || isAdminChangeInFlight(mail)) {
      return;
    }
    openMenuFor.value = mail;
  }

  function setMemberMenuOpen(mail: string, open: boolean) {
    if (open) {
      openMenuFor.value = mail;
    } else if (openMenuFor.value === mail) {
      openMenuFor.value = null;
    }
  }

  /**
   * Giving up one's own admin rights cannot be undone from here - only another
   * admin can give them back - so it is asked about first.
   */
  async function confirmOwnAdminRemoval(): Promise<boolean> {
    const res = await dialogs.$openDialog<boolean>(ConfirmationDialog, {
      dialogText: t('chat.info.user.menu.confirm_self_remove.text'),
      dialogProps: {
        title: t('chat.info.user.menu.confirm_self_remove.title'),
        ...(props.isMobileMode && { width: 300 }),
      },
    });
    return res.event === 'confirm';
  }

  /**
   * Makes a member an admin, or takes that away. The dialog stays open: the
   * row shows the change being made, and then its outcome.
   */
  async function changeAdminRights(mail: string, kind: MemberAdminAction['kind']) {
    if (!chat.value.isGroupChat || isAdminChangeInFlight(mail)) {
      return;
    }
    const action = adminActionFor(mail);
    if ((action.kind !== kind) || action.disabledReason) {
      return;
    }

    const currentAdmins = chat.value.admins;
    let updatedAdmins: string[];
    if (kind === 'make:admin') {
      if (includesAddress(currentAdmins, mail)) {
        $createNotice({
          type: 'error',
          content: t('chat.app_message.error.already_admin', { user: mail }),
        });
        return;
      }
      updatedAdmins = [...currentAdmins, mail];
    } else {
      if (!includesAddress(currentAdmins, mail)) {
        $createNotice({
          type: 'error',
          content: t('chat.app_message.error.already_not_admin', { user: mail }),
        });
        return;
      }
      if (areAddressesEqual(mail, ownAddr.value) && !(await confirmOwnAdminRemoval())) {
        return;
      }
      updatedAdmins = currentAdmins.filter(addr => !areAddressesEqual(addr, mail));
    }

    adminChangesInFlight.value = [...adminChangesInFlight.value, mail];
    try {
      await updateGroupAdmins(chat.value.chatId, updatedAdmins);
    } catch (err) {
      console.error(`Failed to change admin rights of ${mail}:`, err);
      $createNotice({
        type: 'error',
        content: t('chat.info.user.menu.error', { user: mail }),
      });
    } finally {
      adminChangesInFlight.value = adminChangesInFlight.value.filter(addr => addr !== mail);
    }
  }

  onBeforeMount(async () => {
    await fetchContacts();
  });

  return {
    ownAddr,
    nonDeletableUsers,
    dialogWidth,
    userSearch,
    memberSearch,
    isAddingContact,
    editMembersMode,
    openMenuFor,
    autoDeleteMessageInfo,
    members,
    filteredMembers,
    allContacts,
    addBtnDisable,
    selectedUsers,
    isUserAdmin,
    isUserPending,
    openEditMode,
    selectUsers,
    addNewContact,
    canManageAdmins,
    adminActionFor,
    isAdminChangeInFlight,
    openMemberMenu,
    setMemberMenuOpen,
    changeAdminRights,
    back,
    updateMembers,
    closeDialog,
  };
}
