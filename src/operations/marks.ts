// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { z } from 'zod';

import { CHAT_ID } from '../config/schema.js';
import { PositionSchema } from './pages.js';
import type { Session } from './session.js';
import { decodeToken, encodeToken } from './tokens.js';

const Time = z.iso.datetime({ offset: true });

const RoundSchema = z.strictObject({
  until: Time,
  /** Chats read partly. */
  pending: z.array(z.strictObject({ chat: z.string().regex(CHAT_ID), position: PositionSchema })),
  /** Chats are read in the order of their ids; this one was the last. */
  after: z.string(),
});
export type Round = z.infer<typeof RoundSchema>;

/** Position in the mailbox of the relay. Presenting it again tells the relay to delete what was read. */
const LivePartSchema = z.strictObject({
  epoch: z.string().max(64),
  seq: z.number().int().min(0),
  /** Something after `since` was missed, and catching up has to wait. */
  gap: z.boolean().optional(),
  /** Period read from Microsoft directly; its notifications may still arrive. */
  swept: z.strictObject({ from: Time, until: Time, partial: z.boolean() }).optional(),
  /** Message states returned last, as short hashes. */
  seen: z.array(z.string().max(16)).max(64),
});
export type LivePart = z.infer<typeof LivePartSchema>;

const MarkSchema = z.strictObject({
  /** Everything modified up to and including this moment has been returned. */
  since: Time,
  /** Present while a round is unfinished. */
  round: RoundSchema.optional(),
  /** Present when the profile had a relay. Without one `since` alone is still right. */
  live: LivePartSchema.optional(),
});
export type Mark = z.infer<typeof MarkSchema>;

export function decodeMark(session: Session, mark: string): Mark {
  return decodeToken(session, 'mark', mark, MarkSchema);
}

export function encodeMark(session: Session, mark: Mark): string {
  return encodeToken(session, 'mark', mark);
}
