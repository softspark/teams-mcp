// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { Command } from 'commander';

import type { FeatureName, Profile, ProfileConfig } from '../../config/schema.js';
import { CHAT_ID, FEATURE_NAMES } from '../../config/schema.js';
import { selectProfile } from '../../config/store.js';
import { InvalidInputError } from '../../errors/index.js';
import { fromHandle } from '../../operations/ids.js';
import type { CliContext } from '../program.js';
import { stopDelivery } from './live.js';

export function registerProfileCommands(program: Command, context: CliContext): void {
  const { config } = context.runtime;
  const profile = program.command('profile').description('Manage profiles, one per organization');
  profile
    .command('add <name>')
    .description('Add an organization')
    .requiredOption('--tenant <id>', 'Directory (tenant) ID')
    .requiredOption('--client <id>', 'Application (client) ID')
    .option('--language <code>', 'language to write in', 'en')
    .action(async (name: string, options: { tenant: string; client: string; language: string }) => {
      await config.addProfile(name, { tenant_id: options.tenant, client_id: options.client, language: options.language });
      context.print(`Profile "${name}" added. Next: teams-mcp login --profile ${name}`);
    });
  profile.command('list').description('List the profiles').action(() => list(context));
  profile
    .command('remove <name>')
    .description('Remove a profile and its sign-in')
    .action(async (name: string) => {
      const current = await load(context, name);
      await stopDelivery(context, current);
      await context.runtime.live(current)?.secrets.remove();
      await context.runtime.authenticator(current).logout();
      await config.removeProfile(name);
      context.print(`Profile "${name}" removed. Records of sent messages stay.`);
    });
  profile
    .command('set-default <name>')
    .description('Profile for calls that name none')
    .action(async (name: string) => {
      await config.setDefault(name);
      context.print(`"${name}" is now the default profile.`);
    });
  registerSettings(profile, context);
}

function registerSettings(profile: Command, context: CliContext): void {
  const change = async (name: string, update: (current: ProfileConfig) => ProfileConfig, done: string): Promise<void> => {
    await context.runtime.config.updateProfile(name, update);
    context.print(done);
  };
  for (const isOn of [true, false]) {
    profile
      .command(`${isOn ? 'enable' : 'disable'} <name> <feature>`)
      .description(`Switch a feature ${isOn ? 'on' : 'off'}: ${FEATURE_NAMES.join(', ')}`)
      .action(async (name: string, feature: string) => {
        const key = requireFeatureName(feature);
        const hint = isOn ? ` Sign in again to approve its permissions: teams-mcp login --profile ${name}` : '';
        await change(name, (p) => ({ ...p, features: { ...p.features, [key]: isOn } }), `${key} is ${isOn ? 'on' : 'off'}.${hint}`);
      });
  }
  profile
    .command('allow-chat <name> <chat-id>')
    .description('Limit the profile to chosen chats and add this one')
    .action(async (name: string, id: string) => {
      const chat = readChatId(await load(context, name), id);
      await change(name, (p) => ({ ...p, allowed_chats: [...new Set([...(p.allowed_chats ?? []), chat])] }), 'Chat allowed. All others are closed.');
    });
  profile
    .command('allow-all-chats <name>')
    .description('Lift the limit to chosen chats')
    .action((name: string) => change(name, ({ allowed_chats: _chats, ...rest }) => rest, 'All chats are allowed.'));
}

async function list(context: CliContext): Promise<void> {
  const config = await context.runtime.config.load();
  const names = Object.keys(config.profiles);
  if (names.length === 0) context.print('No profile yet. Add one: teams-mcp profile add <name> --tenant <id> --client <id>');
  for (const name of names) {
    const { account, features, language, allowed_chats } = selectProfile(config, name);
    const enabled = FEATURE_NAMES.filter((feature) => features[feature]).join(', ') || 'reading only';
    const mark = config.default_profile === name ? '*' : ' ';
    const chats = allowed_chats ? `, ${allowed_chats.length} chosen chats` : '';
    context.print(`${mark} ${name}  ${account ?? 'not signed in'}  [${enabled}]  ${language}${chats}`);
  }
}

async function load(context: CliContext, name: string): Promise<Profile> {
  return selectProfile(await context.runtime.config.load(), name);
}

function requireFeatureName(feature: string): FeatureName {
  const match = FEATURE_NAMES.find((name) => name === feature);
  if (!match) throw new InvalidInputError(`Features are: ${FEATURE_NAMES.join(', ')}.`);
  return match;
}

/** Takes the id a tool returned, or the bare id of Microsoft. */
function readChatId(profile: Profile, id: string): string {
  return CHAT_ID.test(id) ? id : fromHandle(profile, 'chat', id);
}
