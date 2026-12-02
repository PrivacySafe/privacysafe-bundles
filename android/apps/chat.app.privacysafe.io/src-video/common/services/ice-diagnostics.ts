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
 * ICE diagnostics of one peer connection: what was gathered, what the TURN
 * servers said, what came from the peer, which candidate pairs were tried and
 * how they ended.
 *
 * Through the logger, never the console: the call window's console goes with
 * the window, and on a phone nobody has it open. The GrapheneOS calls of
 * 2026-11-30 left "connecting ... failed" in the log file and nothing that said
 * why; every line here is there to answer that "why".
 *
 * Everything is also a structured IceProgressEvent, so that a "still
 * connecting, and here is what is being tried" indicator can later be driven by
 * real events instead of a timer. The log is simply the first subscriber.
 *
 * Listeners are added with addEventListener: shared-pc-setup.ts owns the on*
 * handler properties of the same pc, and must keep them.
 */

import { makeLogger } from '@shared/logger';
import {
  addToCounts,
  type CandidateCounts,
  checksChanged,
  type ChecksSummary,
  countCandidateInits,
  describePair,
  describeStatsCandidate,
  emptyCandidateCounts,
  formatChecks,
  formatCounts,
  GatherErrorAggregator,
  maskIpForLog,
  parseCandidateLine,
  type PairLike,
  type StatsCandidateLike,
  summarizePairs,
} from './ice-diagnostics-core';
import { describeIceCandidate } from './webrtc-utils';

const log = makeLogger('ICE');

/** How often connectivity checks are looked at while the link is not up. */
const CHECKS_PROBE_MS = 3000;
/** A checks line at least this often while nothing changes: "still trying". */
const CHECKS_HEARTBEAT_TICKS = 4;
/** Gathering not complete after this long gets a summary of what there is. */
const GATHERING_SLOW_MS = 10_000;
/** Bound on the pair dump: enough to see the pattern, not a page of it. */
const MAX_DUMPED_PAIRS = 12;

export type IceProgressEvent =
  | { kind: 'gathering'; state: RTCIceGatheringState; counts: CandidateCounts; elapsedMs: number }
  | { kind: 'gather-error'; url: string; code: number; text: string }
  | { kind: 'remote-candidates'; added: CandidateCounts; total: CandidateCounts }
  | { kind: 'checks'; summary: ChecksSummary }
  | {
    kind: 'selected'; local: string; remote: string;
    /** Either end of the pair in use is a TURN relay. */
    relayed: boolean;
  }
  | { kind: 'failed'; pairs: string[] };

export interface IceDiagnostics {
  /** Candidates received from the peer, as signalling carries them. */
  noteRemoteCandidates(list: readonly RTCIceCandidateInit[]): void;
  stop(): void;
}

/**
 * One line for remote candidates that arrived with no peer connection to
 * attach them to yet (the host keeps them for the offer that is still on its way).
 */
export function logRemoteCandidates(label: string, list: readonly RTCIceCandidateInit[]): void {
  log.info(`${label}: remote candidates +${list.length} (no connection yet): ` +
    formatCounts(countCandidateInits(list)));
}

