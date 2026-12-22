// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { INetworkModule } from '@azure/msal-node';

import { Authenticator } from '../auth/authenticator.js';
import type { Paths } from '../config/paths.js';
import { resolvePaths } from '../config/paths.js';
import type { Profile } from '../config/schema.js';
import { ConfigStore, selectProfile } from '../config/store.js';
import { GraphClient } from '../graph/client.js';
import type { Clock } from '../graph/rate-limiter.js';
import { RateLimiter, systemClock } from '../graph/rate-limiter.js';
import { TeamsApi } from '../graph/teams-api.js';
import { PollGuard } from '../state/poll-guard.js';
import { SendLedger } from '../state/send-ledger.js';
import type { Session } from './session.js';
import type { ProfileStatus } from './status.js';
import { profileStatus } from './status.js';

/** Replaced in tests only; none of it can be set by a user or a client. */
export interface RuntimeOptions {
  readonly paths?: Paths;
  readonly clock?: Clock;
  readonly graphOrigin?: string;
  readonly signInNetwork?: INetworkModule;
}

interface Connection {
  readonly settings: string;
  readonly authenticator: Authenticator;
  readonly api: TeamsApi;
}

/** Opens sessions. Each profile has its own sign-in, its own limits and its own connection. */
export class Runtime {
  readonly paths: Paths;
  readonly config: ConfigStore;
  private readonly clock: Clock;
  private readonly connections = new Map<string, Connection>();

  constructor(private readonly options: RuntimeOptions = {}) {
    this.paths = options.paths ?? resolvePaths();
    this.config = new ConfigStore(this.paths.config);
    this.clock = options.clock ?? systemClock;
  }

  async open(profileName: string | undefined): Promise<Session> {
    const profile = selectProfile(await this.config.load(), profileName);
    const { authenticator, api } = this.connect(profile);
    return {
      profile,
      identity: await authenticator.identity(),
      api,
      ledger: new SendLedger(this.paths.sent),
      polls: new PollGuard(this.paths.polls),
      clock: this.clock,
    };
  }

  authenticator(profile: Profile): Authenticator {
    return this.connect(profile).authenticator;
  }

  async status(): Promise<{ default_profile: string | null; profiles: ProfileStatus[] }> {
    const config = await this.config.load();
    const profiles = Object.keys(config.profiles).map((name) => selectProfile(config, name));
    return {
      default_profile: config.default_profile ?? null,
      profiles: await Promise.all(profiles.map((profile) => profileStatus(profile, this.authenticator(profile)))),
    };
  }

  /** A changed profile gets a new connection, so nothing of the old organization stays in use. */
  private connect(profile: Profile): Connection {
    const settings = JSON.stringify(profile);
    const existing = this.connections.get(profile.name);
    if (existing?.settings === settings) return existing;
    const authenticator = new Authenticator(profile, {
      tokenDirectory: this.paths.tokens,
      ...(this.options.signInNetwork ? { network: this.options.signInNetwork } : {}),
    });
    const client = new GraphClient({
      tokens: authenticator,
      limiter: new RateLimiter(this.clock),
      clock: this.clock,
      ...(this.options.graphOrigin ? { origin: this.options.graphOrigin } : {}),
    });
    const connection = { settings, authenticator, api: new TeamsApi(client) };
    this.connections.set(profile.name, connection);
    return connection;
  }
}
