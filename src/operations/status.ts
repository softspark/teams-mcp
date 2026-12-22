// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { TokenSource } from '../auth/authenticator.js';
import type { Approver } from '../auth/scopes.js';
import { BASE_SCOPES, FEATURE_SCOPES, whoApproves } from '../auth/scopes.js';
import type { FeatureName, Profile } from '../config/schema.js';
import { FEATURE_NAMES } from '../config/schema.js';
import { cleanLabel } from '../content/sanitize.js';
import type { ErrorCode } from '../errors/index.js';
import { isTeamsMcpError } from '../errors/index.js';
import type { LiveStatus } from './live-status.js';
import { liveStatus } from './live-status.js';
import type { LiveLink } from './session.js';

export interface FeatureStatus {
  readonly state: 'works' | 'off' | 'missing';
  readonly missing_permissions?: readonly string[];
  /** Who can approve all of them. */
  readonly approved_by?: Approver;
  /** Why it does not work, when the reason is not a missing permission. */
  readonly problem?: string;
  readonly problem_code?: ErrorCode;
}

export interface ProfileStatus {
  readonly profile: string;
  readonly language: string;
  readonly signed_in: boolean;
  readonly account?: string;
  readonly limited_to_chats?: number;
  readonly left_out_chats?: number;
  /** Page for an administrator, when a permission is missing. */
  readonly approval_url?: string;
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
    ...(profile.blocked_chats ? { left_out_chats: profile.blocked_chats.length } : {}),
    ...(isConsentMissing(features) ? { approval_url: adminConsentUrl(profile) } : {}),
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
      if (error.code !== 'CONSENT_MISSING') {
        return { state: 'missing', problem: `${error.code}: ${error.message}`, problem_code: error.code };
      }
      missing.push(scope);
    }
  }
  if (missing.length === 0) return { state: 'works' };
  return { state: 'missing', missing_permissions: missing, approved_by: whoApproves(missing) };
}

function isConsentMissing(features: Readonly<Record<string, FeatureStatus>>): boolean {
  return Object.values(features).some((feature) => feature.missing_permissions);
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
    for (const scope of feature.missing_permissions ?? []) lines.push(`  ${scope}: ${APPROVERS[whoApproves([scope])]}`);
  }
  if (status.approval_url) {
    lines.push(`An administrator approves for the whole organization here: ${status.approval_url}`);
    lines.push(`After the approval run: teams-mcp login --profile ${profile.name}`);
  }
  return { ok, lines };
}

const APPROVERS: Readonly<Record<Approver, string>> = {
  administrator: 'an administrator always has to approve this one',
  usually_administrator: 'most organizations let only an administrator approve this one',
  usually_user: 'the user can usually approve this one at sign-in, unless the organization forbids it',
};
