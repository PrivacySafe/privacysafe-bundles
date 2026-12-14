/*
  Copyright (C) 2026 3NSoft Inc.

  This program is free software: you can redistribute it and/or modify it under
  the terms of the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful, but
  WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
  See the GNU General Public License for more details.

  You should have received a copy of the GNU General Public License along with
  this program. If not, see <http://www.gnu.org/licenses/>.
*/

/**
 * What a participant's connection is doing right now, as steps a person can
 * follow.
 *
 * A call is set up over ASMail, where one message takes 7-20s each way, so a
 * perfectly healthy connection spends half a minute or more between "calling"
 * and video - and with a lost message, minutes. The window used to cover all of
 * that with one unchanging line of text, which reads exactly like a hang.
 *
 * Everything shown comes from events that really happened (a signal sent or
 * received, connectivity checks, a retry being scheduled) - never from a timer
 * pretending to be progress. When nothing has happened for longer than a step
 * normally takes, the view says so, and says what comes next.
 *
 * Pure: no timers, no store, no Vue - the clock is an argument. The store keeps
 * a PeerSetupProgress per participant and feeds it through applySetupEvent().
 */

import type { ConnectionStatus } from '../types/peer.types';
import type { IceProgressEvent } from '../services/ice-diagnostics';

/**
 * Whose connection a participant's progress describes:
 *  - 'host-to-client': this window hosts the call, the participant was invited
 *  - 'client-to-host': this window joined the call, the participant is its host
 *
 * A client has no connection to the other clients (the call is a star), so for
 * them there are no steps to show - only the status the host relays.
 */
export type SetupRole = 'host-to-client' | 'client-to-host';

export type SetupEvent =
  | { kind: 'invite-sent' }
  /** Confirmed by the platform: the invitation is on the peer's mail server. */
  | { kind: 'invite-delivered' }
  /** The peer accepted the call (its notice ahead of the SDP offer). */
  | { kind: 'answered' }
  /** Client: our SDP offer went out. */
  | { kind: 'offer-sent' }
  /** Host: the peer's SDP offer arrived. */
  | { kind: 'offer-received' }
  /** Host: our SDP answer went out. */
  | { kind: 'answer-sent' }
  /** Client: the host's SDP answer arrived. */
  | { kind: 'answer-received' }
  | { kind: 'retry-scheduled'; attempt: number; of: number; inMs: number }
  | { kind: 'retries-exhausted' }
  /** Client, group call: a fresh connection attempt is scheduled. */
  | { kind: 'reconnect-cycle'; attempt: number; inMs: number }
  | { kind: 'ice-checks'; total: number; succeeded: number; failed: number }
  | { kind: 'route'; relayed: boolean }
  | { kind: 'ice-failed' }
  /**
   * The participant's ConnectionStatus changed. This is also how a declined
   * call, an undelivered invitation and a timeout reach the journal.
   */
  | { kind: 'status'; status: ConnectionStatus }
  | { kind: 'media' };

/**
 * The part of the ICE diagnostics a person can make use of: how many paths are
 * being tried, which kind won, and that none did. Candidate gathering and the
 * TURN servers' errors stay in the log file - they explain a failure to a
 * developer, not a wait to a user.
 */
export function setupEventOfIceProgress(e: IceProgressEvent): SetupEvent | undefined {
  switch (e.kind) {
    case 'checks':
      return {
        kind: 'ice-checks',
        total: e.summary.pairs.total,
        succeeded: e.summary.pairs.succeeded,
        failed: e.summary.pairs.failed,
      };
    case 'selected':
      return { kind: 'route', relayed: e.relayed };
    case 'failed':
      return { kind: 'ice-failed' };
    default:
      return undefined;
  }
}

export interface SetupLogEntry {
  at: number;
  event: SetupEvent;
}

export type SetupStepId =
  | 'invite' | 'answer' | 'negotiate'
  | 'request' | 'reply'
  | 'route' | 'media';

export interface PeerSetupProgress {
  /** The step currently being worked on; `null` once the link is up and has media. */
  activeId: SetupStepId | null;
  /** When `activeId` became the active step. */
  stepSince: number;
  /** When something last actually happened on this connection. */
  lastActivityAt: number;
  delivered: boolean;
  answered: boolean;
  offerSent: boolean;
  negotiated: boolean;
  connected: boolean;
  hasMedia: boolean;
  /** The next thing a timer will do, when one is known. */
  next?: { at: number; attempt?: number; of?: number };
  checks?: { total: number; succeeded: number; failed: number };
  route?: 'direct' | 'relay';
  /** Number of the fresh connection attempt under way; 0 when there is none. */
  reconnectAttempt: number;
  reconnectingSince?: number;
  lastLoggedStatus?: ConnectionStatus;
  log: SetupLogEntry[];
}

