// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { TeamsMcpError } from '../errors/index.js';

/** Time source and sleep, replaced in tests. */
export interface Clock {
  now(): number;
  sleep(milliseconds: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
};

/** One limit that applies to a request: requests with the same key keep this distance. */
export interface Limit {
  readonly key: string;
  readonly intervalMs: number;
}

/**
 * Microsoft lists 1 request per second for most Teams calls and checks about
 * 83 % of it over a longer window, hence 1.2 seconds.
 */
const ONE_PER_SECOND = 1200;
/** A longer wait is handed back to the caller instead of holding the call open. */
export const MAX_WAIT_MS = 30_000;
/** 20 requests per second for one application in one organization, minus the same margin. */
const TWENTY_PER_SECOND = 60;

export const limits = {
  perUser: (kind: string): Limit => ({ key: `user:${kind}`, intervalMs: ONE_PER_SECOND }),
  perChat: (kind: string, id: string): Limit => ({ key: `chat:${kind}:${id}`, intervalMs: ONE_PER_SECOND }),
  perTenant: (kind: string): Limit => ({ key: `tenant:${kind}`, intervalMs: TWENTY_PER_SECOND }),
};

/** Hands out time slots per key. One instance per profile. */
export class RateLimiter {
  private readonly nextSlot = new Map<string, number>();

  constructor(private readonly clock: Clock) {}

  async acquire(wanted: readonly Limit[]): Promise<void> {
    const now = this.clock.now();
    const slot = Math.max(now, ...wanted.map((limit) => this.nextSlot.get(limit.key) ?? 0));
    if (slot - now > MAX_WAIT_MS) {
      throw new TeamsMcpError('THROTTLED', 'Microsoft asked to slow down. Try again later.', {
        retry_after_seconds: Math.ceil((slot - now) / 1000),
      });
    }
    for (const limit of wanted) this.nextSlot.set(limit.key, slot + limit.intervalMs);
    this.forgetPast(now);
    if (slot > now) await this.clock.sleep(slot - now);
  }

  /** After a 429 nothing with these keys leaves before the pause is over. */
  pause(wanted: readonly Limit[], milliseconds: number): void {
    const until = this.clock.now() + milliseconds;
    for (const limit of wanted) {
      this.nextSlot.set(limit.key, Math.max(until, this.nextSlot.get(limit.key) ?? 0));
    }
  }

  private forgetPast(now: number): void {
    if (this.nextSlot.size < 1000) return;
    for (const [key, slot] of this.nextSlot) if (slot <= now) this.nextSlot.delete(key);
  }
}
