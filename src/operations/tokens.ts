// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { z } from 'zod';

import { InvalidInputError, TeamsMcpError } from '../errors/index.js';
import type { Session } from './session.js';

export type TokenKind = 'mark' | 'cursor';
type Owner = Pick<Session, 'profile' | 'identity'>;

interface Envelope {
  readonly v: 1;
  readonly kind: TokenKind;
  readonly profile: string;
  readonly tenant: string;
  readonly user: string;
  readonly data: unknown;
}

/**
 * Marks and cursors carry their whole state, so nothing on this side can get
 * lost between two calls and an old one can be used again.
 */
export function encodeToken(owner: Owner, kind: TokenKind, data: unknown): string {
  const envelope: Envelope = {
    v: 1,
    kind,
    profile: owner.profile.name,
    tenant: owner.identity.tenantId,
    user: owner.identity.userId,
    data,
  };
  return Buffer.from(JSON.stringify(envelope), 'utf-8').toString('base64url');
}

export function decodeToken<T>(owner: Owner, kind: TokenKind, token: string, schema: z.ZodType<T>): T {
  const envelope = parse(token);
  if (envelope?.v !== 1 || envelope.kind !== kind) throw invalid(kind);
  const isSameOwner =
    envelope.profile === owner.profile.name &&
    envelope.tenant === owner.identity.tenantId &&
    envelope.user === owner.identity.userId;
  if (!isSameOwner) {
    throw new TeamsMcpError('PROFILE_MISMATCH', `This ${kind} belongs to another profile or account. Nothing was read.`, {
      profile: owner.profile.name,
    });
  }
  const data = schema.safeParse(envelope.data);
  if (!data.success) throw invalid(kind);
  return data.data;
}

function invalid(kind: TokenKind): InvalidInputError {
  return new InvalidInputError(`This is not a valid ${kind} for this call. Pass it exactly as it was returned.`);
}

function parse(token: string): Partial<Envelope> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(token, 'base64url').toString('utf-8'));
    return typeof value === 'object' && value !== null ? (value as Partial<Envelope>) : null;
  } catch {
    return null;
  }
}
