// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { consentDetails } from '../auth/scopes.js';
import type { ErrorCode } from '../errors/index.js';
import { GraphError } from '../errors/index.js';
import { readStart } from './body.js';

const BASE_DELAY_MS = 1000;
/** An error of Microsoft Graph is a short JSON document. */
const MAX_ERROR_BYTES = 65_536;
const TRANSIENT = new Set([0, 429, 500, 502, 503, 504]);
/** The request never reached Microsoft. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

const MESSAGES: Partial<Record<ErrorCode, string>> = {
  SIGN_IN_EXPIRED: 'Microsoft refused the sign-in. The user has to run "teams-mcp login" again.',
  CONSENT_MISSING: 'The application lacks a permission for this call. Run "teams-mcp doctor" to see which one.',
  ACCESS_DENIED: 'The signed-in user may not do this.',
  NOT_FOUND: 'Not found, or not visible to the signed-in user.',
  THROTTLED: 'Microsoft asks to slow down. Try again later.',
  GRAPH_UNAVAILABLE: 'Microsoft Graph is not available at the moment.',
  GRAPH_REJECTED: 'Microsoft Graph rejected the request.',
};

/** Reads only the error code of an answer; its message can quote user data. */
export async function graphFailure(response: Response, writes: boolean, scopes: readonly string[]): Promise<GraphError> {
  const body = await readStart(response, MAX_ERROR_BYTES);
  const code = classify(response.status, body);
  const graphCode = readGraphCode(body);
  return new GraphError(code, MESSAGES[code] ?? 'Microsoft Graph rejected the request.', {
    status: response.status,
    // 408: a gateway gave up waiting, and nobody says whether the request went on.
    outcomeUnknown: writes && (response.status >= 500 || response.status === 408),
    details: {
      status: response.status,
      ...(graphCode ? { graph_code: graphCode } : {}),
      ...(code === 'CONSENT_MISSING' ? consentDetails(scopes) : {}),
    },
  });
}

export function networkFailure(error: unknown, writes: boolean): GraphError {
  const notSent = NOT_SENT.has(causeCode(error));
  return new GraphError('NO_CONNECTION', 'Microsoft Graph could not be reached or did not answer in time.', {
    status: 0,
    outcomeUnknown: writes && !notSent,
  });
}

/** A write is repeated only after 429: Microsoft refused it, so it cannot have happened. */
export function isRetryable(failure: GraphError, writes: boolean): boolean {
  if (writes) return failure.status === 429;
  return TRANSIENT.has(failure.status);
}

/** Retry-After in seconds or as a date; otherwise exponential back-off with jitter. */
export function retryDelay(retryAfter: string | null, attempt: number, now: number): number {
  if (retryAfter !== null) {
    if (/^\d+$/.test(retryAfter.trim())) return Number(retryAfter) * 1000;
    const date = Date.parse(retryAfter);
    if (!Number.isNaN(date)) return Math.max(0, date - now);
  }
  return BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + Math.random() / 2);
}

function classify(status: number, body: string): ErrorCode {
  if (status === 401) return 'SIGN_IN_EXPIRED';
  if (status === 403) return /scope|consent/i.test(body) ? 'CONSENT_MISSING' : 'ACCESS_DENIED';
  if (status === 404) return 'NOT_FOUND';
  if (status === 429) return 'THROTTLED';
  return status >= 500 ? 'GRAPH_UNAVAILABLE' : 'GRAPH_REJECTED';
}

function readGraphCode(body: string): string | undefined {
  try {
    const code = (JSON.parse(body) as { error?: { code?: unknown } }).error?.code;
    return typeof code === 'string' && /^[A-Za-z0-9_.]{1,60}$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

function causeCode(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  const code = (cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : '';
}
