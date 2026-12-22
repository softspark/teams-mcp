// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openMessage } from '../../src/live/envelope.js';
import type { FakeChat } from '../fakes/graph.js';
import { LiveWorld } from '../fakes/live-world.js';
import type { Call, World } from '../fakes/world.js';

// The only function that decrypts. It works as always, but the tests see whether anybody called it.
vi.mock(import('../../src/live/envelope.js'), async (original) => {
  const module = await original();
  return { ...module, openMessage: vi.fn(module.openMessage) };
});

const OPEN = '19:open@thread.v2';
const PRIVATE = '19:private@thread.v2';
const SECRET = 'dinner at eight';
const MINUTE = 60_000;

describe('chats that are left out', () => {
  let live: LiveWorld;
  let world: World;
  let open: FakeChat;
  let closed: FakeChat;
  let call: Call;

  beforeEach(async () => {
    vi.mocked(openMessage).mockClear();
    live = await LiveWorld.create(['contoso'], {}, 'this process');
    world = live.world;
    open = world.addChat(OPEN);
    closed = world.addChat(PRIVATE);
    call = await world.start();
  });
  afterEach(() => live.destroy());

  const profile = (...args: string[]) => live.run('profile', ...args);
  const askedFor = (id: string): number => world.graph.requests.filter(({ path }) => path.includes(id)).length;
  const texts = (answer: { teams: { changes: { text: string }[] } }): string[] => answer.teams.changes.map((change) => change.text);

  describe.each([
    ['when all others are open', false],
    ['when only some chats are allowed and it is one of them', true],
  ])('%s', (_name, isLimited) => {
    beforeEach(async () => {
      if (isLimited) for (const id of [OPEN, PRIVATE]) await profile('allow-chat', 'contoso', id);
      expect((await profile('block-chat', 'contoso', `contoso/chat/${PRIVATE}`)).text).toContain('Left out: 1');
    });

    it('are not listed, read, searched or written to', async () => {
      const { id } = world.say(closed, SECRET);
      world.say(open, 'work');
      world.organization().hits = [OPEN, PRIVATE].map((chatId) => ({ summary: chatId === OPEN ? 'work' : SECRET, resource: { id: '1', chatId } }));
      const chat_id = `contoso/chat/${PRIVATE}`;
      const list = await call('list_chats');
      const search = await call('search_messages', { query: 'x' });
      expect(list.teams.chats.map((chat: { chat_id: string }) => chat.chat_id)).toEqual([`contoso/chat/${OPEN}`]);
      expect(search.own['left_out']).toBe(1);
      const picture = { chat_id, message_id: `contoso/message/${id}`, picture_id: 'contoso/picture/abc' };
      const refused = [
        await call('read_chat', { chat_id }),
        await call('read_picture', picture),
        await call('send_message', { chat_id, text: 'x', idempotency_key: 'left-out-1' }),
      ];
      for (const answer of refused) expect(answer.own.error).toMatchObject({ code: 'CHAT_NOT_ALLOWED', message: expect.stringContaining('left this chat out') });
      expect([list, search, ...refused].map((answer) => answer.raw).join()).not.toContain(SECRET);
      expect(askedFor(PRIVATE)).toBe(0);
    });

    it('do not show in the messages of the relay, and are not even decrypted', async () => {
      await live.watch();
      world.clock.advance(MINUTE);
      const { own } = await call('get_changes', { trigger: 'schedule' });
      world.clock.advance(MINUTE);
      const hidden = world.say(closed, SECRET);
      // Content that cannot be opened would be counted as refused if anybody tried.
      await live.notify(closed, hidden, {
        alter: (body) => ({ ...body, value: body.value.map((item) => ({ ...item, encryptedContent: { ...(item['encryptedContent'] as object), data: 'AAAA' } })) }),
      });
      await live.notify(closed, hidden, {
        changeType: 'deleted',
        alter: (body) => ({ ...body, value: body.value.map(({ encryptedContent: _content, ...item }) => item) }),
      });
      await live.notify(open, world.say(open, 'work'));
      const answer = await call('get_changes', { trigger: 'schedule', mark: own['next_mark'] });
      expect(texts(answer)).toEqual(['work']);
      expect(answer.own).not.toHaveProperty('refused_notifications');
      expect(askedFor(PRIVATE)).toBe(0);
    });

    it.each([
      ['nothing', ''],
      ['another kind of address', `users('me')/chats('${PRIVATE}')/messages('1')`],
      ['no message', `chats('${PRIVATE}')`],
      ['an encoded id', `chats('${encodeURIComponent(PRIVATE)}')/messages('1')`],
      ['an id with a space', `chats('${PRIVATE} ')/messages('1')`],
      ['other letters', `CHATS('${PRIVATE.toUpperCase()}')/messages('1')`],
    ])('are not decrypted when the notification names them by %s', async (_form, resource) => {
      await live.watch();
      world.clock.advance(MINUTE);
      const { own } = await call('get_changes', { trigger: 'schedule' });
      world.clock.advance(MINUTE);
      const hidden = world.say(closed, SECRET);
      await live.notify(closed, hidden, { alter: (body) => ({ ...body, value: body.value.map((item) => ({ ...item, resource })) }) });
      const answer = await call('get_changes', { trigger: 'schedule', mark: own['next_mark'] });
      expect(answer.own.error).toBeUndefined();
      expect(vi.mocked(openMessage)).not.toHaveBeenCalled();
      expect(answer.raw).not.toContain(SECRET);
      expect(askedFor(PRIVATE)).toBe(0);
    });

    it('cost no message of an open chat: what names no chat is read from Microsoft instead', async () => {
      await live.watch();
      world.clock.advance(MINUTE);
      const { own } = await call('get_changes', { trigger: 'user' });
      world.clock.advance(MINUTE);
      await live.notify(open, world.say(open, 'work'), { alter: (body) => ({ ...body, value: body.value.map((item) => ({ ...item, resource: 'x' })) }) });
      const first = await call('get_changes', { trigger: 'user', mark: own['next_mark'] });
      expect(first.own['refused_notifications']).toBe(1);
      expect(texts(first)).toEqual([]);
      world.clock.advance(MINUTE);
      const second = await call('get_changes', { trigger: 'user', mark: first.own['next_mark'] });
      expect(texts(second)).toEqual(['work']);
      expect(vi.mocked(openMessage)).not.toHaveBeenCalled();
    });

    it('stay out when only the encrypted part names them', async () => {
      await live.watch();
      world.clock.advance(MINUTE);
      const { own } = await call('get_changes', { trigger: 'schedule' });
      const resource = `chats('${OPEN}')/messages('1')`;
      await live.notify(closed, world.say(closed, SECRET), { alter: (body) => ({ ...body, value: body.value.map((item) => ({ ...item, resource })) }) });
      const answer = await call('get_changes', { trigger: 'schedule', mark: own['next_mark'] });
      expect(answer.own.error).toBeUndefined();
      expect(answer.raw).not.toContain(SECRET);
    });
  });

  it('are not read by get_changes without a relay, also when a mark is in the middle of one', async () => {
    await live.run('relay', 'remove');
    call = await world.start();
    const { own } = await call('get_changes', { trigger: 'user' });
    world.clock.advance(MINUTE);
    for (let index = 0; index < 120; index += 1) world.say(closed, SECRET);
    world.say(open, 'work');
    world.clock.advance(MINUTE);
    const first = await call('get_changes', { trigger: 'user', mark: own['next_mark'], limit: 10 });
    expect(first.own['complete']).toBe(false);
    await profile('block-chat', 'contoso', PRIVATE);
    const before = askedFor(PRIVATE);
    const rest = await call('get_changes', { trigger: 'user', mark: first.own['next_mark'] });
    expect(rest.own['complete']).toBe(true);
    expect(rest.raw).not.toContain(SECRET);
    expect(askedFor(PRIVATE)).toBe(before);
  });

  it('are managed on the command line and counted in the status', async () => {
    await profile('block-chat', 'contoso', PRIVATE, OPEN);
    expect((await profile('list')).text).toContain('2 left out');
    expect((await call('list_profiles')).own['profiles']).toMatchObject([{ left_out_chats: 2 }]);
    expect((await profile('allow-chat', 'contoso', PRIVATE)).text).toContain('stays left out');
    await profile('unblock-chat', 'contoso', PRIVATE.toUpperCase().replace('19:PRIVATE', '19:private'));
    expect((await profile('list')).text).toContain('1 left out');
    await profile('unblock-chat', 'contoso', `contoso/chat/${OPEN}`);
    expect((await profile('list')).text).not.toContain('left out');
    expect((await profile('block-chat', 'contoso', 'fabrikam/chat/19:x@thread.v2')).text).toContain('PROFILE_MISMATCH');
    expect((await profile('block-chat', 'contoso', 'everything')).text).toContain('INVALID_INPUT');
  });
});
