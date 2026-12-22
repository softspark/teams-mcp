// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { Command } from 'commander';

import type { Identity, LoginMethod } from '../../auth/authenticator.js';
import type { PastedLogin } from '../../auth/pasted-login.js';
import { scopesOf } from '../../auth/scopes.js';
import type { Profile } from '../../config/schema.js';
import { selectProfile } from '../../config/store.js';
import { InvalidInputError, isTeamsMcpError } from '../../errors/index.js';
import type { CliContext } from '../context.js';

interface LoginOptions {
  readonly profile?: string;
  readonly deviceCode?: boolean;
  readonly paste?: boolean;
  readonly json?: boolean;
}

export function registerLoginCommand(program: Command, context: CliContext, setExitCode: (code: number) => void): void {
  program
    .command('login')
    .description('Sign in to the organization of a profile')
    .option('-p, --profile <name>', 'profile to sign in')
    .option('--paste', 'sign in in a browser on any machine and paste the address it ends on')
    .option('--json', 'with --paste: one JSON object per line, for a program')
    .option('--device-code', 'sign in on another device with a code; many organizations block this')
    .action(async (options: LoginOptions) => {
      if (options.json && !options.paste) throw new InvalidInputError('--json works together with --paste only.');
      if (options.paste && options.deviceCode) throw new InvalidInputError('Choose either --paste or --device-code.');
      if (options.json) setExitCode((await loginForProgram(context, options)) ? 0 : 1);
      else await loginForPerson(context, options);
    });
}

async function loginForPerson(context: CliContext, options: LoginOptions): Promise<void> {
  const profile = await pick(context, options);
  context.print(`Profile "${profile.name}" asks for: ${scopesOf(profile).join(', ')}`);
  const identity = options.paste
    ? await loginByPaste(context, profile, {
        show: ({ url }) => {
          context.print('1. Open this address in a browser, on any machine:');
          context.print(url);
          context.print('2. Sign in. The browser then ends on a page it cannot open. That is right.');
          context.print('3. Copy the whole address of that page, paste it here and press Enter. It is not shown.');
          context.print('   Be quick with step 3: Microsoft accepts the address for about a minute.');
        },
        refuse: (reason, left) => context.print(`${reason.message} Attempts left: ${left}.`),
      })
    : await signIn(context, profile, personalMethod(context, options));
  context.print(`Signed in as ${identity.username}.`);
}

function personalMethod(context: CliContext, options: LoginOptions): LoginMethod {
  if (options.deviceCode) return { kind: 'device_code', show: context.print };
  return { kind: 'browser', openBrowser: (url) => showSignInPage(context, url) };
}

async function showSignInPage(context: CliContext, url: string): Promise<void> {
  context.print('Finish the sign-in in the browser window.');
  if (await context.openBrowser(url)) return;
  context.print('No browser could be started. Open this address on this machine:');
  context.print(url);
  context.print('To use a browser on another machine, stop here (Ctrl+C) and run: teams-mcp login --paste');
}

/** The same sign-in as a conversation of JSON lines. Every way it can end is an event. */
async function loginForProgram(context: CliContext, options: LoginOptions): Promise<boolean> {
  const tell = (event: string, fields: object): void => context.print(JSON.stringify({ event, ...fields }));
  try {
    const profile = await pick(context, options);
    const identity = await loginByPaste(context, profile, {
      show: ({ url, expiresAt }) =>
        tell('open', { profile: profile.name, url, expires_at: new Date(expiresAt).toISOString(), permissions: scopesOf(profile) }),
      refuse: ({ code, message }, left) => tell('refused', { code, message, attempts_left: left }),
    });
    tell('signed_in', { profile: profile.name, account: identity.username });
    return true;
  } catch (error) {
    if (isTeamsMcpError(error)) tell('failed', { code: error.code, message: error.message, ...error.details });
    else tell('failed', { code: 'INTERNAL_ERROR', message: 'Unexpected failure.' });
    return false;
  }
}

async function loginByPaste(context: CliContext, profile: Profile, talk: Pick<PastedLogin, 'show' | 'refuse'>): Promise<Identity> {
  const prompt = context.openPrompt();
  try {
    return await signIn(context, profile, { kind: 'pasted', ...talk, read: (timeoutMs) => prompt.read(timeoutMs) });
  } finally {
    prompt.close();
  }
}

async function signIn(context: CliContext, profile: Profile, method: LoginMethod): Promise<Identity> {
  const identity = await context.runtime.authenticator(profile).login(method);
  await context.runtime.config.updateProfile(profile.name, (current) => ({ ...current, account: identity.username }));
  return identity;
}

async function pick(context: CliContext, options: LoginOptions): Promise<Profile> {
  return selectProfile(await context.runtime.config.load(), options.profile);
}
