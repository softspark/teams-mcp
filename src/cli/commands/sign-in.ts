// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { Command } from 'commander';

import type { Profile } from '../../config/schema.js';
import { selectProfile } from '../../config/store.js';
import { checkRelay } from '../../operations/live-status.js';
import { adminConsentUrl, diagnose, profileStatus } from '../../operations/status.js';
import type { CliContext } from '../context.js';
import { stopDelivery } from './live.js';
import { registerLoginCommand } from './login.js';

interface ProfileOption {
  readonly profile?: string;
}

export function registerSignInCommands(program: Command, context: CliContext, setExitCode: (code: number) => void): void {
  registerLoginCommand(program, context, setExitCode);
  program
    .command('logout')
    .description('Forget the sign-in of a profile on this machine')
    .option('-p, --profile <name>', 'profile to sign out')
    .action((options: ProfileOption) => logout(context, options));
  program
    .command('doctor')
    .description('Check sign-in and permissions, and say who can fix what')
    .option('-p, --profile <name>', 'check only this profile')
    .action(async (options: ProfileOption) => setExitCode((await doctor(context, options)) ? 0 : 1));
  program
    .command('consent-url')
    .description('Print the page on which an administrator approves the application')
    .option('-p, --profile <name>', 'profile to print it for')
    .action(async (options: ProfileOption) => context.print(adminConsentUrl(await pick(context, options))));
}

async function logout(context: CliContext, options: ProfileOption): Promise<void> {
  const profile = await pick(context, options);
  await stopDelivery(context, profile);
  await context.runtime.authenticator(profile).logout();
  // Without this the next sign-in would insist on the same account.
  await context.runtime.config.updateProfile(profile.name, ({ account: _account, ...rest }) => rest);
  context.print(`Profile "${profile.name}" is signed out on this machine.`);
}

async function doctor(context: CliContext, options: ProfileOption): Promise<boolean> {
  const config = await context.runtime.config.load();
  const names = options.profile === undefined ? Object.keys(config.profiles) : [options.profile];
  // Reports the missing configuration in the usual words.
  if (names.length === 0) selectProfile(config, undefined);
  let isHealthy = true;
  for (const name of names) {
    const profile = selectProfile(config, name);
    const { runtime } = context;
    const live = runtime.live(profile);
    const status = await profileStatus(profile, runtime.authenticator(profile), live, runtime.clock.now());
    const signIn = diagnose(profile, status);
    const relay = live ? await checkRelay(profile.name, live, status.live_messages) : { ok: true, lines: ['live messages: off'] };
    const diagnosis = { ok: signIn.ok && relay.ok, lines: [...signIn.lines, ...relay.lines] };
    context.print(`${diagnosis.ok ? 'OK ' : 'FIX'} ${name}`);
    for (const line of diagnosis.lines) context.print(`    ${line}`);
    isHealthy &&= diagnosis.ok;
  }
  return isHealthy;
}

async function pick(context: CliContext, options: ProfileOption): Promise<Profile> {
  return selectProfile(await context.runtime.config.load(), options.profile);
}
