// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { TokenSource } from '../auth/authenticator.js';
import { ALWAYS_ADMIN_SCOPES, BASE_SCOPES, FEATURE_SCOPES, USUALLY_ADMIN_SCOPES } from '../auth/scopes.js';
import type { FeatureName, Profile } from '../config/schema.js';
import { FEATURE_NAMES } from '../config/schema.js';
import { cleanLabel } from '../content/sanitize.js';
import { isTeamsMcpError } from '../errors/index.js';
import type { LiveStatus } from './live-status.js';
import { liveStatus } from './live-status.js';
import type { LiveLink } from './session.js';

export interface FeatureStatus {
  readonly state: 'works' | 'off' | 'missing';
  readonly missing_permissions?: readonly string[];
  /** Why it does not work, when the reason is not a missing permission. */
  readonly problem?: string;
}

export interface ProfileStatus {
  readonly profile: string;
  readonly language: string;
  readonly signed_in: boolean;
  readonly account?: string;
  readonly limited_to_chats?: number;
  readonly live_messages: LiveStatus;
  readonly features: Readonly<Record<'read' | FeatureName, FeatureStatus>>;
}

/** Asks for each permission on its own: one missing consent must not hide that the rest works. */
export async function profileStatus(
  profile: Profile,
  tokens: TokenSource,
  live: LiveLink | null,
  now: number,
): Promise<ProfileStatus> {
  const identity = await tokens.identity().catch(() => null);
  const features: Record<string, FeatureStatus> = { read: await check(tokens, BASE_SCOPES) };
  for (const name of FEATURE_NAMES) {
    features[name] = profile.features[name] ? await check(tokens, FEATURE_SCOPES[name]) : { state: 'off' };
  }
  return {
    profile: profile.name,
    language: profile.language,
    signed_in: identity !== null,
    ...(identity ? { account: cleanLabel(identity.username) } : {}),
    ...(profile.allowed_chats ? { limited_to_chats: profile.allowed_chats.length } : {}),
    live_messages: await liveStatus(live, now),
    features: features as ProfileStatus['features'],
  };
}

async function check(tokens: TokenSource, scopes: readonly string[]): Promise<FeatureStatus> {
  const missing: string[] = [];
  for (const scope of scopes) {
    try {
      await tokens.token([scope]);
    } catch (error) {
      if (!isTeamsMcpError(error)) throw error;
      if (error.code !== 'CONSENT_MISSING') return { state: 'missing', problem: `${error.code}: ${error.message}` };
      missing.push(scope);
    }
  }
  return missing.length === 0 ? { state: 'works' } : { state: 'missing', missing_permissions: missing };
}

/** The page on which an administrator approves the permissions configured in the registration. */
export function adminConsentUrl(profile: Pick<Profile, 'tenant_id' | 'client_id'>): string {
  return `https://login.microsoftonline.com/${profile.tenant_id}/adminconsent?client_id=${profile.client_id}`;
}

export interface Diagnosis {
  readonly ok: boolean;
  readonly lines: readonly string[];
}

/** Says in plain words what works, what does not, and who can fix it. */
export function diagnose(profile: Profile, status: ProfileStatus): Diagnosis {
  const lines: string[] = [];
  if (!status.signed_in) {
    lines.push(`Not signed in. Run: teams-mcp login --profile ${profile.name}`);
    return { ok: false, lines };
  }
  lines.push(`Signed in as ${status.account ?? 'unknown'}.`);
  let ok = true;
  for (const [name, feature] of Object.entries(status.features)) {
    lines.push(`${name}: ${feature.state}${feature.problem ? ` (${feature.problem})` : ''}`);
    if (feature.state !== 'missing') continue;
    ok = false;
    for (const scope of feature.missing_permissions ?? []) lines.push(`  ${scope}: ${whoApproves(scope)}`);
  }
  const isConsentMissing = Object.values(status.features).some((feature) => feature.missing_permissions);
  if (isConsentMissing) {
    lines.push(`An administrator approves for the whole organization here: ${adminConsentUrl(profile)}`);
    lines.push(`After the approval run: teams-mcp login --profile ${profile.name}`);
  }
  return { ok, lines };
}

function whoApproves(scope: string): string {
  if (ALWAYS_ADMIN_SCOPES.includes(scope)) return 'an administrator always has to approve this one';
  if (USUALLY_ADMIN_SCOPES.includes(scope)) return 'most organizations let only an administrator approve this one';
  return 'the user can usually approve this one at sign-in, unless the organization forbids it';
}
