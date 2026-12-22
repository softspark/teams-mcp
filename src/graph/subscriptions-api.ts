// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { z } from 'zod';

import type { GraphClient } from './client.js';
import { limits } from './rate-limiter.js';

const SubscriptionSchema = z.object({
  id: z.guid().toLowerCase(),
  resource: z.string(),
  notificationUrl: z.string().nullish(),
  expirationDateTime: z.iso.datetime({ offset: true }),
  encryptionCertificateId: z.string().nullish(),
});
export type Subscription = z.infer<typeof SubscriptionSchema>;

const PageSchema = z.object({ value: z.array(SubscriptionSchema), '@odata.nextLink': z.string().optional() });

export interface Certificate {
  readonly id: string;
  readonly certificate: string;
}

export interface NewSubscription {
  readonly userId: string;
  readonly notificationUrl: string;
  readonly lifecycleNotificationUrl: string;
  readonly clientState: string;
  readonly expiresAt: string;
  readonly encryption: Certificate;
}

export interface Dated<T> {
  readonly data: T;
  readonly serverTime: Date;
}

const LIMITS = [limits.perUser('subscriptions')];
/**
 * Microsoft delivers only while the access token of the last create or renew
 * call is valid, so these calls take a new one instead of one that is about to end.
 */
const COMMON = { scopes: ['Chat.Read'], limits: LIMITS, freshToken: true } as const;

/** Change notifications for all chats of the signed-in user. */
export class SubscriptionsApi {
  constructor(private readonly client: GraphClient) {}

  async create(input: NewSubscription): Promise<Dated<Subscription>> {
    return this.client.post({
      ...COMMON,
      path: '/subscriptions',
      schema: SubscriptionSchema,
      writes: true,
      body: {
        changeType: 'created,updated,deleted',
        resource: `/users/${input.userId}/chats/getAllMessages`,
        notificationUrl: input.notificationUrl,
        lifecycleNotificationUrl: input.lifecycleNotificationUrl,
        clientState: input.clientState,
        expirationDateTime: input.expiresAt,
        includeResourceData: true,
        encryptionCertificate: input.encryption.certificate,
        encryptionCertificateId: input.encryption.id,
        latestSupportedTlsVersion: 'v1_2',
      },
    });
  }

  /** Moves the end and refreshes the authorization in one step. With `encryption` it also changes the certificate. */
  async renew(id: string, expiresAt: string, encryption?: Certificate): Promise<Dated<Subscription>> {
    return this.client.patch({
      ...COMMON,
      path: `/subscriptions/${id}`,
      schema: SubscriptionSchema,
      body: {
        expirationDateTime: expiresAt,
        ...(encryption ? { encryptionCertificate: encryption.certificate, encryptionCertificateId: encryption.id } : {}),
      },
    });
  }

  async delete(id: string): Promise<void> {
    await this.client.delete({ scopes: COMMON.scopes, limits: LIMITS, path: `/subscriptions/${id}`, schema: z.unknown() });
  }

  /** Subscriptions this application made for the signed-in user. */
  async list(): Promise<readonly Subscription[]> {
    const found: Subscription[] = [];
    let path: string | undefined = '/subscriptions';
    while (path !== undefined) {
      const page: Dated<z.infer<typeof PageSchema>> = await this.client.get({
        scopes: COMMON.scopes,
        limits: LIMITS,
        path,
        schema: PageSchema,
      });
      found.push(...page.data.value);
      const link: string | undefined = page.data['@odata.nextLink'];
      path = link === undefined ? undefined : this.client.nextPath(link);
    }
    return found;
  }
}
