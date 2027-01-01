// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CliContext } from '../../src/cli/context.js';
import { runCli } from '../../src/cli/program.js';
import { CLIENT_ID, ME, TENANTS, World } from '../fakes/world.js';

const MINUTE = 60_000;
/** What the user pastes after looking at the sign-in page; null ends the input. */
type Paste = (page: URL) => string | null;

describe('sign-in by a pasted address', () => {
  let world: World;
  let page: URL;
  let output: string[];
  let pasted: (string | null)[];

  beforeEach(async () => {
    world = await World.create([]);
    world.graph.organizations.set(TENANTS.contoso, { chats: [], people: [], teams: [], hits: [] });
    await world.runtime().config.addProfile('contoso', { tenant_id: TENANTS.contoso, client_id: CLIENT_ID });
  });
  afterEach(() => world.destroy());

  /** The browser's last address after a sign-in on the page. */
  const signIn: Paste = (from) => {
    const { redirectUri, answer } = world.signIn.approve(from.href);
    return `${redirectUri}/?${answer}&session_state=1`;
  };
  const altered = (change: (address: URL) => void): Paste => (from) => {
    const address = new URL(signIn(from) ?? '');
    change(address);
    return address.href;
  };

  const run = async (pastes: readonly Paste[], ...args: string[]): Promise<{ code: number; text: string; events: Record<string, unknown>[] }> => {
    output = [];
    pasted = [];
    const left = [...pastes];
    const print = (line: string): void => {
      output.push(line);
      const url = /https:\/\/login\.microsoftonline\.com\/[^"\s]+\/authorize[^"\s]+/.exec(line)?.[0];
      if (url) page = new URL(url);
    };
    const context: CliContext = {
      runtime: world.runtime(),
      print,
      printError: print,
      openBrowser: () => Promise.reject(new Error('no browser here')),
      openPrompt: () => ({
        read: () => {
          const line = left.shift()?.(page) ?? null;
          pasted.push(line);
          return Promise.resolve(line);
        },
        close: () => undefined,
      }),
      serve: () => Promise.resolve(),
      keepWatching: () => false,
    };
    const code = await runCli(['node', 'teams-mcp', 'login', ...args], context);
    const events = args.includes('--paste') && args.includes('--json') ? output.map((line) => JSON.parse(line) as Record<string, unknown>) : [];
    return { code, text: output.join('\n'), events };
  };
  const tokenRequests = (): URLSearchParams[] => world.signIn.requests;

  it('signs a person in, with PKCE, state and an answer in the address', async () => {
    const { code, text } = await run([signIn], '--paste');
    expect(code).toBe(0);
    expect(text).toContain('Signed in as me@contoso.example');
    const query = page.searchParams;
    expect(page.pathname).toBe(`/${TENANTS.contoso}/oauth2/v2.0/authorize`);
    expect(query.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d{5}$/);
    expect(query.get('response_mode')).toBe('query');
    expect(query.get('code_challenge_method')).toBe('S256');
    expect(query.get('state')).toMatch(/^[\w-]{43}$/);
    const call = await world.start();
    expect((await call('list_chats')).isError).toBe(false);
  });

  it('makes a new state, verifier and address for each attempt', async () => {
    const seen = new Set<string>();
    for (let index = 0; index < 3; index += 1) {
      await run([signIn], '--paste');
      seen.add(page.searchParams.get('state') ?? '').add(page.searchParams.get('code_challenge') ?? '');
    }
    expect(seen.size).toBe(6);
  });

  it('talks to a program in JSON lines', async () => {
    const { code, events } = await run([() => 'https://example.com/', signIn], '--paste', '--json');
    expect(code).toBe(0);
    expect(events).toEqual([
      {
        event: 'open', profile: 'contoso', url: page.href,
        expires_at: new Date(world.clock.now() + 10 * MINUTE).toISOString(),
        permissions: ['User.Read', 'Chat.Read', 'ChatMessage.Send', 'User.ReadBasic.All'],
      },
      { event: 'refused', code: 'INVALID_INPUT', message: expect.any(String), attempts_left: 2 },
      { event: 'signed_in', profile: 'contoso', account: ME.contoso.username },
    ]);
  });

  it.each<[string, Paste]>([
    ['another state', altered((address) => address.searchParams.set('state', 'x'.repeat(43)))],
    ['no state', altered((address) => address.searchParams.delete('state'))],
    ['two states', altered((address) => address.searchParams.append('state', 'x'))],
    ['two codes', altered((address) => address.searchParams.append('code', 'x'))],
    ['no code', altered((address) => address.searchParams.delete('code'))],
    ['another port', altered((address) => (address.port = '80'))],
    ['another host', altered((address) => (address.hostname = 'localhost.evil.example'))],
    ['another path', altered((address) => (address.pathname = '/x'))],
    ['a user name', altered((address) => (address.username = 'x'))],
    ['the sign-in page itself', (from) => from.href],
    ['a sentence', () => 'here it is'],
    ['far too much', () => `http://localhost/?code=${'x'.repeat(20_000)}`],
  ])('refuses %s three times without asking Microsoft', async (_name, paste) => {
    const { code, events } = await run([paste, paste, paste, signIn], '--paste', '--json');
    expect(code).toBe(1);
    expect(events.map(({ event, code: reason }) => [event, reason])).toEqual([
      ['open', undefined], ['refused', 'INVALID_INPUT'], ['refused', 'INVALID_INPUT'], ['failed', 'INVALID_INPUT'],
    ]);
    expect(tokenRequests()).toHaveLength(0);
  });

  it('uses a code once', async () => {
    let first = '';
    await run([(from) => (first = signIn(from) ?? '')], '--paste');
    const { events } = await run([() => first, () => first, () => first], '--paste', '--json');
    expect(events.at(-1)).toMatchObject({ event: 'failed', code: 'INVALID_INPUT' });
    expect(tokenRequests()).toHaveLength(1);
  });

  it('ends after the first code Microsoft refuses, and says that it was too old', async () => {
    world.signIn.failure = '70008';
    const { events } = await run([signIn, signIn], '--paste', '--json');
    expect(events.at(-1)).toMatchObject({ event: 'failed', code: 'SIGN_IN_FAILED', message: expect.stringContaining('minute') });
    expect(tokenRequests()).toHaveLength(1);
  });

  it('is over after ten minutes, and when nothing comes', async () => {
    const late: Paste = (from) => {
      world.clock.advance(10 * MINUTE);
      return signIn(from);
    };
    expect(await run([late], '--paste')).toMatchObject({ code: 1, text: expect.stringContaining('in time') });
    expect(await run([() => null], '--paste')).toMatchObject({ code: 1, text: expect.stringContaining('SIGN_IN_FAILED') });
    expect(tokenRequests()).toHaveLength(0);
  });

  it('reports what Microsoft answered instead of a code', async () => {
    const declined = altered((address) => {
      address.searchParams.delete('code');
      address.searchParams.set('error', 'access_denied');
      address.searchParams.set('error_description', 'AADSTS65004: declined by secret.person@example.com');
    });
    const { events, text } = await run([declined], '--paste', '--json');
    expect(events.at(-1)).toMatchObject({ event: 'failed', code: 'CONSENT_MISSING' });
    expect(text).not.toContain('secret.person');
    expect(events.at(-1)).not.toHaveProperty('aadsts');
  });

  it.each<[string, Paste]>([
    ['the page', altered((address) => {
      address.search = new URLSearchParams({
        state: address.searchParams.get('state') ?? '', error: 'access_denied', error_description: 'AADSTS65004: declined',
      }).toString();
    })],
    ['the exchange of the code', signIn],
  ])('names the permissions and who approves them when %s says that they are missing', async (_name, paste) => {
    world.signIn.approved.delete('Chat.Read');
    const { events } = await run([paste], '--paste', '--json');
    expect(events.at(-1)).toMatchObject({
      event: 'failed', code: 'CONSENT_MISSING',
      missing_permissions: ['User.Read', 'Chat.Read', 'ChatMessage.Send', 'User.ReadBasic.All'], approved_by: 'usually_administrator',
    });
  });

  it('keeps no account of another organization', async () => {
    world.signIn.person = ME.fabrikam;
    const { events } = await run([signIn], '--paste', '--json');
    expect(events.at(-1)).toMatchObject({ event: 'failed', code: 'WRONG_ACCOUNT' });
    expect((await world.runtime().config.load()).profiles['contoso']).not.toHaveProperty('account');
  });

  it.each<[string, Paste[], string | null]>([
    ['works', [signIn], null],
    ['is refused by Microsoft', [signIn], '54005'],
    ['fails in an unknown way', [signIn], '99999'],
    ['has a wrong state', [altered((address) => address.searchParams.set('state', 'secret-state'))], null],
    ['has a wrong host', [altered((address) => (address.hostname = 'secret-host'))], null],
  ])('shows and stores nothing of the address when it %s', async (_name, pastes, failure) => {
    for (const form of [['--paste'], ['--paste', '--json']]) {
      world.signIn.failure = failure;
      const { text } = await run(pastes, ...form);
      const files = await readdir(world.paths.root, { recursive: true, withFileTypes: true });
      const contents = await Promise.all(files.filter((file) => file.isFile()).map((file) => readFile(join(file.parentPath, file.name), 'utf-8')));
      expect(pasted[0]).toContain('secret-code');
      expect(`${text}${contents.join('')}`).not.toMatch(/secret-|session_state/);
    }
  });

  it('reports every other end to a program as well', async () => {
    const unknown = await run([signIn], '--paste', '--json', '--profile', 'nobody');
    expect(unknown).toMatchObject({ code: 1, events: [{ event: 'failed', code: 'PROFILE_NOT_FOUND' }] });
    const broken = await run([() => { throw new Error('token=abc'); }], '--paste', '--json');
    expect(broken.events.at(-1)).toEqual({ event: 'failed', code: 'SIGN_IN_FAILED', message: 'The sign-in failed.' });
  });

  it.each([[['--json']], [['--paste', '--device-code']]])('refuses %j', async (flags) => {
    expect(await run([signIn], ...flags)).toMatchObject({ code: 1 });
    expect(output.join()).toContain('INVALID_INPUT');
  });
});
