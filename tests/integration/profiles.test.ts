// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Call } from '../fakes/world.js';
import { ANNA, World } from '../fakes/world.js';

const CHAT = '19:shared@thread.v2';

describe('two organizations', () => {
  let world: World;
  let call: Call;

  beforeEach(async () => {
    world = await World.create(['contoso', 'fabrikam']);
    // The same chat id in both: only the profile can tell them apart.
    world.say(world.addChat(CHAT, { topic: 'Contoso chat' }), 'from contoso');
    world.say(world.addChat(CHAT, { topic: 'Fabrikam chat', organization: 'fabrikam' }), 'from fabrikam');
    call = await world.start();
  });
  afterEach(() => world.destroy());

  it('refuses to guess a profile', async () => {
    const answer = await call('list_chats');
    expect(answer.own.error).toMatchObject({ code: 'PROFILE_REQUIRED', profiles: ['contoso', 'fabrikam'] });
    expect(world.graph.requests).toHaveLength(0);
  });

  it('uses the default profile when one is set', async () => {
    await world.runtime().config.setDefault('fabrikam');
    expect((await call('list_chats')).own['profile']).toBe('fabrikam');
  });

  it('reads each organization with its own sign-in', async () => {
    const [contoso, fabrikam] = await Promise.all([
      call('list_chats', { profile: 'contoso' }),
      call('list_chats', { profile: 'fabrikam' }),
    ]);
    expect(contoso.teams.chats[0]).toMatchObject({ chat_id: `contoso/chat/${CHAT}`, name: 'Contoso chat' });
    expect(fabrikam.teams.chats[0]).toMatchObject({ chat_id: `fabrikam/chat/${CHAT}`, name: 'Fabrikam chat' });
  });

  it.each([
    ['read_chat', { chat_id: `contoso/chat/${CHAT}` }],
    ['send_message', { chat_id: `contoso/chat/${CHAT}`, text: 'Hello', idempotency_key: 'mix-up-01' }],
    ['send_message', { chat_id: `fabrikam/chat/${CHAT}`, text: 'Hello', reply_to: 'contoso/message/1', idempotency_key: 'mix-up-02' }],
    ['send_message', { chat_id: `fabrikam/chat/${CHAT}`, text: `Hi @{contoso/person/${ANNA.id}}`, idempotency_key: 'mix-up-03' }],
  ])('%s refuses an id of the other profile and sends nothing', async (tool, args) => {
    const answer = await call(tool, { profile: 'fabrikam', ...args });
    expect(answer.own.error?.code).toBe('PROFILE_MISMATCH');
    expect(world.graph.count('POST', /./)).toBe(0);
  });

  it('refuses a mark and a cursor of the other profile', async () => {
    const chat = world.organization().chats[0]!;
    world.say(chat, 'second');
    const { own } = await call('get_changes', { profile: 'contoso', trigger: 'user' });
    const read = await call('read_chat', { profile: 'contoso', chat_id: `contoso/chat/${CHAT}`, limit: 1 });
    const changes = await call('get_changes', { profile: 'fabrikam', trigger: 'user', mark: own['next_mark'] });
    const page = await call('read_chat', {
      profile: 'fabrikam',
      chat_id: `fabrikam/chat/${CHAT}`,
      cursor: read.own['next_cursor'],
    });
    expect(changes.own.error?.code).toBe('PROFILE_MISMATCH');
    expect(page.own.error?.code).toBe('PROFILE_MISMATCH');
  });

  it('refuses an idempotency key that was used in the other organization', async () => {
    const send = (profile: string) =>
      call('send_message', { profile, chat_id: `${profile}/chat/${CHAT}`, text: 'Hello', idempotency_key: 'one-key-for-two' });
    expect((await send('contoso')).own['status']).toBe('sent');
    expect((await send('fabrikam')).own.error?.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(world.organization('fabrikam').chats[0]?.messages).toHaveLength(1);
  });

  it('does not keep the account of another organization that signed in', async () => {
    const { profile } = await world.profile('contoso');
    const authenticator = world.runtime().authenticator(profile);
    world.signIn.person = { tenant: '22222222-2222-4222-8222-222222222222', id: 'x', username: 'me@fabrikam.example' };
    await authenticator.logout();
    await expect(authenticator.login({ kind: 'device_code', show: () => undefined })).rejects.toMatchObject({ code: 'WRONG_ACCOUNT' });
    await expect(authenticator.identity()).rejects.toMatchObject({ code: 'NOT_SIGNED_IN' });
  });
});
