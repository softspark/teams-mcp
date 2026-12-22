// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { INetworkModule, NetworkRequestOptions, NetworkResponse } from '@azure/msal-node';
import { AuthError } from '@azure/msal-node';

/** Error codes of this module, next to the ones of the sign-in library. */
export const SERVICE_FAILED = 'service_failed';
/** The error message is the number of seconds to wait. */
export const SERVICE_THROTTLED = 'service_throttled';

const TIMEOUT_MS = 30_000;
const DEFAULT_WAIT_SECONDS = 60;

/**
 * Network of the sign-in library, instead of its own. That one waits for an
 * answer without a limit, which would block a server that runs for hours, and
 * it does not say afterwards whether the service was busy or refused the user.
 */
export class SignInNetwork implements INetworkModule {
  private blockedUntil = 0;

  constructor(
    private readonly now: () => number,
    private readonly fetch: typeof globalThis.fetch = globalThis.fetch,
  ) {}

  async sendGetRequestAsync<T>(url: string, options?: NetworkRequestOptions): Promise<NetworkResponse<T>> {
    return this.request(url, 'GET', options);
  }

  async sendPostRequestAsync<T>(url: string, options?: NetworkRequestOptions): Promise<NetworkResponse<T>> {
    return this.request(url, 'POST', options);
  }

  private async request<T>(url: string, method: string, options: NetworkRequestOptions = {}): Promise<NetworkResponse<T>> {
    const wait = Math.ceil((this.blockedUntil - this.now()) / 1000);
    if (wait > 0) throw throttled(wait);
    let status: number;
    let headers: Headers;
    let text: string;
    try {
      const response = await this.fetch(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...(options.headers ? { headers: options.headers } : {}),
        ...(method === 'POST' ? { body: options.body ?? '' } : {}),
      });
      ({ status, headers } = response);
      text = await response.text();
    } catch {
      throw new AuthError('network_error', '');
    }
    if (status === 429) {
      const seconds = Number(headers.get('retry-after')) || DEFAULT_WAIT_SECONDS;
      this.blockedUntil = this.now() + seconds * 1000;
      throw throttled(seconds);
    }
    if (status >= 500) throw new AuthError(SERVICE_FAILED, '');
    return { status, headers: Object.fromEntries(headers), body: parse<T>(text) };
  }
}

function throttled(seconds: number): AuthError {
  return new AuthError(SERVICE_THROTTLED, '', String(seconds));
}

function parse<T>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    // A page of a proxy or of a hotel network, not of Microsoft.
    throw new AuthError('network_error', '');
  }
}
