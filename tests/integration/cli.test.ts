// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { readFile } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CliContext } from '../../src/cli/context.js';
import { runCli } from '../../src/cli/program.js';
import { CLIENT_ID, ME, TENANTS, World } from '../fakes/world.js';

describe('command line', () => {
  let world: World;
  let output: string[];
  const serve = vi.fn(() => Promise.resolve());
  const openBrowser = vi.fn((_url: string) => Promise.resolve(false));

  beforeEach(async () => {
    world = await World.create([]);
    serve.mockClear();
  });
  afterEach(() => world.destroy());

  const run = async (...args: string[]): Promise<{ code: number; text: string }> => {
    output = [];
    const print = (line: string): void => void output.push(line);
    const openPrompt = (): never => {
      throw new Error('nothing is asked here');
    };
    const context: CliContext = { runtime: world.runtime(), print, printError: print, openBrowser, openPrompt, serve, keepWatching: () => false };
    const code = await runCli(['node', 'teams-mcp', ...args], context);
    return { code, text: output.join('\n') };
  };
  const add = (name: 'contoso' | 'fabrikam') =>
    run('profile', 'add', name, '--tenant', TENANTS[name], '--client', CLIENT_ID, '--language', 'pl');

  it('serves without a command and with "serve"', async () => {
    await run();
    await run('serve');
    expect(serve).toHaveBeenCalledTimes(2);
  });

  it('prints help and version, and refuses what it does not know', async () => {
    expect(await run('--version')).toMatchObject({ code: 0 });
    expect((await run('--help')).text).toContain('consent-url');
    expect((await run('fly')).code).toBe(1);
  });

  it('leads a new user from nothing to a working profile', async () => {
    expect((await run('doctor')).text).toContain('CONFIG_NOT_FOUND');
    expect((await run('profile', 'list')).text).toContain('No profile yet');
    expect((await add('contoso')).text).toContain('teams-mcp login --profile contoso');
    expect(await run('doctor')).toMatchObject({ code: 1, text: expect.stringContaining('Not signed in') });
    const login = await run('login', '--device-code');
    expect(login.text).toContain('Chat.Read');
    expect(login.text).toContain('enter ABCD');
    expect(login.text).toContain(`Signed in as ${ME.contoso.username}`);
    expect(await run('doctor')).toMatchObject({ code: 0, text: expect.stringContaining('send: works') });
    expect((await run('profile', 'list')).text).toMatch(/contoso {2}me@contoso\.example {2}\[send, people\] {2}pl/);
  });

  it('says who can approve a missing permission', async () => {
    await add('contoso');
    await run('login', '--device-code');
    world.signIn.approved.delete('ChannelMessage.Read.All');
    expect((await run('profile', 'enable', 'contoso', 'channels')).text).toContain('Sign in again');
    const { code, text } = await run('doctor', '--profile', 'contoso');
    expect(code).toBe(1);
    expect(text).toContain('ChannelMessage.Read.All: an administrator always has to approve');
    const page = `https://login.microsoftonline.com/${TENANTS.contoso}/adminconsent?client_id=${CLIENT_ID}`;
    expect(text).toContain(page);
    expect((await run('consent-url')).text).toBe(page);
    await run('profile', 'disable', 'contoso', 'channels');
    expect((await run('doctor')).code).toBe(0);
  });

  it('prints the address when no browser can be started', async () => {
    await add('contoso');
    openBrowser.mockImplementationOnce(async (url) => {
      const query = new URL(url).searchParams;
      const refusal = new URLSearchParams({
        error: 'access_denied',
        error_description: 'AADSTS65004: declined by secret.person@example.com',
        state: query.get('state') ?? '',
      });
      setTimeout(() => void fetch(query.get('redirect_uri') ?? '', { method: 'POST', body: refusal }), 50);
      return false;
    });
    const { code, text } = await run('login');
    expect(code).toBe(1);
    expect(text).toContain('No browser could be started');
    expect(text).toContain(`https://login.microsoftonline.com/${TENANTS.contoso}/oauth2/v2.0/authorize`);
    expect(text).toContain('CONSENT_MISSING');
    expect(text).not.toContain('secret.person');
  });

  it('manages several profiles', async () => {
    await add('contoso');
    await add('fabrikam');
    expect(await add('contoso')).toMatchObject({ code: 1, text: expect.stringContaining('already exists') });
    expect((await run('login')).text).toContain('PROFILE_REQUIRED');
    await run('profile', 'set-default', 'fabrikam');
    expect((await run('profile', 'list')).text).toMatch(/\* fabrikam {2}not signed in/);
    expect((await run('profile', 'remove', 'fabrikam')).code).toBe(0);
    expect(JSON.parse(await readFile(world.paths.config, 'utf-8'))).not.toHaveProperty('default_profile');
    expect((await run('profile', 'remove', 'fabrikam')).text).toContain('PROFILE_NOT_FOUND');
    expect((await run('profile', 'set-default', 'fabrikam')).text).toContain('PROFILE_NOT_FOUND');
  });

  it('limits a profile to chosen chats and lifts the limit', async () => {
    await add('contoso');
    await run('profile', 'allow-chat', 'contoso', '19:a@thread.v2');
    await run('profile', 'allow-chat', 'contoso', 'contoso/chat/19:b@thread.v2');
    expect((await run('profile', 'list')).text).toContain('2 chosen chats');
    expect((await run('profile', 'allow-chat', 'contoso', 'fabrikam/chat/19:b@thread.v2')).text).toContain('PROFILE_MISMATCH');
    await run('profile', 'allow-all-chats', 'contoso');
    expect((await run('profile', 'list')).text).not.toContain('chosen chats');
  });

  it('refuses wrong input and forgets the account at logout', async () => {
    expect((await run('profile', 'add', 'Bad Name', '--tenant', TENANTS.contoso, '--client', CLIENT_ID)).text).toContain('INVALID_INPUT');
    expect((await run('profile', 'add', 'x', '--tenant', 'common', '--client', CLIENT_ID)).text).toContain('tenant_id');
    await add('contoso');
    expect((await run('profile', 'enable', 'contoso', 'magic')).text).toContain('Features are');
    await run('login', '--device-code');
    expect((await run('logout')).text).toContain('signed out');
    expect((await run('profile', 'list')).text).toContain('not signed in');
  });

  it('does not print the text of an unexpected error', async () => {
    serve.mockRejectedValueOnce(new Error('token=abc'));
    expect(await run('serve')).toEqual({ code: 1, text: 'Unexpected failure: Error' });
  });
});
