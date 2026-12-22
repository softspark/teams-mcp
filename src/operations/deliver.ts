// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { Profile } from '../config/schema.js';
import { GraphError, isTeamsMcpError, TeamsMcpError } from '../errors/index.js';
import type { Message } from '../graph/schemas.js';
import type { SendLedger, SendRecord } from '../state/send-ledger.js';
import { sha256 } from '../state/send-ledger.js';
import { toHandle } from './ids.js';
import type { Session } from './session.js';

export interface Attempt {
  readonly key: string;
  /** Chat or channel the message goes to. */
  readonly target: string;
  /** Everything that makes two sends the same send. */
  readonly identity: readonly string[];
  /** Looks for the message after an attempt whose end is unknown. */
  readonly findSent?: (startedAt: Date, known: ReadonlySet<string>) => Promise<Message | null>;
}

export interface Delivery extends Attempt {
  readonly send: () => Promise<Message>;
}

export interface DeliveryResult {
  readonly status: 'sent' | 'already_sent';
  readonly messageId: string;
  readonly sentAt: string;
}

export interface DeliveryView {
  /** `not_sent` only with `check_only`: the key was never used. */
  readonly status: 'dry_run' | 'sent' | 'already_sent' | 'not_sent';
  readonly message_id?: string;
  readonly sent_at?: string;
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
  const { ledger, clock } = session;
  const record = {
    fingerprint: fingerprintOf(session, delivery),
    started_at: new Date(clock.now()).toISOString(),
    target: delivery.target,
  };
  if (!(await ledger.claim(delivery.key, record))) return repeat(session, delivery);
  let message: Message;
  try {
    message = await delivery.send();
  } catch (error) {
    // An error nobody foresaw says nothing about the message, so it counts as unknown, too.
    if (!isTeamsMcpError(error) || (error instanceof GraphError && error.outcomeUnknown)) throw outcomeUnknown();
    // Refused before anything happened, so the same key may try again. If the
    // key cannot be freed it stays pending, which never sends.
    await ledger.release(delivery.key).catch(() => undefined);
    throw error;
  }
  return complete(session, delivery.key, { state: 'pending', ...record }, message, 'sent');
}

/**
 * What became of an earlier attempt with this key. Null: there was none. Never
 * sends. The record answers alone, except for an attempt that was cut off.
 */
export async function findDelivered(session: Session, attempt: Attempt): Promise<DeliveryResult | null> {
  return (await session.ledger.find(attempt.key)) === null ? null : repeat(session, attempt);
}

/**
 * What a failed call of a sending tool means for the message. The record on
 * disk decides, not the error: a repeat can fail for a reason of its own, for
 * example without a connection, while the first attempt is still unclear.
 */
export async function deliveryAfterFailure(ledger: SendLedger, key: unknown, error: unknown): Promise<'not_sent' | 'unknown'> {
  if (typeof key !== 'string') return 'not_sent';
  if (isTeamsMcpError(error) && error.code === 'IDEMPOTENCY_CONFLICT') return 'not_sent';
  const entry = await ledger.find(key).catch(() => 'unreadable' as const);
  return entry === null ? 'not_sent' : 'unknown';
}

async function repeat(session: Session, attempt: Attempt): Promise<DeliveryResult> {
  const entry = await session.ledger.find(attempt.key);
  if (entry === null || entry === 'unreadable') throw outcomeUnknown();
  if (entry.fingerprint !== fingerprintOf(session, attempt)) {
    throw new TeamsMcpError(
      'IDEMPOTENCY_CONFLICT',
      'This idempotency key was already used for another message, chat or profile. Nothing was sent. Use a new key for a new message.',
    );
  }
  if (entry.state === 'sent' && entry.message_id !== undefined) {
    return { status: 'already_sent', messageId: entry.message_id, sentAt: entry.sent_at ?? entry.started_at };
  }
  const known = await session.ledger.sentMessageIds(attempt.target);
  const found = (await attempt.findSent?.(new Date(entry.started_at), known)) ?? null;
  if (!found) throw outcomeUnknown();
  return complete(session, attempt.key, entry, found, 'already_sent');
}

async function complete(
  session: Session,
  key: string,
  record: SendRecord,
  message: Message,
  status: DeliveryResult['status'],
): Promise<DeliveryResult> {
  // The message is there. A full disk must not turn that into a failure: the
  // key stays pending, and a repeat looks for the message.
  await session.ledger.complete(key, record, { id: message.id, sentAt: message.createdDateTime }).catch(() => undefined);
  return { status, messageId: message.id, sentAt: message.createdDateTime };
}

/** The answer of a sending tool about its message. Null: the key was never used. */
export function viewDelivery(profile: Profile, result: DeliveryResult | null): DeliveryView {
  if (result === null) return { status: 'not_sent' };
  return { status: result.status, message_id: toHandle(profile, 'message', result.messageId), sent_at: result.sentAt };
}

function fingerprintOf({ profile }: Session, attempt: Attempt): string {
  return sha256(JSON.stringify([profile.name, profile.tenant_id, attempt.target, ...attempt.identity]));
}

function outcomeUnknown(): TeamsMcpError {
  return new TeamsMcpError(
    'SEND_OUTCOME_UNKNOWN',
    'An attempt with this key was interrupted and it is not known whether the message arrived. It is not sent again. ' +
      'Repeat the call with the same key to look for it, or read the conversation. Use a new key only when the message is surely missing.',
  );
}
