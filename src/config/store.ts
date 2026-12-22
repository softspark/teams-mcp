// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { z } from 'zod';

import { InvalidInputError, TeamsMcpError } from '../errors/index.js';
import { readIfExists, writePrivateFile } from './files.js';
import type { Config, FeatureName, Profile, ProfileConfig } from './schema.js';
import { ConfigSchema, PROFILE_NAME, ProfileSchema } from './schema.js';

const EMPTY: Config = { profiles: {} };

/** Reads and changes config.json. Reads the file each time: a running server sees CLI changes. */
export class ConfigStore {
  constructor(private readonly path: string) {}

  async load(): Promise<Config> {
    const text = await readIfExists(this.path);
    if (text === null) return EMPTY;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new TeamsMcpError('CONFIG_INVALID', `${this.path} is not valid JSON.`);
    }
    const parsed = ConfigSchema.safeParse(json);
    if (!parsed.success) {
      throw new TeamsMcpError('CONFIG_INVALID', `${this.path}: ${describeIssues(parsed.error)}`);
    }
    return parsed.data;
  }

  async addProfile(name: string, input: z.input<typeof ProfileSchema>): Promise<void> {
    if (!PROFILE_NAME.test(name)) {
      throw new InvalidInputError('A profile name has 1 to 32 lower-case letters, digits or dashes.');
    }
    const parsed = ProfileSchema.safeParse(input);
    if (!parsed.success) throw new InvalidInputError(describeIssues(parsed.error));
    const config = await this.load();
    if (hasProfile(config, name)) {
      throw new InvalidInputError(`Profile "${name}" already exists. Remove it first to replace it.`);
    }
    await this.save({ ...config, profiles: { ...config.profiles, [name]: parsed.data } });
  }

  async updateProfile(name: string, change: (profile: ProfileConfig) => ProfileConfig): Promise<void> {
    const config = await this.load();
    const profile = findProfile(config, name);
    await this.save({ ...config, profiles: { ...config.profiles, [name]: change(profile) } });
  }

  async removeProfile(name: string): Promise<void> {
    const config = await this.load();
    if (!hasProfile(config, name)) throw unknownProfile(name, config);
    const profiles = Object.fromEntries(Object.entries(config.profiles).filter(([key]) => key !== name));
    const keepDefault = config.default_profile !== undefined && config.default_profile !== name;
    await this.save({ profiles, ...(keepDefault ? { default_profile: config.default_profile } : {}) });
  }

  async setDefault(name: string): Promise<void> {
    const config = await this.load();
    if (!hasProfile(config, name)) throw unknownProfile(name, config);
    await this.save({ ...config, default_profile: name });
  }

  private async save(config: Config): Promise<void> {
    await writePrivateFile(this.path, `${JSON.stringify(ConfigSchema.parse(config), null, 2)}\n`);
  }
}

/** Picks the profile of a call. Several profiles and no default is an error, never a guess. */
export function selectProfile(config: Config, requested: string | undefined): Profile {
  const names = Object.keys(config.profiles);
  if (names.length === 0) {
    throw new TeamsMcpError('CONFIG_NOT_FOUND', 'No profile is configured. Run: teams-mcp profile add <name>');
  }
  const name = requested ?? config.default_profile ?? (names.length === 1 ? names[0] : undefined);
  if (name === undefined) {
    throw new TeamsMcpError('PROFILE_REQUIRED', 'Several profiles exist and none is the default. Name one.', {
      profiles: names,
    });
  }
  return { name, ...findProfile(config, name) };
}

function hasProfile(config: Config, name: string): boolean {
  return Object.hasOwn(config.profiles, name);
}

function findProfile(config: Config, name: string): ProfileConfig {
  const profile = hasProfile(config, name) ? config.profiles[name] : undefined;
  if (!profile) throw unknownProfile(name, config);
  return profile;
}

export function requireFeature(profile: Profile, feature: FeatureName): void {
  if (profile.features[feature]) return;
  throw new TeamsMcpError(
    'FEATURE_DISABLED',
    `The feature "${feature}" is switched off in profile "${profile.name}". ` +
      `The user can switch it on: teams-mcp profile enable ${profile.name} ${feature}`,
    { profile: profile.name, feature },
  );
}

function unknownProfile(name: string, config: Config): TeamsMcpError {
  const profiles = Object.keys(config.profiles);
  return new TeamsMcpError('PROFILE_NOT_FOUND', `There is no profile "${name.slice(0, 40)}".`, { profiles });
}

export function describeIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
    .join('; ');
}
