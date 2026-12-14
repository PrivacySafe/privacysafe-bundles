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
 * Shared PeerConnection Setup
 *
 * Extracts the common RTCPeerConnection event-handler wiring that was
 * duplicated between createClientChannel() and createHostChannel() in
 * client-channel.ts and host-channel.ts:
 * - onicecandidate → forward to signaling channel
 * - onconnectionstatechange → ICE restart on 'disconnected', grace period,
 *   quality monitor on 'connected'
 * - ICE diagnostics (gathering, server errors, connectivity checks) through
 *   ice-diagnostics.ts, into the log file
 *
 * The caller still owns onnegotiationneeded, ontrack, and ondatachannel
 * because those differ significantly between client and host.
 */

import type { ConnectionStatus } from '@video/common/types/peer.types';
import {
  mapConnectionState,
  attemptIceRestartWithRecovery,
  startQualityMonitor,
  createDisconnectGraceTimer,
} from './webrtc-utils';
import { attachIceDiagnostics, type IceProgressEvent } from './ice-diagnostics';
import { makeLogger } from '@shared/logger';

/**
 * The decisions taken on connection-state changes, in the log file: a call
 * that never connects ends in these lines, and the console they used to go to
 * leaves with the call window.
 */
const log = makeLogger('PeerConn');

/**
 * Options for setting up the shared RTCPeerConnection event handlers.
 */
export interface PcSetupOptions {
  /** Label for logging (e.g. `Client ${ownAddr} -> Host ${hostAddr}` or `Host -> Client ${clientAddr}`). */
  label: string;
  /** WebRTC configuration (ICE servers, etc.) — not used here but kept for API symmetry. */
  rtcConfig: RTCConfiguration;
  /** Called when a local ICE candidate is gathered. */
  onIceCandidate: (candidate: RTCIceCandidate) => void;
  /**
   * Called when the connection state changes to a mapped ConnectionStatus.
   * Also called with 'reconnecting' when ICE restart is attempted on 'disconnected'.
   */
  onConnectionStateChange: (state: ConnectionStatus) => void;
  /**
   * Called when the connection does not recover from 'disconnected' within
   * the grace period (DISCONNECT_GRACE_MILLIS). The caller decides what to do
   * (client: report 'failed'; host: removeClient).
   */
  onGraceTimeout: () => void;
  /**
   * Optional: called when a DataChannel is received from the remote peer.
   * Only the client uses this (host creates its own DataChannels).
   */
  onDataChannel?: (event: RTCDataChannelEvent) => void;
  /**
   * Called when an ICE restart needs a fresh offer that the queued
   * 'negotiationneeded' event cannot produce (connection stranded in
   * 'have-local-offer' — see attemptIceRestartWithRecovery). The caller runs
   * its negotiate path (client: negotiate(); host: negotiateWithClient()).
   */
  onRequestRenegotiate?: () => void;
  /**
   * Called when ICE gathering completes (`event.candidate === null`).
   * Used to flush the ASMail candidate batch (see createCandidateBatcher).
   */
  onIceGatheringComplete?: () => void;
  /**
   * Optional: age (ms) of the local offer currently in flight, or null when
   * none was sent. Lets the ICE-restart recovery keep a young offer alive
   * instead of rolling it back into a competing one (see
   * attemptIceRestartWithRecovery).
   */
  strandedOfferAgeMillis?: () => number | null;
  /**
   * Optional: structured ICE progress (gathering, server errors, connectivity
   * checks, selected pair, failure). The diagnostics log them regardless; this
   * is the hook for a "connecting, and here is what is being tried" indicator.
   */
  onIceProgress?: (e: IceProgressEvent) => void;
}

/**
 * Result of setting up the shared event handlers on an RTCPeerConnection.
 */
export interface PcSetupResult {
  /** The disconnect grace timer. Call clear() during cleanup. */
  disconnectGraceTimer: ReturnType<typeof createDisconnectGraceTimer>;
  /**
   * Stops the quality monitor interval if one was started, and the ICE
   * diagnostics. Call during cleanup.
   */
  stopQualityMonitor: () => void;
  /** Candidates received from the peer, for the ICE diagnostics. */
  noteRemoteCandidates: (list: readonly RTCIceCandidateInit[]) => void;
}

