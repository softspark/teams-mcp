// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

/**
 * Errors with a machine-readable code.
 *
 * Messages are written by this package. They never carry a token, a message
 * text, an address or a raw response of Microsoft: a caller may log them.
 */

export type ErrorCode =
  | 'INVALID_INPUT'
  | 'CONFIG_NOT_FOUND'
  | 'CONFIG_INVALID'
  | 'PROFILE_REQUIRED'
  | 'PROFILE_NOT_FOUND'
  | 'PROFILE_MISMATCH'
  | 'FEATURE_DISABLED'
  | 'CHAT_NOT_ALLOWED'
  | 'NOT_SIGNED_IN'
  | 'SIGN_IN_EXPIRED'
  | 'SIGN_IN_BLOCKED'
  | 'SIGN_IN_FAILED'
  | 'WRONG_ACCOUNT'
  | 'CONSENT_MISSING'
  | 'ACCESS_DENIED'
  | 'NOT_FOUND'
  | 'THROTTLED'
  | 'NO_CONNECTION'
  | 'GRAPH_UNAVAILABLE'
  | 'GRAPH_REJECTED'
  | 'PICTURE_TOO_LARGE'
  | 'PICTURE_NOT_SUPPORTED'
  | 'POLLING_LIMIT'
  | 'MENTION_UNRESOLVED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'SEND_OUTCOME_UNKNOWN'
  | 'STATE_CORRUPT'
  | 'RELAY_NOT_CONFIGURED'
  | 'RELAY_UNAVAILABLE'
  | 'RELAY_REJECTED'
  | 'SUBSCRIPTION_CONFLICT'
  | 'WATCH_BUSY';

export type ErrorDetails = Readonly<Record<string, string | number | boolean | readonly string[]>>;

/** Root error for every failure this package raises on purpose. */
export class TeamsMcpError extends Error {
  readonly code: ErrorCode;
  readonly details: ErrorDetails;

  constructor(code: ErrorCode, message: string, details: ErrorDetails = {}) {
    super(message);
    this.name = 'TeamsMcpError';
    this.code = code;
    this.details = details;
  }
}

/** The arguments of a call are wrong and nothing was sent to Microsoft. */
export class InvalidInputError extends TeamsMcpError {
  constructor(message: string, details: ErrorDetails = {}) {
    super('INVALID_INPUT', message, details);
    this.name = 'InvalidInputError';
  }
}

/** Microsoft Graph refused or failed a request. */
export class GraphError extends TeamsMcpError {
  /** HTTP status, or 0 when no answer arrived. */
  readonly status: number;
  /** True when Microsoft may have carried the request out although no success was seen. */
  readonly outcomeUnknown: boolean;

  constructor(
    code: ErrorCode,
    message: string,
    options: { status: number; outcomeUnknown?: boolean; details?: ErrorDetails },
  ) {
    super(code, message, options.details ?? {});
    this.name = 'GraphError';
    this.status = options.status;
    this.outcomeUnknown = options.outcomeUnknown ?? false;
  }
}

export function isTeamsMcpError(error: unknown): error is TeamsMcpError {
  return error instanceof TeamsMcpError;
}
