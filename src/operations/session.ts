// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { Identity } from '../auth/authenticator.js';
import type { Profile } from '../config/schema.js';
import type { Clock } from '../graph/rate-limiter.js';
import type { SubscriptionsApi } from '../graph/subscriptions-api.js';
import type { TeamsApi } from '../graph/teams-api.js';
import type { RelayClient } from '../live/relay-client.js';
import type { SecretStore } from '../live/secrets.js';
import type { WatchStore } from '../live/watch-state.js';
import type { PollGuard } from '../state/poll-guard.js';
import type { SendLedger } from '../state/send-ledger.js';

/** The way to live messages, for a profile with a relay. */
export interface LiveLink {
  readonly url: string;
  readonly mailbox: string;
  readonly relay: RelayClient;
  readonly secrets: SecretStore;
  readonly watch: WatchStore;
  readonly subscriptions: SubscriptionsApi;
}

/** Everything one call works with. All of it belongs to ONE profile, except the shared ledger. */
export interface Session {
  readonly profile: Profile;
  readonly identity: Identity;
  readonly api: TeamsApi;
  readonly ledger: SendLedger;
  readonly polls: PollGuard;
  readonly clock: Clock;
  /** Null without a relay. */
  readonly live: LiveLink | null;
}
