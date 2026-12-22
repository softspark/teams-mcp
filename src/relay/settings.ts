// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { readFile } from 'node:fs/promises';

import { z } from 'zod';

/** A mailbox belongs to ONE user of ONE organization. The relay knows its secrets only as hashes. */
const MailboxSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]{16,64}$/),
  tenant_id: z.guid(),
  client_id: z.guid(),
  key_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  client_state_sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type Mailbox = z.infer<typeof MailboxSchema>;

const MailboxesSchema = z
  .strictObject({ mailboxes: z.array(MailboxSchema).max(1000) })
  .refine(({ mailboxes }) => new Set(mailboxes.map((mailbox) => mailbox.id)).size === mailboxes.length, 'two mailboxes share an id')
  .refine(
    ({ mailboxes }) => new Set(mailboxes.map((mailbox) => mailbox.key_sha256)).size === mailboxes.length,
    'two mailboxes share a key',
  );

const integer = (preset: number, min: number, max: number): z.ZodType<number> =>
  z.coerce.number().int().min(min).max(max).default(preset);

const EnvironmentSchema = z.object({
  RELAY_HOST: z.string().min(1).default('127.0.0.1'),
  RELAY_PORT: integer(8080, 0, 65_535),
  RELAY_DATA_DIR: z.string().min(1).default('./relay-data'),
  RELAY_MAILBOXES_FILE: z.string().min(1).default('./mailboxes.json'),
  /** Proxies in front that add to X-Forwarded-For. 0: none, and calls without TLS are accepted. */
  RELAY_PROXY_HOPS: integer(1, 0, 5),
  RELAY_MAX_AGE_HOURS: integer(72, 1, 168),
  RELAY_MAX_ITEMS: integer(2000, 1, 100_000),
  RELAY_MAX_MAILBOX_MB: integer(32, 1, 1024),
  RELAY_MAX_BODY_KB: integer(2048, 16, 16_384),
});

export interface QueueLimits {
  readonly maxAgeMs: number;
  readonly maxItems: number;
  readonly maxBytes: number;
}

export interface RelaySettings {
  readonly host: string;
  readonly port: number;
  readonly dataDirectory: string;
  readonly mailboxes: readonly Mailbox[];
  readonly proxyHops: number;
  readonly maxBodyBytes: number;
  readonly queue: QueueLimits;
}

/** Reads the environment and the list of mailboxes. The relay does not start with a setting it cannot use. */
export async function loadSettings(environment: Readonly<Record<string, string | undefined>>): Promise<RelaySettings> {
  const env = EnvironmentSchema.parse(environment);
  const { mailboxes } = MailboxesSchema.parse(JSON.parse(await readFile(env.RELAY_MAILBOXES_FILE, 'utf-8')));
  return {
    host: env.RELAY_HOST,
    port: env.RELAY_PORT,
    dataDirectory: env.RELAY_DATA_DIR,
    mailboxes,
    proxyHops: env.RELAY_PROXY_HOPS,
    maxBodyBytes: env.RELAY_MAX_BODY_KB * 1024,
    queue: {
      maxAgeMs: env.RELAY_MAX_AGE_HOURS * 3_600_000,
      maxItems: env.RELAY_MAX_ITEMS,
      maxBytes: env.RELAY_MAX_MAILBOX_MB * 1024 * 1024,
    },
  };
}
