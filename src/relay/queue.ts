// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import { readIfExists, writePrivateFile } from '../config/files.js';
import type { QueueLimits } from './settings.js';

interface Entry {
  readonly seq: number;
  readonly receivedAt: number;
  readonly digest: string;
  readonly bytes: number;
}

export interface QueuedItem {
  readonly seq: number;
  readonly received_at: string;
  readonly notification: unknown;
}

export interface QueuePage {
  /** Everything up to this number is gone: acknowledged, too old, or pushed out. */
  readonly floor: number;
  /** Number of the newest item ever stored. */
  readonly head: number;
  readonly items: readonly QueuedItem[];
  readonly more: boolean;
}

const FLOOR_FILE = 'floor.json';
const ITEM_FILE = /^(\d{12})-(\d{1,15})-([0-9a-f]{32})\.json$/;
/** Upper bound of one answer. */
const MAX_PAGE_BYTES = 4 * 1024 * 1024;

/**
 * Numbered items, one file each, so that a restart loses nothing that was
 * accepted. `floor` only grows and is written before files are removed: a
 * reader whose position is below it knows that it missed something.
 *
 * Calls must not overlap; `Mailbox` puts them in a row.
 */
export class Queue {
  private entries: Entry[] = [];
  private floor = 0;
  private bytes = 0;

  constructor(
    private readonly directory: string,
    private readonly limits: QueueLimits,
  ) {}

  get waiting(): number {
    return this.entries.length;
  }

  private get head(): number {
    return this.entries.at(-1)?.seq ?? this.floor;
  }

  async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const floor = await readIfExists(join(this.directory, FLOOR_FILE));
    this.floor = floor === null ? 0 : z.number().int().min(0).parse(JSON.parse(floor));
    const entries: Entry[] = [];
    for (const name of await readdir(this.directory)) {
      const [, seq, receivedAt, digest] = ITEM_FILE.exec(name) ?? [];
      const isWaiting = digest !== undefined && Number(seq) > this.floor;
      if (isWaiting) {
        const { size } = await stat(join(this.directory, name));
        entries.push({ seq: Number(seq), receivedAt: Number(receivedAt), digest, bytes: size });
      } else if (name !== FLOOR_FILE) {
        // Left behind by a crash: half written, or already below the floor.
        await rm(join(this.directory, name), { force: true });
      }
    }
    this.entries = entries.sort((a, b) => a.seq - b.seq);
    this.bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  }

  /** Stores an item. One that is still waiting is not stored twice. */
  async append(notification: unknown, digest: string, now: number): Promise<boolean> {
    if (this.entries.some((entry) => entry.digest === digest)) return false;
    const content = JSON.stringify(notification);
    const bytes = Buffer.byteLength(content);
    await this.makeRoom(bytes);
    const entry: Entry = { seq: this.head + 1, receivedAt: now, digest, bytes };
    await writePrivateFile(this.pathOf(entry), content);
    this.entries.push(entry);
    this.bytes += bytes;
    return true;
  }

  async read(after: number, limit: number): Promise<QueuePage> {
    const candidates = this.entries.filter((entry) => entry.seq > after);
    const items: QueuedItem[] = [];
    let bytes = 0;
    for (const entry of candidates.slice(0, limit)) {
      bytes += entry.bytes;
      if (items.length > 0 && bytes > MAX_PAGE_BYTES) break;
      items.push({
        seq: entry.seq,
        received_at: new Date(entry.receivedAt).toISOString(),
        notification: JSON.parse(await readFile(this.pathOf(entry), 'utf-8')) as unknown,
      });
    }
    return { floor: this.floor, head: this.head, items, more: items.length < candidates.length };
  }

  /** Removes everything up to and including `through`. */
  async removeThrough(through: number): Promise<void> {
    const gone = this.entries.filter((entry) => entry.seq <= through);
    const last = gone.at(-1);
    if (!last) return;
    await writePrivateFile(join(this.directory, FLOOR_FILE), JSON.stringify(last.seq));
    this.floor = last.seq;
    this.entries = this.entries.slice(gone.length);
    for (const entry of gone) {
      this.bytes -= entry.bytes;
      await rm(this.pathOf(entry), { force: true });
    }
  }

  async expire(now: number): Promise<void> {
    const last = this.entries.filter((entry) => entry.receivedAt < now - this.limits.maxAgeMs).at(-1);
    if (last) await this.removeThrough(last.seq);
  }

  /** The oldest items leave first: the reader sees it at the floor and catches up. */
  private async makeRoom(bytes: number): Promise<void> {
    let count = this.entries.length + 1;
    let total = this.bytes + bytes;
    let through = 0;
    for (const entry of this.entries) {
      if (count <= this.limits.maxItems && total <= this.limits.maxBytes) break;
      count -= 1;
      total -= entry.bytes;
      through = entry.seq;
    }
    if (through > 0) await this.removeThrough(through);
  }

  private pathOf(entry: Entry): string {
    return join(this.directory, `${String(entry.seq).padStart(12, '0')}-${entry.receivedAt}-${entry.digest}.json`);
  }
}