export function attachIceDiagnostics(
  pc: RTCPeerConnection,
  label: string,
  onEvent?: (e: IceProgressEvent) => void,
): IceDiagnostics {
  let stopped = false;
  let everConnected = false;
  let failureDumped = false;

  const emit = (e: IceProgressEvent): void => {
    if (!onEvent) {
      return;
    }
    try {
      onEvent(e);
    } catch {
      // A subscriber must not break the diagnostics, let alone the call.
    }
  };

  // --- Local gathering ------------------------------------------------------

  let localCounts = emptyCandidateCounts();
  const gatherErrors = new GatherErrorAggregator();
  let gatheringStartedAt = Date.now();
  let slowTimer: ReturnType<typeof setTimeout> | undefined;

  const gatheringLine = (what: string): string => (
    `${label}: gathering ${what} in ${Date.now() - gatheringStartedAt}ms: ` +
      `${formatCounts(localCounts)}; server errors: ${gatherErrors.summary()}`
  );

  const onCandidate = (event: RTCPeerConnectionIceEvent): void => {
    if (event.candidate) {
      log.debug(`${label}: local candidate ${describeIceCandidate(event.candidate)}`);
      const info = parseCandidateLine(event.candidate.candidate);
      if (info) {
        addToCounts(localCounts, info);
      }
    }
  };

  const onGatheringState = (): void => {
    const state = pc.iceGatheringState;
    if (state === 'gathering') {
      // A new round (first gathering or an ICE restart): counts are per round.
      localCounts = emptyCandidateCounts();
      gatherErrors.clear();
      gatheringStartedAt = Date.now();
      clearTimeout(slowTimer);
      slowTimer = setTimeout(() => {
        if (!stopped && (pc.iceGatheringState === 'gathering')) {
          log.warn(gatheringLine('still running'));
        }
      }, GATHERING_SLOW_MS);
    } else if (state === 'complete') {
      clearTimeout(slowTimer);
      const line = gatheringLine('complete');
      if ((localCounts.srflx + localCounts.relay) === 0) {
        // Host candidates only: nothing that reaches outside this network.
        log.warn(`${line} - no STUN/TURN candidate, only a peer on the same network can connect`);
      } else {
        log.info(line);
      }
    }
    emit({ kind: 'gathering', state, counts: { ...localCounts }, elapsedMs: Date.now() - gatheringStartedAt });
  };

  const onCandidateError = (event: Event): void => {
    const e = event as RTCPeerConnectionIceErrorEvent;
    const url = e.url ?? '?';
    const code = e.errorCode ?? 0;
    const text = e.errorText ?? '';
    if (gatherErrors.note(url, code, text)) {
      log.warn(`${label}: ICE server error ${code} ${text} from ${url} ` +
        `(local ${maskIpForLog(e.address)}:${e.port ?? '?'}); repeats are counted in the gathering summary`);
    }
    emit({ kind: 'gather-error', url, code, text });
  };

  // --- Remote candidates ------------------------------------------------------

  const remoteTotal = emptyCandidateCounts();

  const noteRemoteCandidates = (list: readonly RTCIceCandidateInit[]): void => {
    if (stopped || !list.length) {
      return;
    }
    const added = countCandidateInits(list);
    for (const item of list) {
      const info = parseCandidateLine(item?.candidate);
      if (info) {
        addToCounts(remoteTotal, info);
      }
    }
    log.info(`${label}: remote candidates +${list.length}: ${formatCounts(added)}; ` +
      `all from peer so far: ${formatCounts(remoteTotal)}`);
    emit({ kind: 'remote-candidates', added, total: { ...remoteTotal } });
  };

  // --- Connectivity checks ------------------------------------------------------

  let lastChecks: ChecksSummary | undefined;
  let ticksSinceLine = 0;
  let lastPairs: string[] = [];

  const readPairs = async (): Promise<{
    summary: ChecksSummary; lines: string[]; selected?: string[]; relayed?: boolean;
  }> => {
    const stats = await pc.getStats();
    const pairs: (PairLike & { nominated?: boolean; localCandidateId?: string; remoteCandidateId?: string })[] = [];
    let selectedId: string | undefined;
    stats.forEach(r => {
      if (r.type === 'candidate-pair') {
        pairs.push(r);
      } else if ((r.type === 'transport') && r.selectedCandidatePairId) {
        selectedId = r.selectedCandidatePairId;
      }
    });
    const cand = (id?: string): StatsCandidateLike | undefined => (id ? stats.get(id) : undefined);
    const lines = pairs.map(p => describePair(p, cand(p.localCandidateId), cand(p.remoteCandidateId)));
    let selected: string[] | undefined;
    let relayed: boolean | undefined;
    const sel = selectedId
      ? stats.get(selectedId)
      : pairs.find(p => (p.state === 'succeeded') && p.nominated);
    if (sel) {
      selected = [
        describeStatsCandidate(cand(sel.localCandidateId)),
        describeStatsCandidate(cand(sel.remoteCandidateId)),
      ];
      relayed = (cand(sel.localCandidateId)?.candidateType === 'relay')
        || (cand(sel.remoteCandidateId)?.candidateType === 'relay');
    }
    return { summary: summarizePairs(pairs), lines, selected, relayed };
  };

  const dumpPairs = (why: string, lines: string[]): void => {
    if (failureDumped) {
      return;
    }
    failureDumped = true;
    if (!lines.length) {
      log.warn(`${label}: ${why}; not a single candidate pair was formed ` +
        `(no usable candidates on one of the sides)`);
    } else {
      const shown = lines.slice(0, MAX_DUMPED_PAIRS);
      log.warn(`${label}: ${why}; candidate pairs (${lines.length}):\n  ` + shown.join('\n  ') +
        ((lines.length > shown.length) ? `\n  ... ${lines.length - shown.length} more` : ''));
    }
    emit({ kind: 'failed', pairs: lines });
  };

  const probe = setInterval(() => {
    const ice = pc.iceConnectionState;
    if (stopped || !pc.remoteDescription || !((ice === 'new') || (ice === 'checking') || (ice === 'disconnected'))) {
      return;
    }
    readPairs().then(({ summary, lines }) => {
      if (stopped) {
        return;
      }
      lastPairs = lines;
      ticksSinceLine += 1;
      if (checksChanged(lastChecks, summary) || (ticksSinceLine >= CHECKS_HEARTBEAT_TICKS)) {
        ticksSinceLine = 0;
        log.info(`${label}: ICE ${pc.iceConnectionState}, ${formatChecks(summary)}`);
      }
      lastChecks = summary;
      emit({ kind: 'checks', summary });
    }).catch(() => {
      // getStats on a closing pc; the next tick or stop() settles it.
    });
  }, CHECKS_PROBE_MS);

  // --- State changes ------------------------------------------------------

  const onIceState = (): void => {
    const state = pc.iceConnectionState;
    log.info(`${label}: ICE connection state ${state}`);
    if (state === 'checking' || state === 'new') {
      failureDumped = false;
    }
    if (state === 'failed') {
      readPairs()
        .then(({ lines }) => dumpPairs('ICE failed', lines))
        .catch(() => dumpPairs('ICE failed', lastPairs));
    }
  };

  const onConnState = (): void => {
    const state = pc.connectionState;
    log.info(`${label}: connection state ${state}`);
    if (state === 'connected') {
      everConnected = true;
      lastChecks = undefined;
      readPairs().then(({ summary, selected, relayed }) => {
        if (selected) {
          log.info(`${label}: connected via local ${selected[0]} <-> remote ${selected[1]} ` +
            `(${formatChecks(summary)})`);
          emit({ kind: 'selected', local: selected[0], remote: selected[1], relayed: !!relayed });
        } else {
          log.info(`${label}: connected, selected pair not reported yet (${formatChecks(summary)})`);
        }
      }).catch(() => {});
    }
  };

  pc.addEventListener('icecandidate', onCandidate);
  pc.addEventListener('icegatheringstatechange', onGatheringState);
  pc.addEventListener('icecandidateerror', onCandidateError);
  pc.addEventListener('iceconnectionstatechange', onIceState);
  pc.addEventListener('connectionstatechange', onConnState);

  return {
    noteRemoteCandidates,
    stop: () => {
      if (stopped) {
        return;
      }
      clearInterval(probe);
      clearTimeout(slowTimer);
      if (!everConnected) {
        // The call ended (or this pc was replaced) without the link ever coming
        // up: the last snapshot of the checks is the whole story of why.
        dumpPairs('closed without ever connecting', lastPairs);
      }
      stopped = true;
      pc.removeEventListener('icecandidate', onCandidate);
      pc.removeEventListener('icegatheringstatechange', onGatheringState);
      pc.removeEventListener('icecandidateerror', onCandidateError);
      pc.removeEventListener('iceconnectionstatechange', onIceState);
      pc.removeEventListener('connectionstatechange', onConnState);
    },
  };
}
