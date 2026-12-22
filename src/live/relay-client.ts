// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { z } from 'zod';

import { TeamsMcpError } from '../errors/index.js';
import { EncryptedContentSchema } from './envelope.js';

const TIMEOUT_MS = 20_000;
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;

const Time = z.iso.datetime({ offset: true });
const position = z.number().int().min(0);

const pageOf = <T extends z.ZodType>(notification: T) =>
  z.object({
    epoch: z.string().max(64),
    now: Time,
    floor: position,
    head: position,
    more: z.boolean(),
    items: z.array(z.object({ seq: position, received_at: Time, notification })).max(200),
  });

const MessagePageSchema = pageOf(
  z.object({
    changeType: z.string(),
    resource: z.string(),
    encryptedContent: EncryptedContentSchema.nullish(),
  }),
);
const LifecyclePageSchema = pageOf(z.object({ subscriptionId: z.string(), lifecycleEvent: z.string() }));
const StatusSchema = z.object({
  waiting: z.object({ messages: position, lifecycle: position }),
  refused: z.record(z.string(), z.number()),
});

export type MessagePage = z.infer<typeof MessagePageSchema>;
export type RelayItem = MessagePage['items'][number];
export type LifecyclePage = z.infer<typeof LifecyclePageSchema>;
export type RelayStatus = z.infer<typeof StatusSchema>;
export type QueueName = 'messages' | 'lifecycle';

export interface Position {
  readonly epoch: string;
  readonly seq: number;
}

interface RelayClientOptions {
  readonly url: string;
  readonly mailbox: string;
  readonly accessKey: () => Promise<string>;
  /** Tests lead the https address to a local process. */
  readonly fetch?: typeof fetch;
}

/** The addresses Microsoft calls. */
export function notificationUrls(url: string, mailbox: string): { messages: string; lifecycle: string } {
  const base = `${url}/v1/notify/${mailbox}`;
  return { messages: `${base}/messages`, lifecycle: `${base}/lifecycle` };
}

/** Talks to one mailbox. What the relay answers is checked like any other foreign input. */
export class RelayClient {
  constructor(private readonly options: RelayClientOptions) {}

  async readMessages(after: Position | null, limit: number): Promise<MessagePage> {
    const query = { limit: String(limit), ...(after ? { epoch: after.epoch, after: String(after.seq) } : {}) };
    return this.call('GET', 'messages', MessagePageSchema, { query });
  }

  async readLifecycle(): Promise<LifecyclePage> {
    return this.call('GET', 'lifecycle', LifecyclePageSchema, { query: { limit: '200' } });
  }

  /** Tells the relay to delete everything up to this position. */
  async acknowledge(queue: QueueName, through: Position): Promise<void> {
    await this.call('DELETE', queue, z.unknown(), { query: { epoch: through.epoch, through: String(through.seq) } });
  }

  async expectSubscriptions(ids: readonly string[]): Promise<void> {
    await this.call('PUT', 'subscriptions', z.unknown(), { body: { ids } });
  }

  async status(): Promise<RelayStatus> {
    return this.call('GET', 'status', StatusSchema, {});
  }

  private async call<T>(
    method: string,
    resource: string,
    schema: z.ZodType<T>,
    parts: { query?: Record<string, string>; body?: object },
  ): Promise<T> {
    const query = parts.query ? `?${new URLSearchParams(parts.query)}` : '';
    const headers = { authorization: `Bearer ${await this.options.accessKey()}`, accept: 'application/json' };
    let text: string;
    let status: number;
    try {
      const response = await (this.options.fetch ?? fetch)(
        `${this.options.url}/v1/mailboxes/${this.options.mailbox}/${resource}${query}`,
        {
          method,
          headers: parts.body ? { ...headers, 'content-type': 'application/json' } : headers,
          redirect: 'error',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          ...(parts.body ? { body: JSON.stringify(parts.body) } : {}),
        },
      );
      status = response.status;
      text = await readBounded(response);
    } catch (error) {
      if (error instanceof TeamsMcpError) throw error;
      throw new TeamsMcpError('RELAY_UNAVAILABLE', 'The relay could not be reached or did not answer in time. Nothing is lost: it keeps what arrives.');
    }
    if (status >= 400) throw refusal(status);
    return parse(text, schema);
  }
}

function parse<T>(text: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(text === '' ? undefined : JSON.parse(text));
  } catch {
    throw new TeamsMcpError('RELAY_REJECTED', 'The relay answered in an unexpected form. Check the address and that both sides have the same version.');
  }
}

function refusal(status: number): TeamsMcpError {
  if (status === 401) {
    return new TeamsMcpError('RELAY_REJECTED', 'The relay does not know this mailbox or its key. Compare its list with "teams-mcp relay show".', { status });
  }
  if (status === 429 || status >= 500) {
    return new TeamsMcpError('RELAY_UNAVAILABLE', 'The relay is busy or has a problem. Try again in a minute.', { status, retry_after_seconds: 60 });
  }
  return new TeamsMcpError('RELAY_REJECTED', 'The relay refused the request. Check the address and the TLS proxy in front of it.', { status });
}

async function readBounded(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_ANSWER_BYTES) throw new TeamsMcpError('RELAY_REJECTED', 'The answer of the relay is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf-8');
}
