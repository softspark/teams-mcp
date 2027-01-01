// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { z } from 'zod';

import { readIfExists, writePrivateFile } from '../config/files.js';
import type { QueuePage } from './queue.js';
import { Queue } from './queue.js';
import type { Mailbox, QueueLimits } from './settings.js';

export const QUEUE_NAMES = ['messages', 'lifecycle'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

const StateSchema = z.strictObject({ epoch: z.uuid(), subscriptions: z.array(z.string()) });
type State = z.infer<typeof StateSchema>;

export interface NewItem {
  readonly digest: string;
  readonly notification: unknown;
}

/** What waits for one user: two queues and the subscriptions this mailbox expects. */
export class MailboxStore {
  private readonly directory: string;
  private readonly queues: Readonly<Record<QueueName, Queue>>;
  private state: State = { epoch: randomUUID(), subscriptions: [] };
  /** The end of the row of calls that touch files. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    readonly mailbox: Mailbox,
    dataDirectory: string,
    limits: QueueLimits,
  ) {
    this.directory = join(dataDirectory, mailbox.id);
    this.queues = {
      messages: new Queue(join(this.directory, 'messages'), limits),
      lifecycle: new Queue(join(this.directory, 'lifecycle'), limits),
    };
  }

  /** Changes when the storage was lost: positions of the time before mean nothing then. */
  get epoch(): string {
    return this.state.epoch;
  }

  get waiting(): Record<QueueName, number> {
    return { messages: this.queues.messages.waiting, lifecycle: this.queues.lifecycle.waiting };
  }

  get subscriptions(): readonly string[] {
    return this.state.subscriptions;
  }

  async load(): Promise<void> {
    for (const name of QUEUE_NAMES) await this.queues[name].load();
    const text = await readIfExists(this.statePath);
    if (text === null) await writePrivateFile(this.statePath, JSON.stringify(this.state));
    else this.state = StateSchema.parse(JSON.parse(text));
  }

  async expectSubscriptions(ids: readonly string[]): Promise<void> {
    await this.inRow(async () => {
      const state = { ...this.state, subscriptions: [...ids] };
      await writePrivateFile(this.statePath, JSON.stringify(state));
      this.state = state;
    });
  }

  async append(queue: QueueName, items: readonly NewItem[], now: number): Promise<number> {
    return this.inRow(async () => {
      let stored = 0;
      for (const item of items) if (await this.queues[queue].append(item.notification, item.digest, now)) stored += 1;
      return stored;
    });
  }

  /** A position of another epoch counts for nothing: reading starts at the beginning. */
  async read(queue: QueueName, position: { epoch?: string; after: number }, limit: number, now: number): Promise<QueuePage> {
    return this.inRow(async () => {
      await this.queues[queue].expire(now);
      return this.queues[queue].read(position.epoch === this.epoch ? position.after : 0, limit);
    });
  }

  async acknowledge(queue: QueueName, through: number): Promise<boolean> {
    return this.inRow(async () => {
      if (through > this.queues[queue].head) return false;
      await this.queues[queue].removeThrough(through);
      return true;
    });
  }

  async expire(now: number): Promise<void> {
    await this.inRow(async () => {
      for (const name of QUEUE_NAMES) await this.queues[name].expire(now);
    });
  }

  private get statePath(): string {
    return join(this.directory, 'state.json');
  }

  private inRow<T>(work: () => Promise<T>): Promise<T> {
    const result = this.last.then(work);
    this.last = result.catch(() => undefined);
    return result;
  }
}
