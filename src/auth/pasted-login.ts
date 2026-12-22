// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

import type { AuthenticationResult, PublicClientApplication } from '@azure/msal-node';
import { CryptoProvider, ResponseMode } from '@azure/msal-node';

import { InvalidInputError, TeamsMcpError } from '../errors/index.js';
import { toAuthError } from './auth-errors.js';

/** Time to sign in, second factor included. The code itself lasts about a minute, says Microsoft. */
const LIFETIME_MS = 10 * 60_000;
const MAX_ATTEMPTS = 3;
const MAX_ADDRESS = 16_384;
/** Used, expired or unknown code, by Microsoft's error numbers. */
const STALE_CODE = ['54005', '70000', '70008'];

export interface SignInPage {
  readonly url: string;
  /** Milliseconds since 1970. */
  readonly expiresAt: number;
}

/** Sign-in without a browser on this machine: the user carries the answer over by hand. */
export interface PastedLogin {
  readonly kind: 'pasted';
  readonly show: (page: SignInPage) => void;
  /** The next pasted line, or null when none came in time. It holds a code: never print or log it. */
  readonly read: (timeoutMs: number) => Promise<string | null>;
  /** The line was not the right address. Nothing was sent, and another one may follow. */
  readonly refuse: (reason: TeamsMcpError, attemptsLeft: number) => void;
}

interface Request {
  readonly scopes: string[];
  readonly loginHint?: string;
  readonly prompt?: string;
}

/**
 * The normal browser flow, except that nobody listens at the address the
 * browser returns to. `state` ties the answer to this attempt, PKCE makes the
 * code worthless without this process, and both exist in memory only, for one
 * code and a few minutes.
 */
export async function signInByAddress(
  client: PublicClientApplication,
  request: Request,
  login: PastedLogin,
  now: () => number,
): Promise<AuthenticationResult> {
  const { verifier, challenge } = await new CryptoProvider().generatePkceCodes();
  const state = randomBytes(32).toString('base64url');
  // Microsoft ignores the port of a localhost address. A random high one keeps the code
  // away from a web server that may run on the user's own machine.
  const redirectUri = `http://localhost:${randomInt(49_152, 65_536)}`;
  const common = { ...request, redirectUri, state, nonce: randomBytes(32).toString('base64url') };
  const url = await client.getAuthCodeUrl({
    ...common,
    responseMode: ResponseMode.QUERY,
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
  });
  const expiresAt = now() + LIFETIME_MS;
  login.show({ url, expiresAt });
  const code = await readCode(login, { redirectUri, state, expiresAt, now, scopes: request.scopes });
  try {
    return await client.acquireTokenByCode({ ...common, code, codeVerifier: verifier }, { code, state });
  } catch (error) {
    throw explainStaleCode(toAuthError(error, request.scopes));
  }
}

interface Expected {
  readonly redirectUri: string;
  readonly state: string;
  readonly expiresAt: number;
  readonly now: () => number;
  readonly scopes: readonly string[];
}

/** A wrong line may be corrected. The first right one ends the attempt, whatever Microsoft says to its code. */
async function readCode(login: PastedLogin, expected: Expected): Promise<string> {
  for (let left = MAX_ATTEMPTS - 1; ; left -= 1) {
    const { now, expiresAt } = expected;
    const line = await login.read(Math.max(0, expiresAt - now()));
    if (line === null || now() >= expiresAt) {
      throw new TeamsMcpError('SIGN_IN_FAILED', 'No address was pasted in time. Start the sign-in again.');
    }
    try {
      return readAnswer(line, expected);
    } catch (error) {
      if (!(error instanceof InvalidInputError) || left === 0) throw error;
      login.refuse(error, left);
    }
  }
}

/** Takes the code out of the address the browser ended on. Its errors never repeat any part of the address. */
function readAnswer(line: string, expected: Expected): string {
  const address = parseAddress(line);
  if (address?.origin !== expected.redirectUri || address.pathname !== '/' || address.username || address.password) {
    throw new InvalidInputError(
      'This is not the address the browser ended on after the sign-in. It starts with http://localhost: and is long; copy all of it.',
    );
  }
  if (!isSame(single(address, 'state'), expected.state)) {
    throw new InvalidInputError('This address belongs to another sign-in. Use the page this one has shown, and the address it ends on.');
  }
  const refusal = single(address, 'error');
  if (refusal) throw toAuthError({ errorCode: refusal, errorMessage: single(address, 'error_description') }, expected.scopes);
  const code = single(address, 'code');
  if (!code) throw new InvalidInputError('The address is not complete. Copy all of it.');
  return code;
}

function parseAddress(line: string): URL | null {
  const text = line.trim();
  return text.length <= MAX_ADDRESS && URL.canParse(text) ? new URL(text) : null;
}

/** A parameter that comes twice counts as missing. */
function single(address: URL, name: string): string {
  const [value, ...more] = address.searchParams.getAll(name);
  return value !== undefined && more.length === 0 ? value : '';
}

function isSame(given: string, expected: string): boolean {
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

function explainStaleCode(error: TeamsMcpError): TeamsMcpError {
  const numbers = error.details['aadsts'];
  const isStale = Array.isArray(numbers) && numbers.some((number) => STALE_CODE.includes(String(number)));
  if (!isStale) return error;
  return new TeamsMcpError(
    'SIGN_IN_FAILED',
    'Microsoft no longer accepts the code in this address: it was used already, or is older than about a minute. ' +
      'Start the sign-in again and paste the address at once.',
    error.details,
  );
}
