// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { ErrorCode } from '../errors/index.js';
import { TeamsMcpError, isTeamsMcpError } from '../errors/index.js';
import { consentDetails } from './scopes.js';
import { SERVICE_FAILED, SERVICE_THROTTLED } from './sign-in-network.js';

interface Rule {
  readonly codes: readonly string[];
  readonly code: ErrorCode;
  readonly message: string;
}

/** Numbers from Microsoft's error code page; see kb/reference/microsoft-graph-facts.md. */
const RULES: readonly Rule[] = [
  {
    codes: ['65001', '90094'],
    code: 'CONSENT_MISSING',
    message: 'A permission this call needs has not been approved. Run "teams-mcp doctor" to see which one and who can approve it.',
  },
  { codes: ['65004'], code: 'CONSENT_MISSING', message: 'The permission request was declined on the sign-in page.' },
  {
    codes: ['700082', '70008', '70043'],
    code: 'SIGN_IN_EXPIRED',
    message: 'The sign-in has expired. The user has to run "teams-mcp login" again.',
  },
  {
    codes: ['50173', '50132', '50133'],
    code: 'SIGN_IN_EXPIRED',
    message: 'The sign-in was revoked, for example after a password change. The user has to run "teams-mcp login" again.',
  },
  {
    codes: ['50076', '50079'],
    code: 'SIGN_IN_EXPIRED',
    message: 'The organization asks for multi-factor authentication. The user has to run "teams-mcp login" again.',
  },
  {
    codes: ['53000', '53003', '530035'],
    code: 'SIGN_IN_BLOCKED',
    message:
      'A security policy of the organization blocked the sign-in. If device code was used, try the browser sign-in; otherwise ask the administrator.',
  },
  {
    codes: ['50105'],
    code: 'SIGN_IN_BLOCKED',
    message: 'The application is limited to assigned users. An administrator has to assign this user to it.',
  },
  {
    codes: ['50020', '50034', '90072'],
    code: 'WRONG_ACCOUNT',
    message: 'This account does not exist in the organization of the profile. Sign in with an account of that organization.',
  },
  {
    codes: ['700016', '7000112'],
    code: 'SIGN_IN_FAILED',
    message: 'The application is unknown or disabled in this organization. Check client_id and tenant_id of the profile.',
  },
  { codes: ['90002'], code: 'SIGN_IN_FAILED', message: 'The organization was not found. Check tenant_id of the profile.' },
  {
    codes: ['7000218'],
    code: 'SIGN_IN_FAILED',
    message: 'The application is not a public client. In its registration set "Allow public client flows" to Yes.',
  },
  {
    codes: ['50011'],
    code: 'SIGN_IN_FAILED',
    message: 'The redirect address is missing. Add http://localhost under "Mobile and desktop applications" in the registration.',
  },
];

/** The sign-in library could not talk to the service. Nothing is wrong with the sign-in itself. */
const UNREACHABLE = new Set(['network_error', 'no_network_connectivity', 'endpoints_resolution_error', 'openid_config_error']);
const SIGN_IN_AGAIN = new Set(['invalid_grant', 'interaction_required', 'login_required', 'no_tokens_found', 'refresh_token_expired']);

/**
 * Translates a failure of the sign-in library. The original message is not
 * passed on: it can contain addresses and identifiers. `asked` are the
 * permissions the request was for: they are the ones that are missing.
 */
export function toAuthError(error: unknown, asked: readonly string[] = []): TeamsMcpError {
  if (isTeamsMcpError(error)) return error;
  const outage = toOutage(error);
  if (outage) return outage;
  const consent = asked.length > 0 ? consentDetails(asked) : {};
  const numbers = aadstsNumbers(error);
  const rule = RULES.find((candidate) => candidate.codes.some((code) => numbers.includes(code)));
  if (rule) return new TeamsMcpError(rule.code, rule.message, { aadsts: numbers, ...(rule.code === 'CONSENT_MISSING' ? consent : {}) });
  const errorCode = field(error, 'errorCode');
  if (errorCode === 'consent_required') {
    return new TeamsMcpError('CONSENT_MISSING', 'A permission this call needs has not been approved. Run "teams-mcp doctor".', consent);
  }
  if (SIGN_IN_AGAIN.has(errorCode)) {
    return new TeamsMcpError('SIGN_IN_EXPIRED', 'The sign-in is no longer valid. The user has to run "teams-mcp login" again.', {
      aadsts: numbers,
    });
  }
  const reason = /^[a-z_]{1,60}$/.test(errorCode) ? errorCode : 'unknown';
  return new TeamsMcpError('SIGN_IN_FAILED', `The sign-in failed (${reason}).`, { aadsts: numbers });
}

/** Failures that pass by themselves. Signing in again would not help. */
function toOutage(error: unknown): TeamsMcpError | null {
  const errorCode = field(error, 'errorCode');
  if (UNREACHABLE.has(errorCode)) {
    return new TeamsMcpError('NO_CONNECTION', 'The sign-in service of Microsoft could not be reached or did not answer in time.');
  }
  if (errorCode === SERVICE_FAILED) {
    return new TeamsMcpError('GRAPH_UNAVAILABLE', 'The sign-in service of Microsoft has a problem at the moment.');
  }
  if (errorCode !== SERVICE_THROTTLED) return null;
  return new TeamsMcpError('THROTTLED', 'The sign-in service of Microsoft asks to slow down. Try again later.', {
    retry_after_seconds: Number(field(error, 'errorMessage')),
  });
}

function aadstsNumbers(error: unknown): string[] {
  const text = `${field(error, 'errorMessage')} ${error instanceof Error ? error.message : ''}`;
  return [...new Set([...text.matchAll(/AADSTS(\d{4,8})/g)].map((match) => match[1] ?? ''))];
}

function field(error: unknown, name: string): string {
  if (typeof error !== 'object' || error === null) return '';
  const value = (error as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : '';
}
