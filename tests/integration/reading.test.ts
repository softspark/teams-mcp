// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Call } from '../fakes/world.js';
import { ANNA, ME, World } from '../fakes/world.js';

const TEAM = '33333333-3333-4333-8333-333333333333';
const CHANNEL = `contoso/channel/${TEAM}/19:general@thread.tacv2`;

describe('reading and searching', () => {
  let world: World;
  let call: Call;

  beforeEach(async () => {
    world = await World.create();
    call = await world.start();
  });
  afterEach(() => world.destroy());

  it('offers every tool with a strict schema', async () => {
    const { tools } = await (await world.connect()).listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      'list_profiles', 'list_chats', 'read_chat', 'read_picture', 'get_changes', 'search_messages', 'find_person', 'send_message',
      'list_channels', 'read_channel', 'read_channel_picture', 'send_channel_message',
    ]);
    for (const tool of tools) expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    expect(tools.filter((tool) => !tool.annotations?.readOnlyHint).map((tool) => tool.name)).toEqual(['send_message', 'send_channel_message']);
    expect(tools.find((tool) => tool.name === 'get_changes')?.inputSchema.required).toEqual(['trigger']);
  });

  it('refuses unknown tools and unknown arguments', async () => {
    expect((await call('list_profiles', { profile: 'contoso' })).own.error?.code).toBe('INVALID_INPUT');
    expect((await call('delete_chat')).own.error?.code).toBe('INVALID_INPUT');
    expect((await call('list_chats', { profil: 'contoso' })).own.error?.code).toBe('INVALID_INPUT');
  });

  it('lists chats page by page, latest first, with their unread state', async () => {
    for (let index = 0; index < 5; index += 1) {
      const chat = world.addChat(`19:c${index}@thread.v2`, { topic: index === 0 ? 'Topic' : null });
      world.say(chat, `<p>hello <b>${index}</b></p>`);
      world.clock.advance(1000);
      if (index % 2 === 0) chat.readUntil = new Date(world.clock.now()).toISOString();
    }
    const first = await call('list_chats', { limit: 3 });
    const second = await call('list_chats', { limit: 3, cursor: first.own['next_cursor'] });
    const all = [...first.teams.chats, ...second.teams.chats];
    expect(all.map((chat) => chat.last_message.preview)).toEqual([4, 3, 2, 1, 0].map((index) => `hello **${index}**`));
    expect(all.map((chat) => chat.name)).toEqual([...Array(4).fill('Anna Example'), 'Topic']);
    expect(second.own['next_cursor']).toBeNull();
    const unread = await call('list_chats', { limit: 1, unread_only: true });
    expect(unread.teams.chats).toMatchObject([{ chat_id: 'contoso/chat/19:c3@thread.v2', unread: true }]);
  });

  it('shows deleted, system and empty previews', async () => {
    const chat = world.addChat('19:a@thread.v2');
    world.addChat('19:empty@thread.v2', { members: [] });
    world.say(chat, 'gone', { deletedDateTime: new Date(world.clock.now()).toISOString() });
    world.clock.advance(1);
    const { teams } = await call('list_chats');
    expect(teams.chats[0].last_message.preview).toBe('(deleted)');
    expect(teams.chats[1]).toMatchObject({ name: 'chat without a name', last_message: null, unread: false });
    world.say(chat, '<systemEventMessage/>', { messageType: 'systemEventMessage', from: null });
    const read = await call('read_chat', { chat_id: 'contoso/chat/19:a@thread.v2' });
    expect(read.teams.messages.map((message: { kind: string }) => message.kind).sort()).toEqual(['deleted', 'system']);
  });

  it('reads a chat to its beginning without gaps, also for messages of the same moment', async () => {
    const chat = world.addChat('19:long@thread.v2');
    for (let index = 0; index < 120; index += 1) {
      world.say(chat, `m${index}`);
      if (index % 7 === 0) world.clock.advance(10);
    }
    const seen: string[] = [];
    let cursor: unknown;
    do {
      const page = await call('read_chat', { chat_id: 'contoso/chat/19:long@thread.v2', limit: 17, ...(cursor ? { cursor } : {}) });
      seen.push(...page.teams.messages.map((message: { text: string }) => message.text));
      cursor = page.own['next_cursor'];
    } while (cursor);
    expect(seen).toHaveLength(120);
    expect(new Set(seen).size).toBe(120);
  });

  it('refuses a cursor of another chat', async () => {
    const chat = world.addChat('19:a@thread.v2');
    world.addChat('19:b@thread.v2');
    world.say(chat, '1');
    world.say(chat, '2');
    const { own } = await call('read_chat', { chat_id: 'contoso/chat/19:a@thread.v2', limit: 1 });
    const answer = await call('read_chat', { chat_id: 'contoso/chat/19:b@thread.v2', cursor: own['next_cursor'] });
    expect(answer.own.error?.code).toBe('INVALID_INPUT');
  });

  it('shows mentions, apps, importance and subject', async () => {
    const chat = world.addChat('19:a@thread.v2');
    world.say(chat, '<at id="0">Me</at> look', {
      from: { application: { displayName: 'Build' } } as never,
      importance: 'urgent',
      subject: 'Release',
      mentions: [{ mentionText: 'Me', mentioned: { user: { id: ME.contoso.id } } }],
    });
    const { teams } = await call('read_chat', { chat_id: 'contoso/chat/19:a@thread.v2' });
    expect(teams.messages[0]).toMatchObject({
      text: '@Me look', from: { name: 'Build (app)' }, importance: 'urgent', subject: 'Release', mentions: [{ name: 'Me', is_me: true }],
    });
  });

  it('searches with a cursor and leaves out what is not a chat', async () => {
    const hit = (id: string, chatId?: string) => ({
      summary: `found <c0>${id}</c0>`,
      resource: { id, chatId, createdDateTime: '2026-03-01T10:00:00Z', from: { emailAddress: { name: 'Anna', address: ANNA.mail } } },
    });
    world.organization().hits = [hit('1', '19:a@thread.v2'), hit('2'), hit('3', '19:b@thread.v2')];
    const first = await call('search_messages', { query: 'found', limit: 2 });
    expect(first.own['left_out']).toBe(1);
    expect(first.teams.messages).toEqual([
      {
        chat_id: 'contoso/chat/19:a@thread.v2', message_id: 'contoso/message/1', sent_at: '2026-03-01T10:00:00Z',
        from: { name: 'Anna', email: ANNA.mail }, excerpt: 'found 1',
        web_url: 'https://teams.microsoft.com/l/message/19%3Aa%40thread.v2/1?context=%7B%22contextType%22%3A%22chat%22%7D',
      },
    ]);
    const cursor = first.own['next_cursor'];
    expect((await call('search_messages', { query: 'found', limit: 2, cursor })).own['next_cursor']).toBeNull();
    expect((await call('search_messages', { query: 'other', cursor })).own.error?.code).toBe('INVALID_INPUT');
  });

  it('finds people by name and by address', async () => {
    const expected = [{ person_id: `contoso/person/${ANNA.id}`, name: ANNA.displayName, email: ANNA.mail }];
    expect((await call('find_person', { query: 'ann"a' })).teams.people).toEqual([]);
    expect((await call('find_person', { query: 'anna' })).teams.people).toEqual(expected);
    expect((await call('find_person', { query: ANNA.mail })).teams.people).toEqual(expected);
    expect((await call('find_person', { query: "o'neil@contoso.example" })).teams.people).toEqual([]);
    expect(world.graph.requests.at(-1)?.query.get('$filter')).toContain("'o''neil@contoso.example'");
    expect((await call('find_person', { query: ' a ' })).own.error?.code).toBe('INVALID_INPUT');
  });

  describe('channels', () => {
    it('are off until somebody switches them on', async () => {
      expect((await call('list_channels')).own.error?.code).toBe('FEATURE_DISABLED');
      expect((await call('read_channel', { channel_id: CHANNEL })).own.error?.code).toBe('FEATURE_DISABLED');
      const send = await call('send_channel_message', { channel_id: CHANNEL, text: 'x', idempotency_key: 'channel-off' });
      expect(send.own.error?.code).toBe('FEATURE_DISABLED');
    });

    describe('switched on', () => {
      const general = { id: '19:general@thread.tacv2', displayName: 'General', messages: [] as never[] };
      beforeEach(async () => {
        general.messages.length = 0;
        world.organization().teams = [{ id: TEAM, displayName: 'Sales', channels: [general] }];
        await world.runtime().config.updateProfile('contoso', (profile) => ({
          ...profile,
          features: { ...profile.features, channels: true, channel_send: true },
        }));
      });

      it('lists teams, then channels', async () => {
        const { teams } = await call('list_channels');
        expect(teams.teams).toEqual([{ team_id: `contoso/team/${TEAM}`, name: 'Sales' }]);
        const channels = await call('list_channels', { team_id: teams.teams[0].team_id });
        expect(channels.teams.channels).toEqual([{ channel_id: CHANNEL, name: 'General' }]);
      });

      it('reads messages with replies, page by page', async () => {
        world.say(general, 'one', { replies: [world.say({ messages: [] }, 'answer')], 'replies@odata.nextLink': 'more' });
        world.say(general, 'two');
        const first = await call('read_channel', { channel_id: CHANNEL, limit: 1 });
        expect(first.teams.messages).toMatchObject([{ text: 'one', more_replies: true, replies: [{ text: 'answer' }] }]);
        const second = await call('read_channel', { channel_id: CHANNEL, limit: 1, cursor: first.own['next_cursor'] });
        expect(second.teams.messages).toMatchObject([{ text: 'two', replies: [] }]);
      });

      it('refuses a cursor that climbs out of the channel', async () => {
        world.say(general, 'one');
        world.say(general, 'two');
        const { own } = await call('read_channel', { channel_id: CHANNEL, limit: 1 });
        const envelope = JSON.parse(Buffer.from(String(own['next_cursor']), 'base64url').toString('utf-8'));
        for (const next of ['/teams/../me/chats?x=1', '/teams/%2E%2e/me/chats?x=1', '/me/chats?x=1']) {
          const cursor = Buffer.from(JSON.stringify({ ...envelope, data: { ...envelope.data, next } })).toString('base64url');
          expect((await call('read_channel', { channel_id: CHANNEL, cursor })).own.error?.code).toBe('INVALID_INPUT');
        }
      });

      it('sends once, with a mention, as a new message or a reply', async () => {
        const message = { channel_id: CHANNEL, text: `Hi @{${ANNA.mail}}`, idempotency_key: 'channel-message-1' };
        const sent = await call('send_channel_message', message);
        expect(sent.own['status']).toBe('sent');
        expect(sent.teams.mentions).toEqual([ANNA.displayName]);
        expect((await call('send_channel_message', message)).own['status']).toBe('already_sent');
        const reply = { ...message, text: 'yes', reply_to: sent.own['message_id'], idempotency_key: 'channel-reply-1' };
        expect((await call('send_channel_message', { ...reply, dry_run: true })).own['status']).toBe('dry_run');
        await call('send_channel_message', reply);
        expect(world.graph.count('POST', /replies$/)).toBe(1);
      });

      it('does not guess whether a lost message arrived', async () => {
        const message = { channel_id: CHANNEL, text: 'Hello', idempotency_key: 'channel-lost-1' };
        world.graph.interfere = ({ method }) => (method === 'POST' ? 'drop_after' : undefined);
        await call('send_channel_message', message);
        world.graph.interfere = () => undefined;
        expect((await call('send_channel_message', message)).own.error?.code).toBe('SEND_OUTCOME_UNKNOWN');
        expect(general.messages).toHaveLength(1);
      });

      it('refuses a mention nobody answers to', async () => {
        const message = { channel_id: CHANNEL, text: 'Hi @{eve@contoso.example}', idempotency_key: 'channel-eve' };
        expect((await call('send_channel_message', message)).own.error?.code).toBe('MENTION_UNRESOLVED');
      });
    });
  });
});
