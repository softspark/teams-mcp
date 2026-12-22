// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { createHash } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import { createPrivateFile, hasErrorCode, readIfExists, writePrivateFile } from '../config/files.js';

const RecordSchema = z.strictObject({
  state: z.enum(['pending', 'sent']),
  /** Hash of profile, target and text: tells a repeat from a reused key without keeping the text. */
  fingerprint: z.string(),
  started_at: z.iso.datetime(),
  target: z.string(),
  message_id: z.string().optional(),
  sent_at: z.string().optional(),
});
export type SendRecord = z.infer<typeof RecordSchema>;

/** A record that could not be read counts as an attempt whose end nobody knows. */
export type LedgerEntry = SendRecord | 'unreadable';

/**
 * The memory of what was sent, one file per idempotency key.
 *
 * The file is created, and flushed to disk, BEFORE the message leaves. After a
 * crash the key is therefore known, and the message is not sent again. The
 * ledger is shared by all profiles, so a key used in one organization cannot
 * send in another. Records are never removed on their own.
 */
export class SendLedger {
  constructor(private readonly directory: string) {}

  /** Returns false when the key is already taken, also by another process. */
  async claim(key: string, record: Omit<SendRecord, 'state'>): Promise<boolean> {
    return createPrivateFile(this.pathOf(key), serialize({ state: 'pending', ...record }));
  }

  async find(key: string): Promise<LedgerEntry | null> {
    const text = await readIfExists(this.pathOf(key));
    return text === null ? null : parse(text);
  }

  async complete(key: string, record: SendRecord, message: { id: string; sentAt: string }): Promise<void> {
    await writePrivateFile(
      this.pathOf(key),
      serialize({ ...record, state: 'sent', message_id: message.id, sent_at: message.sentAt }),
    );
  }

  /** Gives a key back. Only for a message that surely was not sent. */
  async release(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
  }

  /** Messages of a target that other keys already account for. */
  async sentMessageIds(target: string): Promise<ReadonlySet<string>> {
    const ids = new Set<string>();
    for (const name of await this.fileNames()) {
      const text = await readIfExists(join(this.directory, name));
      const record = text === null ? 'unreadable' : parse(text);
      if (record !== 'unreadable' && record.target === target && record.message_id) ids.add(record.message_id);
    }
    return ids;
  }

  private async fileNames(): Promise<string[]> {
    try {
      return (await readdir(this.directory)).filter((name) => name.endsWith('.json'));
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) return [];
      throw error;
    }
  }

  private pathOf(key: string): string {
    return join(this.directory, `${sha256(key)}.json`);
  }
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf-8').digest('hex');
}

function serialize(record: SendRecord): string {
  return `${JSON.stringify(record)}\n`;
}

function parse(text: string): LedgerEntry {
  try {
    return RecordSchema.parse(JSON.parse(text));
  } catch {
    return 'unreadable';
  }
}