/**
 * Wires the shared RTCPeerConnection event handlers (ICE candidate forwarding,
 * connection state monitoring with grace period + ICE restart, quality monitor).
 *
 * The caller is still responsible for setting:
 * - `pc.onnegotiationneeded` (differs: client negotiate() vs host negotiateWithClient())
 * - `pc.ontrack` (differs: client onRemoteTrack vs host onClientTrack + SFU)
 * - `pc.ondatachannel` (client only; host creates its own DCs)
 *
 * @param pc - The RTCPeerConnection to configure.
 * @param opts - Configuration options.
 * @returns Cleanup handles (grace timer + quality monitor stop).
 */
export function setupPeerConnection(
  pc: RTCPeerConnection,
  opts: PcSetupOptions,
): PcSetupResult {
  const {
    label, onIceCandidate, onConnectionStateChange, onGraceTimeout, onDataChannel,
    onRequestRenegotiate, onIceGatheringComplete, strandedOfferAgeMillis, onIceProgress,
  } = opts;

  const iceDiagnostics = attachIceDiagnostics(pc, label, onIceProgress);

  const disconnectGraceTimer = createDisconnectGraceTimer();
  let stopQualityMonitor: () => void = () => {};
  // Whether this pc ever completed DTLS. Gates the ICE restart below.
  let hadConnected = false;

  // Handle ICE candidates - forward to the signaling channel.
  pc.onicecandidate = event => {
    // Logged by the ICE diagnostics (per candidate at debug, a summary at the
    // end of gathering).
    if (event.candidate) {
      onIceCandidate(event.candidate);
    } else {
      // End of gathering: the reliable moment to flush a candidate batch.
      onIceGatheringComplete?.();
    }
  };

  // Monitor connection state.
  //
  // 'disconnected' is a TRANSIENT ICE state (browser keeps retrying on
  // its own); only 'failed' (or 'disconnected' that never recovers
  // within a grace period) should be treated as a real failure.
  // Reacting to 'disconnected' immediately used to tear down otherwise
  // healthy calls on brief network blips (e.g. a STUN binding timeout
  // while starting a screen share).
  pc.onconnectionstatechange = () => {
    // The state itself is logged by the ICE diagnostics.
    const rawState = pc.connectionState;

    if (rawState === 'disconnected') {
      if (hadConnected) {
        log.warn(`${label}: connection reported 'disconnected', attempting ICE restart`);
        attemptIceRestartWithRecovery(pc, label, onRequestRenegotiate, strandedOfferAgeMillis);
      } else {
        // A connection that never completed DTLS (ICE may pass — the peer
        // answers connectivity checks off its own offer's credentials — but
        // without our answer applied DTLS cannot) has nothing to restart.
        // Worse, restartIce() here mints a renegotiation offer that parks
        // signaling in 'have-local-offer', where an impolite host then
        // ignores the peer's fresh recovery offers as collisions. Recovery
        // of a never-connected link is that fresh offer, so just wait.
        log.warn(
          `${label}: connection reported 'disconnected' before ever connecting — ` +
            `waiting for a fresh offer instead of ICE restart`,
        );
      }
      onConnectionStateChange('reconnecting');
      // Idempotent: a repeated 'disconnected' event does not stack
      // additional grace timers.
      disconnectGraceTimer.arm(() => {
        if (
          pc.connectionState === 'disconnected' ||
          pc.connectionState === 'failed'
        ) {
          log.warn(`${label}: connection did not recover within grace period, reporting failed`);
          onGraceTimeout();
        }
      });
      return;
    }

    // Any other state (connected, connecting, failed, closed, new)
    // clears a pending grace timer — the transient disconnect either
    // recovered or turned into a definitive failure/close.
    disconnectGraceTimer.clear();

    const state = mapConnectionState(rawState);
    onConnectionStateChange(state);

    if (rawState === 'failed') {
      log.warn(`${label}: connection lost`);
    }

    // The candidate pair in use is logged by the ICE diagnostics.
    if (rawState === 'connected') {
      hadConnected = true;
      // Clean up any previous quality monitor before starting a new one
      // to prevent interval leaks on reconnect (disconnected → connected).
      stopQualityMonitor();
      stopQualityMonitor = startQualityMonitor(pc, label);
    }
  };

  // Handle data channels from the remote peer (client-side only).
  if (onDataChannel) {
    pc.ondatachannel = onDataChannel;
  }

  return {
    disconnectGraceTimer,
    stopQualityMonitor: () => {
      stopQualityMonitor();
      disconnectGraceTimer.clear();
      iceDiagnostics.stop();
    },
    noteRemoteCandidates: iceDiagnostics.noteRemoteCandidates,
  };
}
