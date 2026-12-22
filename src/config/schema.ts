// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { z } from 'zod';

export const PROFILE_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const CHAT_ID = /^19:[A-Za-z0-9_.@-]{1,250}$/;

const FeaturesSchema = z.strictObject({
  send: z.boolean().default(true),
  people: z.boolean().default(true),
  channels: z.boolean().default(false),
  channel_send: z.boolean().default(false),
});

/** An origin with an optional path, always https: the key of the mailbox travels there. */
const RelayUrlSchema = z
  .url({ protocol: /^https$/, error: 'the address of a relay starts with https://' })
  .refine((url) => /^https:\/\/[^/?#@\\]+(\/[\w.~-]+)*$/.test(url), 'only host and path, without a slash at the end');

export const RelaySchema = z.strictObject({ url: RelayUrlSchema, mailbox: z.string().regex(/^[a-z0-9]{16,64}$/) });

export const ProfileSchema = z.strictObject({
  /** Directory (tenant) ID. A GUID on purpose: "common" would let any organization sign in. */
  tenant_id: z.guid(),
  /** Application (client) ID. */
  client_id: z.guid(),
  /** User name of the account that signed in; written by `login`. */
  account: z.string().min(1).optional(),
  /** Language to write in, for the client's benefit. */
  language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/).default('en'),
  features: FeaturesSchema.prefault({}),
  /** When set, no other chat can be read or written. */
  allowed_chats: z.array(z.string().regex(CHAT_ID)).optional(),
  /** Chats that are never read or written, also when `allowed_chats` names them. */
  blocked_chats: z.array(z.string().regex(CHAT_ID)).optional(),
  /** Chats without a new message for this many days are left out of get_changes. */
  watch_days: z.number().int().min(1).max(365).default(30),
  /** Relay that receives change notifications; written by `teams-mcp relay set`. */
  relay: RelaySchema.optional(),
});

export const ConfigSchema = z
  .strictObject({
    default_profile: z.string().optional(),
    profiles: z.record(z.string().regex(PROFILE_NAME), ProfileSchema),
  })
  .refine((config) => config.default_profile === undefined || Object.hasOwn(config.profiles, config.default_profile), {
    message: 'default_profile names a profile that does not exist',
  });

export type ProfileConfig = z.infer<typeof ProfileSchema>;
export type Config = z.infer<typeof ConfigSchema>;
export type FeatureName = keyof ProfileConfig['features'];

export const FEATURE_NAMES = Object.keys(FeaturesSchema.shape) as readonly FeatureName[];

/** A profile together with its name. */
export interface Profile extends ProfileConfig {
  readonly name: string;
}
