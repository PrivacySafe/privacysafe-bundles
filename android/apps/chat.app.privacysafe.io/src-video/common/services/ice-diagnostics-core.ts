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
 * The pure half of the ICE diagnostics (see ice-diagnostics.ts): counting,
 * parsing and formatting, with no timers, no peer connection and no imports,
 * so that unit-tests/ice-diagnostics.test.ts can load it under plain Deno.
 *
 * What these lines are for: a call that never connects used to leave nothing
 * in the log file but "connecting ... failed" (GrapheneOS, 2026-11-30). Which
 * candidates were gathered, which TURN server refused, what came from the peer
 * and which pairs were tried is what tells a hidden local network from a dead
 * relay from a peer that never answered.
 */

/**
 * An IP address with its host part hidden, for logs: enough to tell a private
 * network from a public one or a relay, not enough to locate the user - logs
 * get attached to bug reports and leave the device.
 */
export function maskIpForLog(addr: unknown): string {
  if ((typeof addr !== 'string') || !addr) {
    return 'unknown';
  }
  if (addr.endsWith('.local')) {
    return 'mdns';
  }
  const v4 = addr.split('.');
  if (v4.length === 4) {
    return `${v4[0]}.${v4[1]}.x.x`;
  }
  const v6 = addr.split(':');
  return (v6.length > 2) ? `${v6[0]}:${v6[1]}::x` : 'x';
}

export type CandidateKind = 'host' | 'srflx' | 'prflx' | 'relay';

export interface CandidateCounts {
  host: number;
  srflx: number;
  prflx: number;
  relay: number;
  udp: number;
  tcp: number;
  /** Host candidates whose address is an mDNS name: the local IP is hidden. */
  mdns: number;
}

export function emptyCandidateCounts(): CandidateCounts {
  return { host: 0, srflx: 0, prflx: 0, relay: 0, udp: 0, tcp: 0, mdns: 0 };
}

export interface CandidateInfo {
  type: CandidateKind | 'unknown';
  protocol: 'udp' | 'tcp' | 'unknown';
  address: string;
}

const KINDS: readonly string[] = ['host', 'srflx', 'prflx', 'relay'];

/**
 * Reads type, protocol and address from an SDP candidate line
 * (`candidate:<foundation> <component> <proto> <prio> <addr> <port> typ <type> ...`).
 * Returns null for the empty end-of-candidates line and for anything that is
 * not a candidate line at all - a peer's input, so it is parsed, never trusted.
 */
export function parseCandidateLine(line: unknown): CandidateInfo | null {
  if ((typeof line !== 'string') || !line.trim()) {
    return null;
  }
  const tokens = line.trim().replace(/^a=/, '').split(/\s+/);
  if (!tokens[0]?.startsWith('candidate:') || (tokens.length < 8)) {
    return null;
  }
  const proto = tokens[2].toLowerCase();
  const typIdx = tokens.indexOf('typ');
  const type = (typIdx >= 0) ? tokens[typIdx + 1] : undefined;
  return {
    type: (type && KINDS.includes(type)) ? type as CandidateKind : 'unknown',
    protocol: (proto === 'udp' || proto === 'tcp') ? proto : 'unknown',
    address: tokens[4],
  };
}

export function addToCounts(counts: CandidateCounts, c: CandidateInfo): void {
  if (c.type !== 'unknown') {
    counts[c.type] += 1;
  }
  if (c.protocol !== 'unknown') {
    counts[c.protocol] += 1;
  }
  if ((c.type === 'host') && c.address.endsWith('.local')) {
    counts.mdns += 1;
  }
}

/** Counts of a batch of candidates as the signalling carries them. */
export function countCandidateInits(list: readonly { candidate?: string }[]): CandidateCounts {
  const counts = emptyCandidateCounts();
  for (const item of list) {
    const info = parseCandidateLine(item?.candidate);
    if (info) {
      addToCounts(counts, info);
    }
  }
  return counts;
}

export function formatCounts(c: CandidateCounts): string {
  return `host=${c.host}${c.mdns ? `(mdns ${c.mdns})` : ''} srflx=${c.srflx} ` +
    `relay=${c.relay}${c.prflx ? ` prflx=${c.prflx}` : ''} (udp=${c.udp} tcp=${c.tcp})`;
}

export interface GatherError {
  url: string;
  code: number;
  text: string;
  count: number;
}

