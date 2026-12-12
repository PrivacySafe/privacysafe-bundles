import type { ChatListItemView } from '~/chat.types.ts';
import type { Ui3nDialogComponentProps } from '@v1nt1248/3nclient-lib';

export interface ChatInfoDialogProps {
  chat: ChatListItemView;
  isMobileMode?: boolean;
  dialogProps?: Ui3nDialogComponentProps<void>;
}

/**
 * The one admin step an admin can take with a member of a group chat, and why
 * it cannot be taken right now, if it cannot (an i18n key).
 */
export interface MemberAdminAction {
  kind: 'make:admin' | 'remove:admin';
  disabledReason?: string;
}
