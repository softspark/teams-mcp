// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { isTeamsMcpError } from '../errors/index.js';
import type { RelayStatus } from '../live/relay-client.js';
import { isLive } from '../live/watch-state.js';
import type { LiveLink } from './session.js';

export interface LiveStatus {
  /** `off`: no relay. `not_started`: a relay, but no subscription yet. `interrupted`: Microsoft no longer delivers. */
  readonly state: 'off' | 'not_started' | 'live' | 'interrupted';
  /** Messages since then arrive without a gap. */
  readonly since?: string;
  /** Delivery ends here unless `teams-mcp watch` renews it. */
  readonly until?: string;
  readonly problem?: string;
}

/** What the watcher last wrote down. Asks nobody, so it is always quick. */
export async function liveStatus(live: LiveLink | null, now: number): Promise<LiveStatus> {
  if (!live) return { state: 'off' };
  const watch = await live.watch.load();
  const problem = watch.problem === undefined ? {} : { problem: watch.problem };
  if (!watch.subscription) return { state: 'not_started', ...problem };
  const isDelivering = isLive(watch, now);
  return {
    state: isDelivering ? 'live' : 'interrupted',
    ...(isDelivering && watch.covered_since ? { since: watch.covered_since } : {}),
    ...(watch.authorized_until ? { until: watch.authorized_until } : {}),
    ...problem,
  };
}

/** What a refusal at the relay means, for the reasons the user can do something about. */
const HINTS: Readonly<Record<string, string>> = {
  token_missing:
    'Microsoft sends no validation token. An administrator sets "Assignment required" to No for the enterprise application.',
  token_invalid: 'Requests came whose token is not from Microsoft or not for this application. Compare tenant and client id at the relay.',
  client_state: 'Requests came with a wrong client state. A few are strangers; if nothing arrives, compare the entry with "teams-mcp relay show".',
  tenant: 'Requests came for another organization. Compare the tenant id at the relay.',
};

/** Asks the relay as well, and says in plain words what to do. */
export async function checkRelay(
  profileName: string,
  live: LiveLink,
  status: LiveStatus,
): Promise<{ ok: boolean; lines: readonly string[] }> {
  const lines = [`live messages: ${status.state}${status.since ? ` since ${status.since}` : ''}`];
  if (status.problem) lines.push(`  last problem: ${status.problem}`);
  if (status.state !== 'live') lines.push(`  Keep this running: teams-mcp watch --profile ${profileName}`);
  let relay: RelayStatus;
  try {
    relay = await live.relay.status();
  } catch (error) {
    if (!isTeamsMcpError(error)) throw error;
    return { ok: false, lines: [...lines, `  relay: ${error.code}: ${error.message}`] };
  }
  lines.push(`  relay: works, ${relay.waiting.messages} notifications waiting`);
  for (const [reason, hint] of Object.entries(HINTS)) {
    const count = relay.refused[reason] ?? 0;
    if (count > 0) lines.push(`  relay refused ${count} requests: ${hint}`);
  }
  return { ok: status.state === 'live' && relay.refused['token_missing'] === undefined, lines };
}
