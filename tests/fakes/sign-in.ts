// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { INetworkModule, NetworkRequestOptions, NetworkResponse } from '@azure/msal-node';

export interface FakeUser {
  readonly tenant: string;
  readonly id: string;
  readonly username: string;
}

export interface FakeTokenClaims {
  readonly tenant: string;
  readonly user: string;
  readonly scopes: readonly string[];
  readonly serial: number;
}

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

export function readToken(token: string): FakeTokenClaims {
  return JSON.parse(Buffer.from(token, 'base64url').toString('utf-8')) as FakeTokenClaims;
}

/** Microsoft's sign-in service as the sign-in library sees it: no request leaves the process. */
export class FakeSignIn implements INetworkModule {
  /** The person who sits in front of the sign-in page. */
  person: FakeUser;
  readonly approved: Set<string>;
  /** AADSTS number every token request fails with, for example 700082. */
  failure: string | null = null;
  readonly requests: URLSearchParams[] = [];
  readonly nonces = new Map<string, string>();
  private readonly holders = new Map<string, FakeUser>();
  private serial = 0;

  constructor(person: FakeUser, approved: readonly string[]) {
    this.person = person;
    this.approved = new Set(approved);
  }

  sendGetRequestAsync<T>(url: string): Promise<NetworkResponse<T>> {
    const tenant = new URL(url).pathname.split('/')[1] ?? '';
    const base = `https://login.microsoftonline.com/${tenant}`;
    return respond(200, {
      token_endpoint: `${base}/oauth2/v2.0/token`,
      authorization_endpoint: `${base}/oauth2/v2.0/authorize`,
      issuer: `${base}/v2.0`,
      jwks_uri: `${base}/discovery/v2.0/keys`,
    });
  }

  sendPostRequestAsync<T>(url: string, options?: NetworkRequestOptions): Promise<NetworkResponse<T>> {
    const form = new URLSearchParams(options?.body ?? '');
    this.requests.push(form);
    if (url.includes('/devicecode')) {
      return respond(200, {
        device_code: 'device',
        user_code: 'ABCD',
        verification_uri: 'https://login.microsoft.com/device',
        expires_in: 900,
        interval: 0,
        message: 'Open https://login.microsoft.com/device and enter ABCD.',
      });
    }
    return this.token(form);
  }

  private token<T>(form: URLSearchParams): Promise<NetworkResponse<T>> {
    if (this.failure !== null) return refuse(this.failure);
    const wanted = (form.get('scope') ?? '').split(' ').filter((scope) => /^[A-Z]/.test(scope));
    const missing = wanted.filter((scope) => !this.approved.has(scope));
    if (missing.length > 0) return refuse('65001');
    const holder = this.holders.get(form.get('refresh_token') ?? '') ?? this.person;
    return respond(200, this.issue(holder, wanted, this.nonces.get(form.get('code') ?? '')));
  }

  private issue(user: FakeUser, scopes: readonly string[], nonce: string | undefined): object {
    this.serial += 1;
    const refreshToken = `refresh-${this.serial}`;
    this.holders.set(refreshToken, user);
    const claims = {
      tid: user.tenant,
      oid: user.id,
      sub: user.id,
      preferred_username: user.username,
      iss: `https://login.microsoftonline.com/${user.tenant}/v2.0`,
      ...(nonce ? { nonce } : {}),
    };
    return {
      token_type: 'Bearer',
      scope: scopes.join(' '),
      expires_in: 3600,
      access_token: encode({ tenant: user.tenant, user: user.id, scopes, serial: this.serial } satisfies FakeTokenClaims),
      refresh_token: refreshToken,
      id_token: `${encode({ alg: 'none' })}.${encode(claims)}.x`,
      client_info: encode({ uid: user.id, utid: user.tenant }),
    };
  }
}

function refuse<T>(number: string): Promise<NetworkResponse<T>> {
  const error = number === '65001' ? 'interaction_required' : 'invalid_grant';
  return respond(400, { error, error_description: `AADSTS${number}: for secret.person@example.com`, error_codes: [Number(number)] });
}

function respond<T>(status: number, body: object): Promise<NetworkResponse<T>> {
  return Promise.resolve({ status, headers: {}, body: body as T });
}
