// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { FeatureName, Profile } from '../config/schema.js';

/**
 * Delegated Microsoft Graph permissions, least privilege first.
 * Sources: kb/reference/microsoft-graph-facts.md
 */
export const BASE_SCOPES = ['User.Read', 'Chat.Read'] as const;

export const FEATURE_SCOPES: Readonly<Record<FeatureName, readonly string[]>> = {
  send: ['ChatMessage.Send'],
  people: ['User.ReadBasic.All'],
  channels: ['Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All'],
  channel_send: ['ChannelMessage.Send'],
};

/** Permissions the reference page marks "AdminConsentRequired: Yes". */
export const ALWAYS_ADMIN_SCOPES: readonly string[] = ['ChannelMessage.Read.All'];

/** Also blocked for users where Microsoft manages the consent settings, the default of a new tenant. */
export const USUALLY_ADMIN_SCOPES: readonly string[] = ['Chat.Read'];

/** Everything the switched-on features need, and nothing else. */
export function scopesOf(profile: Pick<Profile, 'features'>): string[] {
  const enabled = (Object.keys(FEATURE_SCOPES) as FeatureName[]).filter((name) => profile.features[name]);
  return [...BASE_SCOPES, ...enabled.flatMap((name) => FEATURE_SCOPES[name])];
}