export interface SetupContext {
  /** `null` for a participant this window has no connection of its own to. */
  role: SetupRole | null;
  status: ConnectionStatus;
  hasStream: boolean;
}

/** Enough to read back a whole troubled call; bounded so a long one stays small. */
export const SETUP_LOG_LIMIT = 100;

export const HOST_TO_CLIENT_STEPS: readonly SetupStepId[] = [
  'invite', 'answer', 'negotiate', 'route', 'media',
];

export const CLIENT_TO_HOST_STEPS: readonly SetupStepId[] = [
  'request', 'reply', 'route', 'media',
];

/**
 * How long each step normally takes, after which the view says "longer than
 * usual". Sized by what the step consists of:
 *  - invite: one confirmed ASMail delivery
 *  - answer: a person picking up - no norm; NO_ANSWER_TIMEOUT_MS bounds it
 *  - negotiate / reply: the peer's window opening plus one or two ASMail legs
 *  - request: one ASMail send
 *  - route: the answer's ASMail leg plus connectivity checks
 *  - media: first frames over a link that is already up
 */
export const STEP_TYPICAL_MS: Readonly<Record<SetupStepId, number>> = {
  invite: 20_000,
  answer: Number.POSITIVE_INFINITY,
  negotiate: 45_000,
  request: 30_000,
  reply: 45_000,
  route: 45_000,
  media: 15_000,
};

/** Statuses a peer can only be in after it has answered the call. */
const STATUSES_PAST_ANSWER: ReadonlySet<ConnectionStatus> = new Set([
  'initializing', 'connecting', 'establishing', 'connected', 'reconnecting',
]);

export function emptySetupProgress(now: number): PeerSetupProgress {
  return {
    activeId: null,
    stepSince: now,
    lastActivityAt: now,
    delivered: false,
    answered: false,
    offerSent: false,
    negotiated: false,
    connected: false,
    hasMedia: false,
    reconnectAttempt: 0,
    log: [],
  };
}

export function stepsFor(role: SetupRole): readonly SetupStepId[] {
  return (role === 'host-to-client') ? HOST_TO_CLIENT_STEPS : CLIENT_TO_HOST_STEPS;
}

/**
 * The first step not yet done. Every "done" also follows from any later
 * milestone, so a lost notification (a delivery confirmation that never came,
 * an answer notice overtaken by the offer) cannot leave an early step stuck
 * while later ones are plainly behind us.
 */
export function activeStepOf(p: PeerSetupProgress, ctx: SetupContext): SetupStepId | null {
  if (!ctx.role) {
    return null;
  }
  const connected = p.connected || (ctx.status === 'connected');
  if (ctx.role === 'host-to-client') {
    const answered = p.answered || p.negotiated || connected || ctx.hasStream
      || STATUSES_PAST_ANSWER.has(ctx.status);
    if (!(p.delivered || answered)) { return 'invite'; }
    if (!answered) { return 'answer'; }
    if (!(p.negotiated || connected)) { return 'negotiate'; }
    return connected ? 'media' : 'route';
  }
  if (!(p.offerSent || p.negotiated || connected)) { return 'request'; }
  if (!(p.negotiated || connected)) { return 'reply'; }
  return connected ? 'media' : 'route';
}

/**
 * Re-reads which step is active after anything that could have moved it, and
 * restarts the step clock when it did.
 */
export function syncSetupStep(p: PeerSetupProgress, ctx: SetupContext, now: number): void {
  const activeId = activeStepOf(p, ctx);
  if (activeId !== p.activeId) {
    p.activeId = activeId;
    p.stepSince = now;
  }
}

function sameChecks(
  a: PeerSetupProgress['checks'], b: NonNullable<PeerSetupProgress['checks']>,
): boolean {
  return !!a && (a.total === b.total) && (a.succeeded === b.succeeded) && (a.failed === b.failed);
}

/**
 * Folds one event into a participant's progress. Mutates `p` (a reactive object
 * in the store).
 *
 * `lastActivityAt` moves only on events that are news from the connection
 * itself. A retry being scheduled, or a status this window arrived at by
 * waiting ('no-answer', 'timeout'), is the opposite of activity - counting it
 * would reset the very "nothing heard for N seconds" clock it is evidence for.
 */
