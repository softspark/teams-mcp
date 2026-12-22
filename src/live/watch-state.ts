// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import { createPrivateFile, readIfExists, writePrivateFile } from '../config/files.js';
import { TeamsMcpError } from '../errors/index.js';

const Time = z.iso.datetime({ offset: true });

const WatchStateSchema = z.strictObject({
  subscription: z.strictObject({ id: z.string(), expires_at: Time, certificate_id: z.string() }).optional(),
  /** Its last notifications may still be on their way. */
  previous_id: z.string().optional(),
  /** Storage of the relay that knows the subscription. */
  registered_epoch: z.string().optional(),
  /** Start of the time without a gap. A mark from before it missed something. */
  covered_since: Time.optional(),
  /** Until then Microsoft delivers even if nobody renews. */
  authorized_until: Time.optional(),
  renewed_at: Time.optional(),
  /** Why the last attempt failed. */
  problem: z.string().optional(),
});
export type WatchState = z.infer<typeof WatchStateSchema>;

const LockSchema = z.object({ pid: z.number(), beat: z.number() });
/** A holder that has not been heard of for this long is gone, whatever its process id says. */
const LOCK_STALE_MS = 180_000;

/** Written by `teams-mcp watch` only; everybody else reads. */
export class WatchStore {
  private readonly path: string;
  private readonly lockPath: string;

  constructor(directory: string, profileName: string) {
    this.path = join(directory, `${profileName}.json`);
    this.lockPath = join(directory, `${profileName}.lock`);
  }

  async load(): Promise<WatchState> {
    const text = await readIfExists(this.path);
    if (text === null) return {};
    try {
      return WatchStateSchema.parse(JSON.parse(text));
    } catch {
      // Everything in it can be found out again; what is unknown counts as a gap.
      return {};
    }
  }

  async save(state: WatchState): Promise<void> {
    await writePrivateFile(this.path, `${JSON.stringify(state, null, 2)}\n`);
  }

  async remove(): Promise<void> {
    await rm(this.path, { force: true });
    await rm(this.lockPath, { force: true });
  }

  /** Two watchers would take the subscription away from each other. */
  async lock(now: number): Promise<void> {
    const content = JSON.stringify({ pid: process.pid, beat: now });
    if (await createPrivateFile(this.lockPath, content)) return;
    const holder = parseLock(await readIfExists(this.lockPath));
    const isHeld = holder !== null && holder.pid !== process.pid && now - holder.beat < LOCK_STALE_MS && isRunning(holder.pid);
    if (isHeld) throw new TeamsMcpError('WATCH_BUSY', 'Another "teams-mcp watch" already takes care of this profile.');
    await writePrivateFile(this.lockPath, content);
  }

  async unlock(): Promise<void> {
    await rm(this.lockPath, { force: true });
  }
}

/** True while Microsoft delivers to the relay. */
export function isLive(state: WatchState, now: number): boolean {
  return (
    state.subscription !== undefined &&
    now < Date.parse(state.subscription.expires_at) &&
    now < Date.parse(state.authorized_until ?? '')
  );
}

function parseLock(text: string | null): z.infer<typeof LockSchema> | null {
  try {
    return LockSchema.parse(JSON.parse(text ?? ''));
  } catch {
    return null;
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it runs, but belongs to somebody else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
