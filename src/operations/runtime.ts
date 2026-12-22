// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { Authenticator } from '../auth/authenticator.js';
import type { Paths } from '../config/paths.js';
import { resolvePaths } from '../config/paths.js';
import type { Profile } from '../config/schema.js';
import { ConfigStore, selectProfile } from '../config/store.js';
import { GraphClient } from '../graph/client.js';
import type { Clock } from '../graph/rate-limiter.js';
import { RateLimiter, systemClock } from '../graph/rate-limiter.js';
import { SubscriptionsApi } from '../graph/subscriptions-api.js';
import { TeamsApi } from '../graph/teams-api.js';
import { RelayClient } from '../live/relay-client.js';
import { SecretStore } from '../live/secrets.js';
import { WatchStore } from '../live/watch-state.js';
import { PollGuard } from '../state/poll-guard.js';
import { SendLedger } from '../state/send-ledger.js';
import type { LiveLink, Session } from './session.js';
import type { ProfileStatus } from './status.js';
import { profileStatus } from './status.js';

/** Replaced in tests only; none of it can be set by a user or a client. */
export interface RuntimeOptions {
  readonly paths?: Paths;
  readonly clock?: Clock;
  readonly graphOrigin?: string;
  readonly signInFetch?: typeof fetch;
  readonly relayFetch?: typeof fetch;
}

interface Connection {
  readonly settings: string;
  readonly authenticator: Authenticator;
  readonly api: TeamsApi;
  readonly live: LiveLink | null;
}

/** Opens sessions. Each profile has its own sign-in, its own limits and its own connection. */
export class Runtime {
  readonly paths: Paths;
  readonly config: ConfigStore;
  readonly clock: Clock;
  /** Shared by all profiles, so that a key used in one cannot send in another. */
  readonly ledger: SendLedger;
  private readonly connections = new Map<string, Connection>();

  constructor(private readonly options: RuntimeOptions = {}) {
    this.paths = options.paths ?? resolvePaths();
    this.config = new ConfigStore(this.paths.config);
    this.clock = options.clock ?? systemClock;
    this.ledger = new SendLedger(this.paths.sent);
  }

  async open(profileName: string | undefined): Promise<Session> {
    const profile = selectProfile(await this.config.load(), profileName);
    const { authenticator, api, live } = this.connect(profile);
    return {
      profile,
      identity: await authenticator.identity(),
      api,
      ledger: this.ledger,
      polls: new PollGuard(this.paths.polls),
      clock: this.clock,
      live,
    };
  }

  authenticator(profile: Profile): Authenticator {
    return this.connect(profile).authenticator;
  }

  live(profile: Profile): LiveLink | null {
    return this.connect(profile).live;
  }

  async status(): Promise<{ default_profile: string | null; profiles: ProfileStatus[] }> {
    const config = await this.config.load();
    const profiles = Object.keys(config.profiles).map((name) => selectProfile(config, name));
    return {
      default_profile: config.default_profile ?? null,
      profiles: await Promise.all(profiles.map((profile) => profileStatus(profile, this.authenticator(profile), this.live(profile), this.clock.now()))),
    };
  }

  /**
   * A profile that changed gets a new connection, so nothing of the old
   * organization stays in use. The settings below only choose what is shown:
   * they must not make the limiter forget that Microsoft asked for a pause.
   */
  private connect(profile: Profile): Connection {
    const { allowed_chats: _allowed, blocked_chats: _blocked, watch_days: _days, language: _language, ...connected } = profile;
    const settings = JSON.stringify(connected);
    const existing = this.connections.get(profile.name);
    if (existing?.settings === settings) return existing;
    const authenticator = new Authenticator(profile, {
      tokenDirectory: this.paths.tokens,
      now: () => this.clock.now(),
      ...(this.options.signInFetch ? { fetch: this.options.signInFetch } : {}),
    });
    const client = new GraphClient({
      tokens: authenticator,
      limiter: new RateLimiter(this.clock),
      clock: this.clock,
      ...(this.options.graphOrigin ? { origin: this.options.graphOrigin } : {}),
    });
    const live = this.linkLive(profile, new SubscriptionsApi(client));
    const connection = { settings, authenticator, api: new TeamsApi(client), live };
    this.connections.set(profile.name, connection);
    return connection;
  }

  private linkLive(profile: Profile, subscriptions: SubscriptionsApi): LiveLink | null {
    if (!profile.relay) return null;
    const secrets = new SecretStore(this.paths.relay, profile.name);
    const relay = new RelayClient({
      ...profile.relay,
      accessKey: async () => (await secrets.load()).access_key,
      ...(this.options.relayFetch ? { fetch: this.options.relayFetch } : {}),
    });
    return { ...profile.relay, relay, secrets, watch: new WatchStore(this.paths.watch, profile.name), subscriptions };
  }
}
