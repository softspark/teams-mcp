// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { X509Certificate } from 'node:crypto';

import type { FakeRequest } from './graph.js';
import { Refusal } from './graph.js';

export interface FakeSubscription {
  id: string;
  readonly tenant: string;
  readonly user: string;
  readonly resource: string;
  readonly changeType: string;
  readonly notificationUrl: string;
  readonly lifecycleNotificationUrl: string;
  readonly clientState: string;
  expirationDateTime: string;
  encryptionCertificate: string;
  encryptionCertificateId: string;
}

const HOUR = 3_600_000;

/** `/subscriptions` with the rules of Microsoft's pages: handshake, one per resource, at most three days. */
export class FakeSubscriptions {
  active: FakeSubscription[] = [];
  /** How Microsoft reaches the outside world. */
  outside: typeof fetch = () => Promise.reject(new Error('nothing is reachable'));
  /** Microsoft's pages disagree on whether a certificate can be changed. */
  canChangeCertificate = true;
  private serial = 0;

  constructor(private readonly now: () => number) {}

  async handle(request: FakeRequest): Promise<object> {
    if (!request.claims.scopes.includes('Chat.Read')) throw new Refusal(403, 'Forbidden');
    this.active = this.active.filter((item) => Date.parse(item.expirationDateTime) > this.now());
    const mine = this.active.filter((item) => item.tenant === request.claims.tenant && item.user === request.claims.user);
    const id = request.path.split('/')[2];
    if (id === undefined) return request.method === 'POST' ? this.create(request, mine) : { value: mine.map(describe) };
    const found = mine.find((item) => item.id === id);
    if (!found) throw new Refusal(404, 'ResourceNotFound');
    if (request.method === 'DELETE') this.active = this.active.filter((item) => item !== found);
    else this.change(found, request.body as Partial<FakeSubscription>);
    return describe(found);
  }

  private async create(request: FakeRequest, mine: readonly FakeSubscription[]): Promise<object> {
    const body = request.body as FakeSubscription & { includeResourceData: boolean };
    if (body.resource !== `/users/${request.claims.user}/chats/getAllMessages`) throw new Refusal(403, 'Forbidden');
    if (mine.some((item) => item.resource === body.resource)) throw new Refusal(409, 'Conflict');
    if (body.clientState.length > 128 || !body.includeResourceData) throw new Refusal(400, 'InvalidRequest');
    this.checkExpiry(body.expirationDateTime);
    new X509Certificate(Buffer.from(body.encryptionCertificate, 'base64'));
    for (const url of [body.notificationUrl, body.lifecycleNotificationUrl]) await this.shakeHands(url);
    this.serial += 1;
    const created: FakeSubscription = {
      ...body,
      id: `cccccccc-0000-4000-8000-${String(this.serial).padStart(12, '0')}`,
      tenant: request.claims.tenant,
      user: request.claims.user,
    };
    this.active.push(created);
    return describe(created);
  }

  private change(found: FakeSubscription, body: Partial<FakeSubscription>): void {
    if (body.expirationDateTime === undefined) throw new Refusal(400, 'InvalidRequest');
    this.checkExpiry(body.expirationDateTime);
    found.expirationDateTime = body.expirationDateTime;
    if (!this.canChangeCertificate || body.encryptionCertificate === undefined) return;
    found.encryptionCertificate = body.encryptionCertificate;
    found.encryptionCertificateId = body.encryptionCertificateId ?? '';
  }

  private checkExpiry(time: string): void {
    if (Date.parse(time) > this.now() + 72 * HOUR) throw new Refusal(400, 'InvalidRequest');
  }

  private async shakeHands(url: string): Promise<void> {
    const token = 'Validation: Testing client application reachability for subscription Request-Id: 1/2+3';
    const query = new URLSearchParams({ validationToken: token });
    const response = await this.outside(`${url}?${query}`, { method: 'POST', headers: { 'content-type': 'text/plain; charset=utf-8' } });
    const isRight = response.status === 200 && /^text\/plain/.test(response.headers.get('content-type') ?? '');
    if (!isRight || (await response.text()) !== token) throw new Refusal(400, 'ValidationError');
  }
}

/** Microsoft never returns the client state. */
function describe(item: FakeSubscription): object {
  const { clientState: _clientState, tenant: _tenant, user: _user, encryptionCertificate: _certificate, ...rest } = item;
  return { ...rest, clientState: null };
}
