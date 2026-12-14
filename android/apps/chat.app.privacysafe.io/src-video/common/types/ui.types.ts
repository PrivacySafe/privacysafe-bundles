import type { ConnectionStatus } from './peer.types';
import type { SetupView } from '../utils/setup-progress';

export interface ConnectingPeer {
  peerAddr: string;
  peerName: string;
  status: ConnectionStatus;
  /** Already-resolved i18n text for this peer's status. */
  statusText: string;
}

/**
 * One tile of the call grid: a participant with media, or one who is still on
 * the way in (or will not come) and gets a placeholder in the same place.
 */
export interface CallTile {
  peerAddr: string;
  peerName: string;
  videoMuted: boolean;
  audioMuted: boolean;
  vaStream?: MediaStream;
  isReconnecting: boolean;
  /** Already-resolved i18n text for this peer's status. */
  statusText: string;
  /**
   * Nothing is in progress for this participant any more: they declined, did
   * not answer, could not be reached, or the link to them is gone.
   */
  settled: boolean;
  /** Steps of this window's own connection to the participant, while they matter. */
  setupView?: SetupView;
  /** How long the participant has been shown as reconnecting. */
  reconnectingForMs?: number;
  /** Number of the fresh connection attempt under way; 0 when there is none. */
  reconnectAttempt: number;
}

export interface DeviceOption {
  videoDevLabel: string;
  opt: MediaStreamConstraints;
}

export interface ShareOption {
  srcId: string;
  name: string;
  thumbnailURL: string;
  stream: Promise<MediaStream>;
  initiallySelected: boolean;
}

export interface ScreenShareOption extends ShareOption {
  display_id: string;
}

export interface WindowShareOption extends ShareOption {
  appIconURL?: string;
}

export interface SharedStream {
  srcId: string;
  stream: MediaStream;
  type: 'window' | 'screen';
  name: string;
}
