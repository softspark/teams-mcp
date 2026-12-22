// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { KeyObject } from 'node:crypto';
import { createPublicKey, verify } from 'node:crypto';

import { z } from 'zod';

/** Microsoft's signing keys of the public cloud. Source: kb/reference/change-notifications.md */
export const MICROSOFT_KEYS_URL = 'https://login.microsoftonline.com/common/discovery/v2.0/keys';
/** Application id of the service that sends change notifications. */
const PUBLISHER = '0bf30f3b-4a52-48df-9a82-234910c4a086';

const REFRESH_MS = 3_600_000;
/** An unknown key may ask for a refresh this often at most. */
const REFRESH_UNKNOWN_MS = 300_000;
/** Microsoft waits 3 seconds for the answer to a notification. */
const FETCH_TIMEOUT_MS = 2000;
const CLOCK_SKEW_S = 300;
const MAX_TOKEN_LENGTH = 16_384;

const KeysSchema = z.object({
  keys: z
    .array(z.object({ kty: z.string(), kid: z.string(), n: z.string().optional(), e: z.string().optional(), issuer: z.string().optional() }))
    .max(1000),
});
const HeaderSchema = z.object({ alg: z.literal('RS256'), kid: z.string().max(200) });
const ClaimsSchema = z.object({
  aud: z.string(),
  iss: z.string(),
  tid: z.string(),
  ver: z.enum(['1.0', '2.0']),
  exp: z.number(),
  nbf: z.number().optional(),
  appid: z.string().optional(),
  azp: z.string().optional(),
});

/** Microsoft's keys could not be read; the caller should ask the sender to try again. */
export class KeysUnavailable extends Error {}

interface SigningKey {
  readonly key: KeyObject;
  readonly issuer: string;
}

export interface Audience {
  readonly tenant_id: string;
  readonly client_id: string;
}

export class ValidationTokens {
  private keys = new Map<string, SigningKey>();
  private lastAttempt = Number.NEGATIVE_INFINITY;
  private lastSuccess = Number.NEGATIVE_INFINITY;
  private pending: Promise<void> | null = null;

  constructor(
    private readonly url: string,
    private readonly now: () => number,
  ) {}

  /** True when Microsoft issued every token to its notification service, for this application and organization. */
  async areValid(tokens: readonly string[], audience: Audience): Promise<boolean> {
    if (tokens.length === 0) return false;
    for (const token of tokens) if (!(await this.isValid(token, audience))) return false;
    return true;
  }

  /** Keeps the last good keys when Microsoft cannot be reached. */
  async refresh(): Promise<void> {
    this.pending ??= this.load().finally(() => (this.pending = null));
    await this.pending;
  }

  private async isValid(token: string, audience: Audience): Promise<boolean> {
    const parts = token.split('.');
    const [head, body, signature] = parts;
    if (token.length > MAX_TOKEN_LENGTH || parts.length !== 3 || !head || !body || !signature) return false;
    const header = HeaderSchema.safeParse(decodePart(head));
    const claims = ClaimsSchema.safeParse(decodePart(body));
    // Claims first: they cost nothing, and a stranger cannot make this service fetch keys.
    if (!header.success || !claims.success || !this.claimsFit(claims.data, audience)) return false;
    const signingKey = await this.find(header.data.kid);
    if (!signingKey || !issuesFor(signingKey.issuer, audience.tenant_id)) return false;
    return verify('RSA-SHA256', Buffer.from(`${head}.${body}`), signingKey.key, Buffer.from(signature, 'base64url'));
  }

  private claimsFit(claims: z.infer<typeof ClaimsSchema>, audience: Audience): boolean {
    const seconds = this.now() / 1000;
    const tenant = audience.tenant_id.toLowerCase();
    const issuer = claims.ver === '1.0' ? `https://sts.windows.net/${tenant}/` : `https://login.microsoftonline.com/${tenant}/v2.0`;
    const caller = claims.ver === '1.0' ? claims.appid : claims.azp;
    return (
      claims.aud.toLowerCase() === audience.client_id.toLowerCase() &&
      claims.tid.toLowerCase() === tenant &&
      claims.iss.toLowerCase() === issuer &&
      caller?.toLowerCase() === PUBLISHER &&
      claims.exp + CLOCK_SKEW_S > seconds &&
      (claims.nbf ?? 0) - CLOCK_SKEW_S < seconds
    );
  }

  private async find(kid: string): Promise<SigningKey | undefined> {
    const now = this.now();
    const wait = this.keys.has(kid) || this.keys.size === 0 ? 0 : REFRESH_UNKNOWN_MS;
    const isStale = now - this.lastSuccess > REFRESH_MS;
    const mayAsk = now - this.lastAttempt > Math.max(wait, this.keys.size === 0 ? 1000 : 60_000);
    if ((isStale || !this.keys.has(kid)) && mayAsk) await this.refresh();
    if (this.keys.size === 0) throw new KeysUnavailable();
    return this.keys.get(kid);
  }

  private async load(): Promise<void> {
    this.lastAttempt = this.now();
    try {
      const response = await fetch(this.url, { redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!response.ok) return;
      const { keys } = KeysSchema.parse(await response.json());
      const usable = keys.filter((key) => key.kty === 'RSA' && key.n !== undefined && key.e !== undefined);
      if (usable.length === 0) return;
      this.keys = new Map(
        usable.map(({ kid, kty, n, e, issuer }) => [
          kid,
          { key: createPublicKey({ key: { kty, n: n ?? '', e: e ?? '' }, format: 'jwk' }), issuer: issuer ?? '' },
        ]),
      );
      this.lastSuccess = this.now();
    } catch {
      // The old keys stay in use; without any, `find` says so.
    }
  }
}

/** A key names the organization it signs for, or carries a placeholder for any. */
function issuesFor(issuer: string, tenant: string): boolean {
  return issuer.includes('{tenantid}') || issuer.toLowerCase().includes(`/${tenant.toLowerCase()}/`);
}

function decodePart(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf-8'));
  } catch {
    return null;
  }
}
