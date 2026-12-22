// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { KeyObject } from 'node:crypto';
import { constants, createCipheriv, createHmac, generateKeyPairSync, publicEncrypt, randomBytes, sign, X509Certificate } from 'node:crypto';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { FakeSubscription } from './subscriptions.js';

export const PUBLISHER_ID = '0bf30f3b-4a52-48df-9a82-234910c4a086';

export interface TokenOverrides {
  readonly header?: Record<string, unknown>;
  readonly claims?: Record<string, unknown>;
  readonly key?: KeyObject;
}

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Microsoft's service that sends notifications: its signing key, its tokens and its encryption. */
export class FakePublisher {
  readonly keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  /** What the key endpoint answers with; tests break it. */
  keysStatus = 200;
  issuer = 'https://login.microsoftonline.com/{tenantid}/v2.0';
  private readonly server: Server;

  constructor(private readonly now: () => number) {
    this.server = createServer((_request, response) => {
      response.writeHead(this.keysStatus, { 'content-type': 'application/json' });
      const jwk = this.keys.publicKey.export({ format: 'jwk' });
      response.end(JSON.stringify({ keys: [{ ...jwk, use: 'sig', kid: 'key-1', issuer: this.issuer }] }));
    });
  }

  get keysUrl(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/keys`;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  token(tenant: string, client: string, overrides: TokenOverrides = {}): string {
    const seconds = Math.floor(this.now() / 1000);
    const claims = {
      aud: client,
      iss: `https://sts.windows.net/${tenant}/`,
      tid: tenant,
      ver: '1.0',
      appid: PUBLISHER_ID,
      nbf: seconds - 60,
      exp: seconds + 3600,
      ...overrides.claims,
    };
    const signed = `${encode({ typ: 'JWT', alg: 'RS256', kid: 'key-1', ...overrides.header })}.${encode(claims)}`;
    return `${signed}.${sign('RSA-SHA256', Buffer.from(signed), overrides.key ?? this.keys.privateKey).toString('base64url')}`;
  }
}

/** Encrypts as described on "Change notifications with resource data". */
export function encryptFor(subscription: Pick<FakeSubscription, 'encryptionCertificate' | 'encryptionCertificateId'>, message: object) {
  const symmetric = randomBytes(32);
  const cipher = createCipheriv('aes-256-cbc', symmetric, symmetric.subarray(0, 16));
  const data = Buffer.concat([cipher.update(JSON.stringify(message)), cipher.final()]);
  const { publicKey } = new X509Certificate(Buffer.from(subscription.encryptionCertificate, 'base64'));
  const padding = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' };
  return {
    data: data.toString('base64'),
    dataSignature: createHmac('sha256', symmetric).update(data).digest('base64'),
    dataKey: publicEncrypt({ key: publicKey, ...padding }, symmetric).toString('base64'),
    encryptionCertificateId: subscription.encryptionCertificateId,
    encryptionCertificateThumbprint: 'ABCDEF',
  };
}
