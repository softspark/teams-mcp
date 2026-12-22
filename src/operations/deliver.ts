// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { GraphError, TeamsMcpError } from '../errors/index.js';
import type { Message } from '../graph/schemas.js';
import type { SendRecord } from '../state/send-ledger.js';
import { sha256 } from '../state/send-ledger.js';
import type { Session } from './session.js';

export interface Delivery {
  readonly key: string;
  /** Chat or channel the message goes to. */
  readonly target: string;
  /** Everything that makes two sends the same send. */
  readonly identity: readonly string[];
  readonly send: () => Promise<Message>;
  /** Looks for the message after an attempt whose end is unknown. */
  readonly findSent?: (startedAt: Date, known: ReadonlySet<string>) => Promise<Message | null>;
}

export interface DeliveryResult {
  readonly status: 'sent' | 'already_sent';
  readonly messageId: string;
  readonly sentAt: string;
}

/**
 * Sends at most once per key.
 *
 * The order matters: the key is written to disk, then the message leaves, then
 * the result is written. A crash in between leaves a pending key, and a pending
 * key never sends: the message is looked up, or the caller is told that the
 * outcome is unknown.
 */
export async function deliverOnce(session: Session, delivery: Delivery): Promise<DeliveryResult> {
  const { ledger, profile, clock } = session;
  const fingerprint = sha256(JSON.stringify([profile.name, profile.tenant_id, delivery.target, ...delivery.identity]));
  const record = { fingerprint, started_at: new Date(clock.now()).toISOString(), target: delivery.target };
  if (!(await ledger.claim(delivery.key, record))) return repeat(session, delivery, fingerprint);
  let message: Message;
  try {
    message = await delivery.send();
  } catch (error) {
    if (error instanceof GraphError && error.outcomeUnknown) throw outcomeUnknown();
    // Refused before anything happened, so the same key may try again.
    await ledger.release(delivery.key);
    throw error;
  }
  return complete(session, delivery.key, { state: 'pending', ...record }, message, 'sent');
}

async function repeat(session: Session, delivery: Delivery, fingerprint: string): Promise<DeliveryResult> {
  const entry = await session.ledger.find(delivery.key);
  if (entry === null || entry === 'unreadable') throw outcomeUnknown();
  if (entry.fingerprint !== fingerprint) {
    throw new TeamsMcpError(
      'IDEMPOTENCY_CONFLICT',
      'This idempotency key was already used for another message, chat or profile. Nothing was sent. Use a new key for a new message.',
    );
  }
  if (entry.state === 'sent' && entry.message_id !== undefined) {
    return { status: 'already_sent', messageId: entry.message_id, sentAt: entry.sent_at ?? entry.started_at };
  }
  const known = await session.ledger.sentMessageIds(delivery.target);
  const found = (await delivery.findSent?.(new Date(entry.started_at), known)) ?? null;
  if (!found) throw outcomeUnknown();
  return complete(session, delivery.key, entry, found, 'already_sent');
}

async function complete(
  session: Session,
  key: string,
  record: SendRecord,
  message: Message,
  status: DeliveryResult['status'],
): Promise<DeliveryResult> {
  await session.ledger.complete(key, record, { id: message.id, sentAt: message.createdDateTime });
  return { status, messageId: message.id, sentAt: message.createdDateTime };
}

function outcomeUnknown(): TeamsMcpError {
  return new TeamsMcpError(
    'SEND_OUTCOME_UNKNOWN',
    'An attempt with this key was interrupted and it is not known whether the message arrived. It is not sent again. ' +
      'Repeat the call with the same key to look for it, or read the conversation. Use a new key only when the message is surely missing.',
  );
}
