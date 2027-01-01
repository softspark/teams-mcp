// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Call } from '../fakes/world.js';
import { ME, World } from '../fakes/world.js';

describe('sign-in', () => {
  let world: World;
  let call: Call;

  beforeEach(async () => {
    world = await World.create();
    world.say(world.addChat('19:a@thread.v2'), 'Hi');
    call = await world.start();
  });
  afterEach(() => world.destroy());

  /** Makes every cached access token old, so that the next call needs a new one. */
  const expireAccessTokens = async (): Promise<void> => {
    const path = join(world.paths.tokens, 'contoso.json');
    const cache = JSON.parse(await readFile(path, 'utf-8')) as { AccessToken: Record<string, Record<string, string>> };
    for (const token of Object.values(cache.AccessToken)) Object.assign(token, { expires_on: '1000', extended_expires_on: '1000' });
    await writeFile(path, JSON.stringify(cache));
  };

  it('keeps the tokens in a file only its owner can read', async () => {
    const file = await stat(join(world.paths.tokens, 'contoso.json'));
    const directory = await stat(world.paths.tokens);
    expect([file.mode & 0o777, directory.mode & 0o777]).toEqual([0o600, 0o700]);
  });

  it('renews an old access token without the user', async () => {
    await expireAccessTokens();
    expect((await call('list_chats')).isError).toBe(false);
    expect(world.signIn.requests.at(-1)?.get('grant_type')).toBe('refresh_token');
  });

  it.each([
    ['expired', '700082', 'SIGN_IN_EXPIRED', /expired/],
    ['revoked', '50173', 'SIGN_IN_EXPIRED', /revoked/],
    ['blocked by a policy', '53003', 'SIGN_IN_BLOCKED', /policy/],
    ['unknown', '99999', 'SIGN_IN_EXPIRED', /no longer valid/],
  ])('says what to do when the sign-in is %s, and works again after a new one', async (_name, number, code, message) => {
    await expireAccessTokens();
    world.signIn.failure = number;
    const answer = await call('list_chats');
    expect(answer.own.error).toMatchObject({ code, message: expect.stringMatching(message) });
    expect(answer.raw).not.toContain('secret.person');
    expect(answer.own.error).not.toHaveProperty('aadsts');
    expect(world.graph.requests).toHaveLength(0);
    world.signIn.failure = null;
    await world.logIn('contoso');
    // The running server notices the new sign-in by itself.
    expect((await call('list_chats')).isError).toBe(false);
  });

  it('renews once when Graph refuses a token before its time, and then gives up', async () => {
    let refusals = 1;
    world.graph.interfere = () => (refusals-- > 0 ? { status: 401 } : undefined);
    expect((await call('list_chats')).isError).toBe(false);
    const [refused, renewed] = world.graph.requests.map((request) => request.claims.serial);
    expect(renewed).toBeGreaterThan(refused!);
    refusals = 99;
    world.graph.requests.length = 0;
    expect((await call('list_chats')).own.error?.code).toBe('SIGN_IN_EXPIRED');
    expect(world.graph.requests).toHaveLength(2);
  });

  it('notices a logout in another process', async () => {
    await call('list_chats');
    await world.runtime().authenticator((await world.profile('contoso')).profile).logout();
    expect((await call('list_chats')).own.error?.code).toBe('NOT_SIGNED_IN');
    // The server must not write the tokens it still remembers back to the disk.
    expect(await readdir(world.paths.tokens)).toEqual([]);
    await world.logIn('contoso');
    expect((await call('list_chats')).isError).toBe(false);
  });

  it('switches to the account that signed in after a logout', async () => {
    await call('list_chats');
    await world.runtime().authenticator((await world.profile('contoso')).profile).logout();
    world.signIn.person = { ...ME.contoso, id: 'aaaaaaaa-0000-4000-8000-000000000009', username: 'other@contoso.example' };
    await world.runtime().authenticator((await world.profile('contoso')).profile).login({ kind: 'device_code', show: () => undefined });
    await call('list_chats');
    expect(world.graph.requests.at(-1)?.claims.user).toBe('aaaaaaaa-0000-4000-8000-000000000009');
    expect(await readFile(join(world.paths.tokens, 'contoso.json'), 'utf-8')).not.toContain(ME.contoso.username);
  });

  describe('missing consent', () => {
    beforeEach(async () => {
      world.signIn.approved.delete('ChatMessage.Send');
      world.signIn.approved.delete('User.ReadBasic.All');
      await expireAccessTokens();
    });

    it('stops only what needs the permission', async () => {
      const send = await call('send_message', { chat_id: 'contoso/chat/19:a@thread.v2', text: 'x', idempotency_key: 'no-consent' });
      expect(send.own.error?.code).toBe('CONSENT_MISSING');
      expect(world.organization().chats[0]?.messages).toHaveLength(1);
      expect((await call('list_chats')).isError).toBe(false);
    });

    it('list_profiles names the missing permissions', async () => {
      const { own } = await call('list_profiles');
      expect(own['profiles']).toEqual([
        expect.objectContaining({
          profile: 'contoso',
          signed_in: true,
          account: ME.contoso.username,
          features: {
            read: { state: 'works' },
            send: { state: 'missing', missing_permissions: ['ChatMessage.Send'], approved_by: 'usually_user' },
            people: { state: 'missing', missing_permissions: ['User.ReadBasic.All'], approved_by: 'usually_user' },
            channels: { state: 'off' },
            channel_send: { state: 'off' },
          },
          approval_url: expect.stringMatching(/\/adminconsent\?client_id=/),
        }),
      ]);
    });
  });

  it('tells a missing permission from a missing right', async () => {
    const refuse = (message: string): void => {
      world.graph.interfere = () => ({ status: 403, body: { error: { code: 'Forbidden', message } } });
    };
    refuse('Missing scope permissions on the request.');
    expect((await call('list_chats')).own.error?.code).toBe('CONSENT_MISSING');
    refuse('Not a member of secret.person@example.com');
    const denied = await call('list_chats');
    expect(denied.own.error).toMatchObject({ code: 'ACCESS_DENIED', status: 403 });
    expect(denied.own.error).not.toHaveProperty('graph_code');
    expect(denied.raw).not.toContain('secret.person');
  });

  it('names the permissions and who approves them when a sign-in ends without the approval', async () => {
    world.signIn.approved.delete('Chat.Read');
    const { profile } = await world.profile('contoso');
    const openBrowser = async (url: string): Promise<void> => {
      const { redirectUri, answer } = world.signIn.approve(url);
      await fetch(redirectUri, { method: 'POST', body: answer });
    };
    const login = world.runtime().authenticator(profile).login({ kind: 'browser', openBrowser });
    await expect(login).rejects.toMatchObject({
      code: 'CONSENT_MISSING',
      details: { missing_permissions: ['User.Read', 'Chat.Read', 'ChatMessage.Send', 'User.ReadBasic.All'], approved_by: 'usually_administrator' },
    });
  });

  it('signs in through the browser, for the known account', async () => {
    const { profile } = await world.profile('contoso');
    let address = new URL('https://none.example');
    const openBrowser = async (url: string): Promise<void> => {
      address = new URL(url);
      const { redirectUri, answer } = world.signIn.approve(url);
      await fetch(redirectUri, { method: 'POST', body: answer });
    };
    const authenticator = world.runtime().authenticator({ ...profile, account: ME.contoso.username });
    expect(await authenticator.login({ kind: 'browser', openBrowser })).toMatchObject({ username: ME.contoso.username });
    expect(address.pathname).toBe(`/${profile.tenant_id}/oauth2/v2.0/authorize`);
    expect(address.searchParams.get('code_challenge_method')).toBe('S256');
    expect(address.searchParams.get('login_hint')).toBe(ME.contoso.username);
    expect(address.searchParams.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+$/);
  });
});
