// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { Command } from 'commander';

import type { FeatureName, Profile, ProfileConfig } from '../../config/schema.js';
import { CHAT_ID, FEATURE_NAMES } from '../../config/schema.js';
import { selectProfile } from '../../config/store.js';
import { InvalidInputError } from '../../errors/index.js';
import { fromHandle, isAllowedChat } from '../../operations/ids.js';
import type { CliContext } from '../context.js';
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
  const change: Change = async (name, update, done) => {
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
  registerChatLists(profile, context, change);
}

type Change = (name: string, update: (current: ProfileConfig) => ProfileConfig, done: string) => Promise<void>;

/** Which chats a profile may touch. Leaving one out wins over allowing it. */
function registerChatLists(profile: Command, context: CliContext, change: Change): void {
  profile
    .command('allow-chat <name> <chat-id>')
    .description('Limit the profile to chosen chats and add this one')
    .action(async (name: string, id: string) => {
      const current = await load(context, name);
      const chat = readChatId(current, id);
      const isOpen = isAllowedChat({ ...current, allowed_chats: [chat] }, chat);
      const hint = isOpen ? '' : ` This one stays left out until: teams-mcp profile unblock-chat ${name} ${id}`;
      const update = (p: ProfileConfig): ProfileConfig => ({ ...p, allowed_chats: [...new Set([...(p.allowed_chats ?? []), chat])] });
      await change(name, update, `Chat allowed. All others are closed.${hint}`);
    });
  profile
    .command('block-chat <name> <chat-id...>')
    .description('Leave chats out: they are never read or written, also when they are allowed')
    .action(async (name: string, ids: string[]) => {
      const current = await load(context, name);
      const chats = ids.map((id) => readChatId(current, id));
      await change(name, (p) => ({ ...p, blocked_chats: [...new Set([...(p.blocked_chats ?? []), ...chats])] }), `Left out: ${chats.length}.`);
    });
  profile
    .command('unblock-chat <name> <chat-id...>')
    .description('Stop leaving chats out')
    .action(async (name: string, ids: string[]) => {
      const current = await load(context, name);
      const chats = new Set(ids.map((id) => readChatId(current, id).toLowerCase()));
      const update = ({ blocked_chats = [], ...rest }: ProfileConfig): ProfileConfig => {
        const left = blocked_chats.filter((chat) => !chats.has(chat.toLowerCase()));
        return left.length > 0 ? { ...rest, blocked_chats: left } : rest;
      };
      await change(name, update, 'These chats are no longer left out.');
    });
  profile
    .command('allow-all-chats <name>')
    .description('Lift the limit to chosen chats')
    .action((name: string) => change(name, ({ allowed_chats: _chats, ...rest }) => rest, 'All chats are allowed, except those left out.'));
}

async function list(context: CliContext): Promise<void> {
  const config = await context.runtime.config.load();
  const names = Object.keys(config.profiles);
  if (names.length === 0) context.print('No profile yet. Add one: teams-mcp profile add <name> --tenant <id> --client <id>');
  for (const name of names) {
    const { account, features, language, allowed_chats, blocked_chats } = selectProfile(config, name);
    const enabled = FEATURE_NAMES.filter((feature) => features[feature]).join(', ') || 'reading only';
    const mark = config.default_profile === name ? '*' : ' ';
    const chats = allowed_chats ? `, ${allowed_chats.length} chosen chats` : '';
    const leftOut = blocked_chats ? `, ${blocked_chats.length} left out` : '';
    context.print(`${mark} ${name}  ${account ?? 'not signed in'}  [${enabled}]  ${language}${chats}${leftOut}`);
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
