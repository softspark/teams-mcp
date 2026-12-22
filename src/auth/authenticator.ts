// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { AccountInfo, AuthenticationResult } from '@azure/msal-node';
import { LogLevel, PublicClientApplication } from '@azure/msal-node';

import type { Profile } from '../config/schema.js';
import { TeamsMcpError } from '../errors/index.js';
import { toAuthError } from './auth-errors.js';
import type { PastedLogin } from './pasted-login.js';
import { signInByAddress } from './pasted-login.js';
import { consentDetails, scopesOf } from './scopes.js';
import { SignInNetwork } from './sign-in-network.js';
import { FileTokenCache, tokenCachePath } from './token-cache.js';

/** Who a profile is signed in as. */
export interface Identity {
  readonly userId: string;
  readonly tenantId: string;
  readonly username: string;
}

export interface AccessToken {
  readonly token: string;
  readonly identity: Identity;
}

/** What the rest of the server needs from the sign-in. */
export interface TokenSource {
  identity(): Promise<Identity>;
  token(scopes: readonly string[], options?: { forceRefresh?: boolean }): Promise<AccessToken>;
}

export type LoginMethod =
  | { readonly kind: 'browser'; readonly openBrowser: (url: string) => Promise<void> }
  | { readonly kind: 'device_code'; readonly show: (message: string) => void }
  | PastedLogin;

export interface AuthenticatorOptions {
  readonly tokenDirectory: string;
  readonly now: () => number;
  /** Tests replace Microsoft's sign-in service. */
  readonly fetch?: typeof fetch;
}

/** Sign-in of one profile: its own MSAL client, its own cache file, its own organization. */
export class Authenticator implements TokenSource {
  private readonly client: PublicClientApplication;
  private readonly cache: FileTokenCache;

  constructor(
    private readonly profile: Profile,
    private readonly options: AuthenticatorOptions,
  ) {
    this.cache = new FileTokenCache(tokenCachePath(options.tokenDirectory, profile.name));
    this.client = new PublicClientApplication({
      auth: {
        clientId: profile.client_id,
        authority: `https://login.microsoftonline.com/${profile.tenant_id}`,
      },
      cache: { cachePlugin: this.cache },
      system: {
        networkClient: new SignInNetwork(options.now, options.fetch),
        // The library's own log lines could name accounts; nothing is logged.
        loggerOptions: { logLevel: LogLevel.Error, piiLoggingEnabled: false, loggerCallback: () => undefined },
      },
    });
  }

  async login(method: LoginMethod): Promise<Identity> {
    try {
      return await this.acceptAccount(await this.acquire(method));
    } catch (error) {
      throw toAuthError(error, scopesOf(this.profile));
    }
  }

  private async acquire(method: LoginMethod): Promise<AuthenticationResult | null> {
    const scopes = scopesOf(this.profile);
    if (method.kind === 'device_code') {
      return this.client.acquireTokenByDeviceCode({ scopes, deviceCodeCallback: (response) => method.show(response.message) });
    }
    const request = { scopes, ...(this.profile.account ? { loginHint: this.profile.account } : { prompt: 'select_account' }) };
    if (method.kind === 'pasted') return signInByAddress(this.client, request, method, this.options.now);
    return this.client.acquireTokenInteractive({
      ...request,
      openBrowser: method.openBrowser,
      successTemplate: 'Signed in. You can close this window and return to the terminal.',
      errorTemplate: 'The sign-in did not work. Return to the terminal for the reason.',
    });
  }

  async logout(): Promise<void> {
    await this.cache.clear();
  }

  async identity(): Promise<Identity> {
    return toIdentity(await this.account());
  }

  async token(scopes: readonly string[], options: { forceRefresh?: boolean } = {}): Promise<AccessToken> {
    const account = await this.account();
    let result: AuthenticationResult;
    try {
      result = await this.client.acquireTokenSilent({
        account,
        scopes: [...scopes],
        forceRefresh: options.forceRefresh ?? false,
      });
    } catch (error) {
      throw toAuthError(error, scopes);
    }
    const missing = missingScopes(scopes, result.scopes);
    if (missing.length > 0) {
      throw new TeamsMcpError('CONSENT_MISSING', `Not approved yet: ${missing.join(', ')}. Run "teams-mcp doctor".`, consentDetails(missing));
    }
    return { token: result.accessToken, identity: toIdentity(account) };
  }

  /** The cached account, and only when it belongs to this profile's organization and user. */
  private async account(): Promise<AccountInfo> {
    const accounts = await this.client.getTokenCache().getAllAccounts();
    const account = accounts.find((candidate) => this.belongsHere(candidate));
    if (account) return account;
    throw new TeamsMcpError(
      'NOT_SIGNED_IN',
      `Profile "${this.profile.name}" is not signed in. The user has to run: teams-mcp login --profile ${this.profile.name}`,
      { profile: this.profile.name },
    );
  }

  private belongsHere(account: AccountInfo): boolean {
    if (account.tenantId.toLowerCase() !== this.profile.tenant_id.toLowerCase()) return false;
    const expected = this.profile.account;
    return expected === undefined || account.username.toLowerCase() === expected.toLowerCase();
  }

  private async acceptAccount(result: AuthenticationResult | null): Promise<Identity> {
    const account = result?.account;
    if (!account) throw new TeamsMcpError('SIGN_IN_FAILED', 'The sign-in returned no account.');
    if (!this.belongsHere(account)) {
      await this.client.getTokenCache().removeAccount(account);
      throw new TeamsMcpError(
        'WRONG_ACCOUNT',
        'The account that signed in is not the one of this profile, or belongs to another organization. Nothing was kept.',
        { profile: this.profile.name },
      );
    }
    return toIdentity(account);
  }
}

function toIdentity(account: AccountInfo): Identity {
  return { userId: account.localAccountId, tenantId: account.tenantId, username: account.username };
}

function missingScopes(wanted: readonly string[], granted: readonly string[]): string[] {
  const have = new Set(granted.map((scope) => scope.replace(/^https:\/\/graph\.microsoft\.com\//i, '').toLowerCase()));
  return wanted.filter((scope) => !have.has(scope.toLowerCase()));
}