/**
 * `icecandidateerror` events, folded by (server url, error code).
 *
 * Chromium raises one per failed attempt per interface, so a single dead TURN
 * server is dozens of identical events; only the first of each kind is worth a
 * line of its own, the rest are a count in the gathering summary.
 */
export class GatherErrorAggregator {
  private readonly byKey = new Map<string, GatherError>();

  /** Returns true for the first error of its (url, code). */
  note(url: string, code: number, text: string): boolean {
    const key = `${url}|${code}`;
    const known = this.byKey.get(key);
    if (known) {
      known.count += 1;
      return false;
    }
    this.byKey.set(key, { url, code, text, count: 1 });
    return true;
  }

  list(): GatherError[] {
    return [...this.byKey.values()];
  }

  summary(): string {
    const all = this.list();
    return all.length
      ? all.map(e => `${e.url} -> ${e.code}${e.text ? ` ${e.text}` : ''} x${e.count}`).join('; ')
      : 'none';
  }

  clear(): void {
    this.byKey.clear();
  }
}

export type PairState = 'frozen' | 'waiting' | 'in-progress' | 'succeeded' | 'failed';

export interface PairCounts {
  total: number;
  frozen: number;
  waiting: number;
  'in-progress': number;
  succeeded: number;
  failed: number;
}

export interface PairLike {
  state?: string;
  requestsSent?: number;
  responsesReceived?: number;
}

export interface ChecksSummary {
  pairs: PairCounts;
  requestsSent: number;
  responsesReceived: number;
}

export function summarizePairs(pairs: readonly PairLike[]): ChecksSummary {
  const counts: PairCounts = {
    total: 0, frozen: 0, waiting: 0, 'in-progress': 0, succeeded: 0, failed: 0,
  };
  let requestsSent = 0;
  let responsesReceived = 0;
  for (const p of pairs) {
    counts.total += 1;
    if (p.state && (p.state in counts) && (p.state !== 'total')) {
      counts[p.state as PairState] += 1;
    }
    requestsSent += p.requestsSent ?? 0;
    responsesReceived += p.responsesReceived ?? 0;
  }
  return { pairs: counts, requestsSent, responsesReceived };
}

/**
 * Whether a connectivity-check snapshot says something the previous one did
 * not. Requests sent grow on every tick while checks run, so they alone are not
 * news; a pair changing state, a new pair or the first answers are.
 */
export function checksChanged(prev: ChecksSummary | undefined, next: ChecksSummary): boolean {
  if (!prev) {
    return next.pairs.total > 0;
  }
  const a = prev.pairs;
  const b = next.pairs;
  return (a.total !== b.total) || (a.waiting !== b.waiting) ||
    (a['in-progress'] !== b['in-progress']) || (a.succeeded !== b.succeeded) ||
    (a.failed !== b.failed) || (a.frozen !== b.frozen) ||
    (prev.responsesReceived !== next.responsesReceived);
}

export function formatChecks(s: ChecksSummary): string {
  const p = s.pairs;
  return `pairs ${p.total} (in-progress ${p['in-progress']}, waiting ${p.waiting}, ` +
    `frozen ${p.frozen}, succeeded ${p.succeeded}, failed ${p.failed}), ` +
    `requests ${s.requestsSent} / responses ${s.responsesReceived}`;
}

/** A candidate from getStats(), as much of it as the lines below need. */
export interface StatsCandidateLike {
  candidateType?: string;
  address?: string | null;
  ip?: string | null;
  port?: number;
  protocol?: string;
  relayProtocol?: string;
  url?: string;
}

export function describeStatsCandidate(c: StatsCandidateLike | undefined): string {
  if (!c) {
    return 'unknown';
  }
  const relay = c.relayProtocol ? ` via ${c.relayProtocol}` : '';
  return `${c.candidateType ?? '?'}/${c.protocol ?? '?'}${relay} ` +
    `${maskIpForLog(c.address ?? c.ip)}:${c.port ?? '?'}`;
}

export function describePair(
  pair: PairLike & { nominated?: boolean },
  local: StatsCandidateLike | undefined,
  remote: StatsCandidateLike | undefined,
): string {
  return `${describeStatsCandidate(local)} <-> ${describeStatsCandidate(remote)}: ` +
    `${pair.state ?? '?'}${pair.nominated ? ' nominated' : ''} ` +
    `req ${pair.requestsSent ?? 0} resp ${pair.responsesReceived ?? 0}`;
}
