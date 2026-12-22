// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeChat, FakeRequest } from '../fakes/graph.js';
import type { Answer, Call } from '../fakes/world.js';
import { World } from '../fakes/world.js';

const CHAT = '19:program@thread.v2';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SEND = { chat_id: `contoso/chat/${CHAT}`, text: 'Hello', idempotency_key: 'program-message-1' };

describe('a program that keeps one server running', () => {
  let world: World;
  let chat: FakeChat;
  let call: Call;

  /** The sign-in library looks at the real clock. Here both clocks move together. */
  const pass = (milliseconds: number): void => {
    world.clock.advance(milliseconds);
    vi.setSystemTime(world.clock.now());
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-03-02T10:00:00Z') });
    world = await World.create();
    chat = world.addChat(CHAT);
    world.say(chat, 'Hi');
    call = await world.start();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await world.destroy();
  });

  const isSend = ({ method, path }: FakeRequest): boolean => method === 'POST' && path.endsWith('/messages');
  const errorOf = (answer: Answer): unknown => answer.own.error;

  describe('for hours', () => {
    it('renews the access token by itself, each time with the newest refresh token', async () => {
      world.signIn.requests.length = 0;
      for (let hour = 0; hour < 48; hour += 1) {
        expect(errorOf(await call('list_chats'))).toBeUndefined();
        pass(HOUR);
      }
      const used = world.signIn.requests.map((request) => request.get('refresh_token'));
      expect(used.length).toBeGreaterThanOrEqual(47);
      expect(new Set(used).size).toBe(used.length);
      expect(world.graph.requests.at(-1)!.claims.serial).toBeGreaterThan(world.graph.requests[0]!.claims.serial);
    });

    it('asks for one new token when many calls need it at once', async () => {
      pass(2 * HOUR);
      world.signIn.requests.length = 0;
      const answers = await Promise.all(Array.from({ length: 8 }, () => call('read_chat', { chat_id: SEND.chat_id })));
      expect(answers.every((answer) => !answer.isError)).toBe(true);
      expect(world.signIn.requests).toHaveLength(1);
    });

    it('does not grow', async () => {
      setFlagsFromString('--expose-gc');
      const collect = runInNewContext('gc') as () => void;
      const work = async (rounds: number): Promise<number> => {
        for (let index = 0; index < rounds; index += 1) {
          await call('list_chats');
          await call('read_chat', { chat_id: SEND.chat_id });
          await call('get_changes', { trigger: 'user', since: new Date(world.clock.now() - MINUTE).toISOString() });
          await call('read_chat', { chat_id: 'contoso/chat/19:missing@thread.v2' });
          pass(10 * MINUTE);
          // The fakes remember everything; the server must not.
          world.graph.requests.length = world.signIn.requests.length = world.clock.sleeps.length = 0;
        }
        collect();
        return process.memoryUsage().heapUsed;
      };
      // One sample moves by more than a megabyte with the compiler's own memory; the lowest of several does not.
      const lowest = async (samples: number): Promise<number> => {
        let least = Infinity;
        for (let index = 0; index < samples; index += 1) least = Math.min(least, await work(100));
        return least;
      };
      // Until about 3000 calls the runtime itself grows, most of all when it counts the coverage.
      await work(700);
      const before = await lowest(2);
      await work(300);
      const after = await lowest(2);
      // Tried with a server that leaks on purpose: from two kilobytes per call on it fails. Less is lost in the
      // megabyte or two by which the runtime moves on its own.
      expect(after - before).toBeLessThan(1_000_000);
    }, 60_000);

    it('keeps a pause Microsoft asked for when only the choice of chats changes', async () => {
      world.graph.interfere = () => ({ status: 429, headers: { 'retry-after': '300' } });
      await call('list_chats');
      await world.runtime().config.updateProfile('contoso', (profile) => ({ ...profile, blocked_chats: ['19:x@thread.v2'] }));
      expect(errorOf(await call('list_chats'))).toMatchObject({ code: 'THROTTLED' });
      expect(world.graph.requests).toHaveLength(1);
    });
  });

  describe('gets a stable code', () => {
    const goOffline = (): void => {
      world.signIn.interfere = () => {
        throw new TypeError('fetch failed for secret.person@example.com');
      };
    };

    it('for "no connection", while reading and while renewing the sign-in', async () => {
      world.graph.interfere = () => 'drop';
      expect(errorOf(await call('list_chats'))).toMatchObject({ code: 'NO_CONNECTION' });
      pass(2 * HOUR);
      goOffline();
      const answer = await call('list_chats');
      expect(errorOf(answer)).toMatchObject({ code: 'NO_CONNECTION' });
      expect(answer.raw).not.toContain('secret');
      expect((await call('list_profiles')).own['profiles']).toMatchObject([
        { signed_in: true, features: { read: { state: 'missing', problem_code: 'NO_CONNECTION' } } },
      ]);
      world.signIn.interfere = () => undefined;
      world.graph.interfere = () => undefined;
      expect(errorOf(await call('list_chats'))).toBeUndefined();
    });

    it('for a page of somebody else instead of an answer', async () => {
      pass(2 * HOUR);
      world.signIn.interfere = () => new Response('<html>Welcome to the hotel</html>');
      expect(errorOf(await call('list_chats'))).toMatchObject({ code: 'NO_CONNECTION' });
    });

    it('for "Microsoft has a problem", which signing in again would not solve', async () => {
      pass(2 * HOUR);
      world.signIn.interfere = () => new Response('busy', { status: 503 });
      expect(errorOf(await call('list_chats'))).toMatchObject({ code: 'GRAPH_UNAVAILABLE' });
      world.signIn.interfere = () => undefined;
      expect(errorOf(await call('list_chats'))).toBeUndefined();
    });

    it('for "wait n seconds", and does not ask again before', async () => {
      pass(2 * HOUR);
      let asked = 0;
      world.signIn.interfere = () => {
        asked += 1;
        return new Response('{}', { status: 429, headers: { 'retry-after': '90' } });
      };
      expect(errorOf(await call('list_chats'))).toMatchObject({ code: 'THROTTLED', retry_after_seconds: 90 });
      pass(30_000);
      expect(errorOf(await call('list_chats'))).toMatchObject({ code: 'THROTTLED', retry_after_seconds: 60 });
      expect(asked).toBe(1);
      world.signIn.interfere = () => undefined;
      pass(60_000);
      expect(errorOf(await call('list_chats'))).toBeUndefined();
    });

    it('for the daily limit, with the seconds left', async () => {
      const { own } = await call('get_changes', { trigger: 'schedule' });
      pass(3 * HOUR);
      const answer = await call('get_changes', { trigger: 'schedule', mark: own['next_mark'] });
      expect(errorOf(answer)).toMatchObject({ code: 'POLLING_LIMIT', retry_after_seconds: 20 * 3600 });
    });

    it('for "sign in again"', async () => {
      pass(2 * HOUR);
      world.signIn.failure = '700082';
      expect(errorOf(await call('list_chats'))).toMatchObject({ code: 'SIGN_IN_EXPIRED' });
    });

    it.each([
      ['ChatMessage.Send', 'send_message', SEND, 'usually_user'],
      ['Chat.Read', 'list_chats', {}, 'usually_administrator'],
      ['ChannelMessage.Read.All', 'read_channel', { channel_id: 'contoso/channel/33333333-3333-4333-8333-333333333333/19:g@thread.tacv2' }, 'administrator'],
    ])('for a missing %s, with its name and who approves it', async (permission, tool, args, approvedBy) => {
      await world.runtime().config.updateProfile('contoso', (profile) => ({ ...profile, features: { ...profile.features, channels: true } }));
      const expected = { code: 'CONSENT_MISSING', missing_permissions: [permission], approved_by: approvedBy };
      world.graph.interfere = (request) =>
        request.claims.scopes.includes(permission) && !request.path.endsWith('/members') && request.path !== `/chats/${CHAT}`
          ? { status: 403, body: { error: { code: 'Forbidden', message: 'Missing scope permissions' } } }
          : undefined;
      if (permission !== 'ChannelMessage.Read.All') expect(errorOf(await call(tool, args))).toMatchObject(expected);
      world.graph.interfere = () => undefined;
      world.signIn.approved.delete(permission);
      pass(2 * HOUR);
      expect(errorOf(await call(tool, args))).toMatchObject(expected);
    });
  });

  describe('learns whether a message left', () => {
    const send = (more: object = {}): Promise<Answer> => call('send_message', { ...SEND, ...more });

    it.each<[string, () => void, string]>([
      ['Microsoft refused it', () => (world.graph.interfere = (request) => (isSend(request) ? { status: 403 } : undefined)), 'ACCESS_DENIED'],
      ['the limit was reached', () => (world.graph.interfere = (request) => (isSend(request) ? { status: 429, headers: { 'retry-after': '99' } } : undefined)), 'THROTTLED'],
      ['the connection was gone before', () => (world.graph.interfere = () => 'drop'), 'NO_CONNECTION'],
      ['nobody is signed in', () => (world.signIn.failure = '700082'), 'SIGN_IN_EXPIRED'],
    ])('not_sent: %s', async (_name, break_, code) => {
      pass(2 * HOUR);
      break_();
      expect(errorOf(await send())).toMatchObject({ code, delivery: 'not_sent' });
      expect(chat.messages).toHaveLength(1);
    });

    it('not_sent: wrong arguments and a key of another message', async () => {
      expect(errorOf(await send({ text: '' }))).toMatchObject({ code: 'INVALID_INPUT', delivery: 'not_sent' });
      expect(errorOf(await send({ idempotency_key: 7 }))).toMatchObject({ code: 'INVALID_INPUT', delivery: 'not_sent' });
      await send();
      expect(errorOf(await send({ text: 'other' }))).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', delivery: 'not_sent' });
    });

    it.each<[string, 'drop' | 'drop_after' | { status: number }]>([
      ['the connection broke', 'drop'],
      ['the answer was lost', 'drop_after'],
      ['the server failed', { status: 500 }],
      ['a gateway gave up', { status: 408 }],
    ])('unknown: %s, and still unknown when the repeat fails for another reason', async (_name, interference) => {
      world.graph.interfere = (request) => (isSend(request) ? interference : undefined);
      expect(errorOf(await send())).toMatchObject({ code: 'SEND_OUTCOME_UNKNOWN', delivery: 'unknown' });
      world.graph.interfere = () => 'drop';
      expect(errorOf(await send())).toMatchObject({ code: 'NO_CONNECTION', delivery: 'unknown' });
      pass(2 * HOUR);
      world.signIn.failure = '700082';
      expect(errorOf(await send())).toMatchObject({ code: 'SIGN_IN_EXPIRED', delivery: 'unknown' });
      expect(world.graph.requests.filter(isSend)).toHaveLength(1);
    });

    it('reads tell nothing about a delivery', async () => {
      world.graph.interfere = () => 'drop';
      expect(errorOf(await call('list_chats'))).not.toHaveProperty('delivery');
    });

    it('sent, also when the disk is full afterwards, and never twice', async () => {
      const runtime = world.runtime();
      vi.spyOn(runtime.ledger, 'complete').mockRejectedValueOnce(new Error('ENOSPC'));
      const client = await world.connect(runtime);
      const again = async (): Promise<unknown> => JSON.parse(((await client.callTool({ name: 'send_message', arguments: SEND })).content as { text: string }[])[0]!.text);
      expect(await again()).toMatchObject({ status: 'sent' });
      expect(await again()).toMatchObject({ status: 'already_sent' });
      expect(chat.messages).toHaveLength(2);
    });

    it('nothing leaves when the key cannot be written down', async () => {
      await rm(world.paths.sent, { recursive: true, force: true });
      await mkdir(`${world.paths.root}/state`, { recursive: true });
      await writeFile(world.paths.sent, 'a file where the directory should be');
      expect((await send()).isError).toBe(true);
      expect(world.graph.requests.filter(isSend)).toHaveLength(0);
      await chmod(world.paths.sent, 0o600);
    });

    it('can look without sending', async () => {
      const check = (): Promise<Answer> => send({ check_only: true });
      expect((await check()).own['status']).toBe('not_sent');
      expect(chat.messages).toHaveLength(1);
      world.graph.interfere = (request) => (isSend(request) ? 'drop_after' : undefined);
      await send();
      world.graph.interfere = () => undefined;
      expect((await check()).own).toMatchObject({ status: 'already_sent', message_id: expect.any(String) });
      expect(chat.messages).toHaveLength(2);
      expect(errorOf(await send({ check_only: true, dry_run: true }))).toMatchObject({ code: 'INVALID_INPUT' });
    });

    const mention = { text: 'Hello @{anna@contoso.example}' };
    it.each<[string, () => unknown]>([
      ['the chat is gone', () => (world.organization().chats.length = 0)],
      ['a mentioned member left', () => (chat.members.length = 1)],
      ['the connection is gone', () => (world.graph.interfere = () => 'drop')],
      ['sending was switched off', () => world.runtime().config.updateProfile('contoso', (profile) => ({ ...profile, features: { ...profile.features, send: false } }))],
      ['the chat was left out', () => world.runtime().config.updateProfile('contoso', (profile) => ({ ...profile, blocked_chats: [CHAT] }))],
    ])('finds a recorded message although %s, and asks nobody', async (_name, change) => {
      const sent = await send(mention);
      await change();
      const before = world.graph.requests.length;
      expect((await send({ ...mention, check_only: true })).own).toEqual({
        profile: 'contoso', status: 'already_sent', message_id: sent.own['message_id'], sent_at: sent.own['sent_at'],
      });
      expect((await send({ ...mention, check_only: true, idempotency_key: 'never-used-1' })).own['status']).toBe('not_sent');
      expect(errorOf(await send({ check_only: true }))).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      expect(world.graph.requests).toHaveLength(before);
    });

    it('does not look into a left-out chat for a message that was cut off', async () => {
      world.graph.interfere = (request) => (isSend(request) ? 'drop_after' : undefined);
      await send();
      world.graph.interfere = () => undefined;
      await world.runtime().config.updateProfile('contoso', (profile) => ({ ...profile, blocked_chats: [CHAT] }));
      const before = world.graph.requests.length;
      expect(errorOf(await send({ check_only: true }))).toMatchObject({ code: 'CHAT_NOT_ALLOWED', delivery: 'unknown' });
      expect(world.graph.requests).toHaveLength(before);
    });

    it('finds a recorded message to a channel although the mentioned person left', async () => {
      const team = '33333333-3333-4333-8333-333333333333';
      const channel = { id: '19:general@thread.tacv2', displayName: 'General', messages: [] };
      world.organization().teams = [{ id: team, displayName: 'Sales', channels: [channel] }];
      await world.runtime().config.updateProfile('contoso', (profile) => ({ ...profile, features: { ...profile.features, channel_send: true } }));
      const message = { ...mention, channel_id: `contoso/channel/${team}/${channel.id}`, idempotency_key: 'to-a-channel-1' };
      const sent = await call('send_channel_message', message);
      expect(sent.own['status']).toBe('sent');
      world.organization().people.length = 0;
      const found = await call('send_channel_message', { ...message, check_only: true });
      expect(found.own).toMatchObject({ status: 'already_sent', message_id: sent.own['message_id'] });
    });
  });
});
