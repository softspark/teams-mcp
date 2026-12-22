// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { join } from 'node:path';

import { z } from 'zod';

import { readIfExists, writePrivateFile } from '../config/files.js';
import { TeamsMcpError } from '../errors/index.js';
import { sha256 } from './send-ledger.js';

const HOUR_MS = 3_600_000;
/** Microsoft allows polling once per day. One hour of slack keeps a daily job from slipping later and later. */
const POLL_INTERVAL_MS = 23 * HOUR_MS;
/** A run that broke off may be repeated from the same mark for a while, a few times. */
const RETRY_WINDOW_MS = HOUR_MS;
const MAX_RETRIES = 3;

const StateSchema = z.strictObject({
  started_at: z.number(),
  start_mark: z.string(),
  retries: z.number().int(),
});

/**
 * Keeps scheduled reading inside Microsoft's polling requirement: "If your app
 * polls to see whether a resource has changed, you can only do that once per
 * day." See kb/reference/microsoft-graph-facts.md.
 */
export class PollGuard {
  constructor(private readonly directory: string) {}

  /** Registers the start of a scheduled run, or refuses it. */
  async begin(profileName: string, mark: string | undefined, now: number): Promise<void> {
    const path = join(this.directory, `${profileName}.json`);
    const previous = parse(await readIfExists(path));
    const startMark = sha256(mark ?? '');
    const age = previous ? now - previous.started_at : Number.POSITIVE_INFINITY;
    if (previous && age < POLL_INTERVAL_MS) {
      const isRetry = previous.start_mark === startMark && age < RETRY_WINDOW_MS && previous.retries < MAX_RETRIES;
      if (!isRetry) throw tooEarly(previous.started_at + POLL_INTERVAL_MS, now);
      await this.save(path, { ...previous, retries: previous.retries + 1 });
      return;
    }
    await this.save(path, { started_at: now, start_mark: startMark, retries: 0 });
  }

  private async save(path: string, state: z.infer<typeof StateSchema>): Promise<void> {
    await writePrivateFile(path, `${JSON.stringify(state)}\n`);
  }
}

function tooEarly(next: number, now: number): TeamsMcpError {
  const nextRun = new Date(next).toISOString();
  return new TeamsMcpError(
    'POLLING_LIMIT',
    `Microsoft allows an application to poll Teams once per day. The next scheduled run is possible at ${nextRun}. ` +
      'A read the user asks for is not polling: use trigger "user" for it.',
    { next_run_at: nextRun, retry_after_seconds: Math.ceil((next - now) / 1000) },
  );
}

function parse(text: string | null): z.infer<typeof StateSchema> | null {
  if (text === null) return null;
  try {
    return StateSchema.parse(JSON.parse(text));
  } catch {
    throw new TeamsMcpError('STATE_CORRUPT', 'The record of scheduled runs cannot be read. Delete it to start again.');
  }
}
