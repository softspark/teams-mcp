// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { FeatureName, Profile } from '../config/schema.js';
import type { ErrorDetails } from '../errors/index.js';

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
const ALWAYS_ADMIN_SCOPES: readonly string[] = ['ChannelMessage.Read.All'];

/** Also blocked for users where Microsoft manages the consent settings, the default of a new tenant. */
const USUALLY_ADMIN_SCOPES: readonly string[] = ['Chat.Read'];

/** Everything the switched-on features need, and nothing else. */
export function scopesOf(profile: Pick<Profile, 'features'>): string[] {
  const enabled = (Object.keys(FEATURE_SCOPES) as FeatureName[]).filter((name) => profile.features[name]);
  return [...BASE_SCOPES, ...enabled.flatMap((name) => FEATURE_SCOPES[name])];
}

/** Who can approve a permission. "usually" because each organization decides about its own consent settings. */
export type Approver = 'administrator' | 'usually_administrator' | 'usually_user';

/** For several permissions the answer is whoever can approve all of them. */
export function whoApproves(scopes: readonly string[]): Approver {
  if (scopes.some((scope) => ALWAYS_ADMIN_SCOPES.includes(scope))) return 'administrator';
  return scopes.some((scope) => USUALLY_ADMIN_SCOPES.includes(scope)) ? 'usually_administrator' : 'usually_user';
}

/** What an error CONSENT_MISSING says for a program. */
export function consentDetails(scopes: readonly string[]): ErrorDetails {
  return { missing_permissions: scopes, approved_by: whoApproves(scopes) };
}
