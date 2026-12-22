// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { createHash, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import type { MailboxStore, NewItem, QueueName } from './mailbox-store.js';
import type { ValidationTokens } from './validation-tokens.js';

const common = {
  subscriptionId: z.guid(),
  clientState: z.string().max(128),
  tenantId: z.guid(),
};

const EncryptedContentSchema = z.object({
  data: z.string().min(1),
  dataSignature: z.string().min(1).max(200),
  dataKey: z.string().min(1).max(2000),
  encryptionCertificateId: z.string().max(128),
});

const MessageItemSchema = z
  .object({
    ...common,
    changeType: z.enum(['created', 'updated', 'deleted']),
    resource: z.string().max(1000),
    encryptedContent: EncryptedContentSchema.nullish(),
  })
  // Without content only a deletion makes sense; anything else has nothing to verify.
  .refine((item) => item.encryptedContent != null || item.changeType === 'deleted');

const LifecycleItemSchema = z.object({ ...common, lifecycleEvent: z.string().regex(/^[A-Za-z]{1,40}$/) });

const collectionOf = <T extends z.ZodType>(item: T) =>
  z.object({ value: z.array(item).min(1).max(1000), validationTokens: z.array(z.string()).max(20).nullish() });

const SCHEMAS = { messages: collectionOf(MessageItemSchema), lifecycle: collectionOf(LifecycleItemSchema) } as const;

export type RefusalReason = 'form' | 'client_state' | 'tenant' | 'token_missing' | 'token_invalid' | 'unknown_subscription';

export type Verdict =
  | { readonly kind: 'refused'; readonly reason: RefusalReason }
  | { readonly kind: 'accepted'; readonly items: readonly NewItem[]; readonly unknownSubscriptions: number };

/**
 * Decides whether a POST really is a notification for this mailbox. Cheap
 * checks come first; only somebody who knows the client state gets as far as
 * the signature.
 */
export async function examine(
  store: MailboxStore,
  queue: QueueName,
  body: unknown,
  tokens: ValidationTokens,
): Promise<Verdict> {
  const parsed = SCHEMAS[queue].safeParse(body);
  if (!parsed.success) return refuse('form');
  const { value, validationTokens } = parsed.data;
  const { mailbox } = store;
  if (!value.every((item) => matchesHash(item.clientState, mailbox.client_state_sha256))) return refuse('client_state');
  if (!value.every((item) => item.tenantId.toLowerCase() === mailbox.tenant_id.toLowerCase())) return refuse('tenant');
  const hasTokens = (validationTokens ?? []).length > 0;
  // Microsoft documents no token for lifecycle notifications. When one is there it has to be right.
  if (!hasTokens && queue === 'messages') return refuse('token_missing');
  if (hasTokens && !(await tokens.areValid(validationTokens ?? [], mailbox))) return refuse('token_invalid');
  const known = value.filter((item) => store.subscriptions.includes(item.subscriptionId.toLowerCase()));
  return { kind: 'accepted', items: known.map(toItem), unknownSubscriptions: value.length - known.length };
}

/** Constant-time comparison of a secret with its stored hash. */
export function matchesHash(secret: string, hash: string): boolean {
  return timingSafeEqual(createHash('sha256').update(secret).digest(), Buffer.from(hash, 'hex'));
}

/** Leaves out the client state: whoever reads the storage must not be able to pretend to be Microsoft. */
function toItem({ clientState: _clientState, tenantId: _tenantId, ...notification }: z.infer<typeof MessageItemSchema> | z.infer<typeof LifecycleItemSchema>): NewItem {
  const digest = createHash('sha256').update(JSON.stringify(notification)).digest('hex').slice(0, 32);
  return { digest, notification };
}

function refuse(reason: RefusalReason): Verdict {
  return { kind: 'refused', reason };
}
