// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { Command } from 'commander';

import type { Profile } from '../../config/schema.js';
import { RelaySchema } from '../../config/schema.js';
import { describeIssues, selectProfile } from '../../config/store.js';
import { InvalidInputError, isTeamsMcpError, TeamsMcpError } from '../../errors/index.js';
import { mailboxEntry, newMailboxId } from '../../live/secrets.js';
import type { LiveLink } from '../../operations/session.js';
import { Watcher } from '../../operations/watcher.js';
import type { CliContext } from '../context.js';

interface ProfileOption {
  readonly profile?: string;
}
type WatchFlags = ProfileOption & { once?: boolean; replace?: boolean };

/** How often the relay is asked for lifecycle notifications. This does not touch Microsoft. */
const ROUND_MS = 30_000;

export function registerLiveCommands(program: Command, context: CliContext, setExitCode: (code: number) => void): void {
  program
    .command('watch')
    .description('Keep live messages of a profile running until you stop it')
    .option('-p, --profile <name>', 'profile to watch')
    .option('--once', 'one round, for a scheduler that starts it every 10 minutes')
    .option('--replace', 'take over from another computer or an earlier relay')
    .action(async (options: WatchFlags) => setExitCode((await watch(context, options)) ? 0 : 1));
  const relay = program.command('relay').description('Relay that receives notifications for a profile');
  relay
    .command('set')
    .description('Use a relay: makes the mailbox, its key and the certificate on this machine')
    .requiredOption('--url <https address>', 'public address of the relay')
    .option('-p, --profile <name>', 'profile to use it for')
    .action((options: ProfileOption & { url: string }) => setRelay(context, options));
  relay
    .command('show')
    .description('Print the entry for the list of mailboxes at the relay')
    .option('-p, --profile <name>', 'profile to print it for')
    .action(async (options: ProfileOption) => {
      const profile = await pick(context, options);
      await showEntry(context, profile, requireLive(context, profile));
    });
  relay
    .command('remove')
    .description('End live messages and forget mailbox, key and certificate')
    .option('-p, --profile <name>', 'profile to end it for')
    .action((options: ProfileOption) => removeRelay(context, options));
}

async function setRelay(context: CliContext, options: ProfileOption & { url: string }): Promise<void> {
  const { runtime } = context;
  const before = await pick(context, options);
  if (before.relay) throw new InvalidInputError(`Profile "${before.name}" has a relay already. First: teams-mcp relay remove`);
  const checked = RelaySchema.safeParse({ url: options.url.replace(/\/+$/, ''), mailbox: newMailboxId() });
  if (!checked.success) throw new InvalidInputError(describeIssues(checked.error));
  const relay = checked.data;
  await runtime.config.updateProfile(before.name, (current) => ({ ...current, relay }));
  const profile = { ...before, relay };
  const live = requireLive(context, profile);
  await live.secrets.create(runtime.clock.now());
  await showEntry(context, profile, live);
  context.print(`Then run and keep running: teams-mcp watch --profile ${profile.name}`);
}

async function showEntry(context: CliContext, profile: Profile, live: LiveLink): Promise<void> {
  const entry = mailboxEntry(profile, live.mailbox, await live.secrets.load());
  context.print('Add this entry to the list of mailboxes at the relay. It holds hashes only, no secret:');
  context.print(JSON.stringify(entry, null, 2));
}

async function removeRelay(context: CliContext, options: ProfileOption): Promise<void> {
  const profile = await pick(context, options);
  const live = requireLive(context, profile);
  await stopDelivery(context, profile);
  await context.runtime.config.updateProfile(profile.name, ({ relay: _relay, ...rest }) => rest);
  await live.secrets.remove();
  context.print(`Profile "${profile.name}" works without a relay again. Remove mailbox ${live.mailbox} at the relay.`);
}

/** Best effort: signing out must also work offline. A subscription nobody renews stops within the hour. */
export async function stopDelivery(context: CliContext, profile: Profile): Promise<void> {
  const live = context.runtime.live(profile);
  if (!live) return;
  try {
    await new Watcher(await context.runtime.open(profile.name), live).stop();
  } catch (error) {
    if (!isTeamsMcpError(error)) throw error;
    await live.watch.remove();
    context.print('The subscription could not be deleted at Microsoft. It stops by itself within the hour and ends within a day.');
  }
}

async function watch(context: CliContext, options: WatchFlags): Promise<boolean> {
  const { name } = await pick(context, options);
  let last = '';
  for (;;) {
    const result = await round(context, name, options.replace ?? false);
    // Says something only when it changed: this may run for months.
    if (result.text !== last) context.print(result.text);
    last = result.text;
    if (result.isFinal || options.once || !context.keepWatching()) {
      await context.runtime.live(await load(context, name))?.watch.unlock();
      return result.isWorking;
    }
    await context.runtime.clock.sleep(ROUND_MS);
  }
}

/** Opens the profile anew each time, so that a new sign-in or a removed relay is noticed. */
async function round(context: CliContext, name: string, replace: boolean): Promise<{ text: string; isWorking: boolean; isFinal: boolean }> {
  const live = requireLive(context, await load(context, name));
  try {
    const watcher = new Watcher(await context.runtime.open(name), live, { replace });
    const state = await watcher.tick();
    return { text: `Live since ${state.covered_since ?? 'now'}.`, isWorking: true, isFinal: false };
  } catch (error) {
    // Waiting does not help when another watcher runs.
    if (!isTeamsMcpError(error) || error.code === 'WATCH_BUSY') throw error;
    return { text: `${error.code}: ${error.message}`, isWorking: false, isFinal: error.code === 'SUBSCRIPTION_CONFLICT' };
  }
}

function requireLive(context: CliContext, profile: Profile): LiveLink {
  const live = context.runtime.live(profile);
  if (live) return live;
  throw new TeamsMcpError(
    'RELAY_NOT_CONFIGURED',
    `Profile "${profile.name}" has no relay. Set one: teams-mcp relay set --profile ${profile.name} --url <https address>`,
    { profile: profile.name },
  );
}

async function pick(context: CliContext, options: ProfileOption): Promise<Profile> {
  return load(context, options.profile);
}

async function load(context: CliContext, name: string | undefined): Promise<Profile> {
  return selectProfile(await context.runtime.config.load(), name);
}