export function applySetupEvent(
  p: PeerSetupProgress, ctx: SetupContext, event: SetupEvent, now: number,
): void {
  let isActivity = true;
  let isLogged = true;

  switch (event.kind) {
    case 'invite-delivered':
      p.delivered = true;
      break;
    case 'answered':
    case 'offer-received':
      p.answered = true;
      break;
    case 'offer-sent':
      p.offerSent = true;
      break;
    case 'answer-sent':
      p.negotiated = true;
      break;
    case 'answer-received':
      p.negotiated = true;
      p.next = undefined;
      break;
    case 'retry-scheduled':
      p.next = { at: now + event.inMs, attempt: event.attempt, of: event.of };
      isActivity = false;
      break;
    case 'retries-exhausted':
      p.next = undefined;
      isActivity = false;
      break;
    case 'reconnect-cycle':
      // A fresh peer connection starts from the first step again.
      p.reconnectAttempt = event.attempt;
      p.offerSent = false;
      p.negotiated = false;
      p.connected = false;
      p.checks = undefined;
      p.route = undefined;
      p.next = { at: now + event.inMs, attempt: event.attempt };
      isActivity = false;
      break;
    case 'ice-checks': {
      const checks = { total: event.total, succeeded: event.succeeded, failed: event.failed };
      // A snapshot arrives every few seconds whether or not anything moved.
      if (sameChecks(p.checks, checks)) {
        isActivity = false;
        isLogged = false;
      }
      p.checks = checks;
      break;
    }
    case 'route':
      p.route = event.relayed ? 'relay' : 'direct';
      break;
    case 'status':
      if (event.status === p.lastLoggedStatus) {
        isLogged = false;
      }
      p.lastLoggedStatus = event.status;
      if (event.status === 'connected') {
        p.connected = true;
        p.reconnectAttempt = 0;
        p.reconnectingSince = undefined;
        p.next = undefined;
      } else {
        p.connected = false;
        isActivity = false;
        if (event.status === 'reconnecting') {
          p.reconnectingSince ??= now;
        }
      }
      break;
    case 'media':
      if (p.hasMedia) {
        isLogged = false;
      }
      p.hasMedia = true;
      break;
    case 'invite-sent':
    case 'ice-failed':
      break;
  }

  if (isActivity) {
    p.lastActivityAt = now;
  }
  if (isLogged) {
    p.log.push({ at: now, event });
    if (p.log.length > SETUP_LOG_LIMIT) {
      p.log.splice(0, p.log.length - SETUP_LOG_LIMIT);
    }
  }
  syncSetupStep(p, ctx, now);
}

export interface SetupStepView {
  id: SetupStepId;
  state: 'done' | 'active' | 'pending';
}

export interface SetupView {
  steps: SetupStepView[];
  activeId: SetupStepId;
  /** Time spent in the active step. */
  elapsedMs: number;
  /** Time since anything last happened on this connection. */
  quietMs: number;
  /** The active step has run past what it normally takes. */
  overdue: boolean;
  /** The next retry, when one is scheduled and still ahead. */
  next?: { inMs: number; attempt?: number; of?: number };
  checks?: { total: number; succeeded: number; failed: number };
  /** Number of the fresh connection attempt under way; 0 when there is none. */
  reconnectAttempt: number;
}

/**
 * The steps of a connection still being set up, or `undefined` when there is
 * nothing to show: no connection of this window's own, or all of it done.
 */
export function deriveSetupView(
  p: PeerSetupProgress, ctx: SetupContext, now: number,
): SetupView | undefined {
  const activeId = activeStepOf(p, ctx);
  if (!ctx.role || !activeId) {
    return undefined;
  }
  const ids = stepsFor(ctx.role);
  const activeIndex = ids.indexOf(activeId);
  const steps = ids.map((id, i): SetupStepView => ({
    id,
    state: (i < activeIndex) ? 'done' : ((i === activeIndex) ? 'active' : 'pending'),
  }));
  // The step clock is the store's; a view asked for between an event and the
  // sync that follows it must not report a negative or stale-step time.
  const since = (p.activeId === activeId) ? p.stepSince : now;
  const elapsedMs = Math.max(0, now - since);
  const nextInMs = p.next ? (p.next.at - now) : -1;
  return {
    steps,
    activeId,
    elapsedMs,
    quietMs: Math.max(0, now - p.lastActivityAt),
    overdue: elapsedMs > STEP_TYPICAL_MS[activeId],
    ...((p.next && (nextInMs > 0))
      ? { next: { inMs: nextInMs, attempt: p.next.attempt, of: p.next.of } }
      : {}),
    ...(((activeId === 'route') && p.checks && (p.checks.total > 0)) ? { checks: p.checks } : {}),
    reconnectAttempt: p.reconnectAttempt,
  };
}

/** `m:ss` for the clocks on a tile; minutes are not capped at an hour. */
export function formatClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
