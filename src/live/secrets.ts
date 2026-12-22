// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { createHash, randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import { readIfExists, writePrivateFile } from '../config/files.js';
import type { Profile } from '../config/schema.js';
import { TeamsMcpError } from '../errors/index.js';
import type { EncryptionKey } from './certificate.js';
import { createEncryptionKey } from './certificate.js';

const SecretsSchema = z.strictObject({
  /** Opens the mailbox at the relay. */
  access_key: z.string().min(32),
  /** Microsoft repeats it in each notification; the relay knows only its hash. */
  client_state: z.string().min(32).max(128),
  /** Newest first. Older ones stay for notifications that are still on their way. */
  keys: z
    .array(z.strictObject({ id: z.string(), certificate: z.string(), private_key: z.string(), created_at: z.string() }))
    .min(1),
});
export type RelaySecrets = z.infer<typeof SecretsSchema>;

const KEPT_KEYS = 2;

/** What a relay needs to know about a mailbox. None of it opens the mailbox. */
export interface MailboxEntry {
  readonly id: string;
  readonly tenant_id: string;
  readonly client_id: string;
  readonly key_sha256: string;
  readonly client_state_sha256: string;
}

/** The secrets of one profile's mailbox, in one file only the user can read. */
export class SecretStore {
  private readonly path: string;

  constructor(
    directory: string,
    private readonly profileName: string,
  ) {
    this.path = join(directory, `${profileName}.json`);
  }

  async create(now: number): Promise<RelaySecrets> {
    const secrets: RelaySecrets = {
      access_key: randomBytes(32).toString('base64url'),
      client_state: randomBytes(32).toString('base64url'),
      keys: [await createEncryptionKey(now)],
    };
    await this.save(secrets);
    return secrets;
  }

  async load(): Promise<RelaySecrets> {
    const text = await readIfExists(this.path);
    try {
      return SecretsSchema.parse(JSON.parse(text ?? ''));
    } catch {
      throw new TeamsMcpError(
        'STATE_CORRUPT',
        `The secrets of the relay of profile "${this.profileName}" are missing or damaged. ` +
          'Run "teams-mcp relay remove", then "teams-mcp relay set".',
        { profile: this.profileName },
      );
    }
  }

  async addKey(now: number): Promise<EncryptionKey> {
    const secrets = await this.load();
    const key = await createEncryptionKey(now);
    await this.save({ ...secrets, keys: [key, ...secrets.keys].slice(0, KEPT_KEYS) });
    return key;
  }

  async remove(): Promise<void> {
    await rm(this.path, { force: true });
  }

  private async save(secrets: RelaySecrets): Promise<void> {
    await writePrivateFile(this.path, `${JSON.stringify(secrets, null, 2)}\n`);
  }
}

export function newMailboxId(): string {
  return randomBytes(16).toString('hex');
}

export function mailboxEntry(profile: Profile, mailbox: string, secrets: RelaySecrets): MailboxEntry {
  const hash = (secret: string): string => createHash('sha256').update(secret).digest('hex');
  return {
    id: mailbox,
    tenant_id: profile.tenant_id,
    client_id: profile.client_id,
    key_sha256: hash(secrets.access_key),
    client_state_sha256: hash(secrets.client_state),
  };
}
