// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { FakeChat, FakeRequest } from '../fakes/graph.js';
import type { Call } from '../fakes/world.js';
import { World } from '../fakes/world.js';

const CHAT = '19:busy@thread.v2';
const SEND = { chat_id: `contoso/chat/${CHAT}`, text: 'Hello', idempotency_key: 'throttled-message' };

describe('throttling and outages', () => {
  let world: World;
  let chat: FakeChat;
  let call: Call;

  beforeEach(async () => {
    world = await World.create();
    chat = world.addChat(CHAT);
    world.say(chat, 'Hi');
    call = await world.start();
  });
  afterEach(() => world.destroy());

  const failTimes = (times: number, status: number, headers: Record<string, string> = {}, only = /./): void => {
    let left = times;
    world.graph.interfere = (request: FakeRequest) =>
      only.test(`${request.method} ${request.path}`) && left-- > 0 ? { status, headers } : undefined;
  };

  it('waits as long as Retry-After says, then reads', async () => {
    failTimes(1, 429, { 'retry-after': '7' });
    const start = world.clock.now();
    expect((await call('list_chats')).teams.chats).toHaveLength(1);
    expect(world.clock.now() - start).toBeGreaterThanOrEqual(7000);
  });

  it('understands Retry-After as a date', async () => {
    failTimes(1, 429, { 'retry-after': new Date(world.clock.now() + 9000).toUTCString() });
    const start = world.clock.now();
    expect((await call('list_chats')).isError).toBe(false);
    expect(world.clock.now() - start).toBeGreaterThanOrEqual(9000);
  });

  it('hands a long wait back, and holds later calls without asking Microsoft again', async () => {
    failTimes(1, 429, { 'retry-after': '300' });
    expect((await call('list_chats')).own.error).toMatchObject({ code: 'THROTTLED', retry_after_seconds: 300 });
    expect((await call('list_chats')).own.error?.code).toBe('THROTTLED');
    expect(world.graph.requests).toHaveLength(1);
    world.clock.advance(300_000);
    expect((await call('list_chats')).isError).toBe(false);
  });

  it('sends a throttled message exactly once', async () => {
    failTimes(2, 429, { 'retry-after': '3' }, /^POST/);
    expect((await call('send_message', SEND)).own['status']).toBe('sent');
    expect(chat.messages).toHaveLength(2);
  });

  it('frees the key when throttling does not end, because nothing was sent', async () => {
    failTimes(99, 429, { 'retry-after': '2' }, /^POST/);
    expect((await call('send_message', SEND)).own.error?.code).toBe('THROTTLED');
    world.graph.interfere = () => undefined;
    world.clock.advance(10_000);
    expect((await call('send_message', SEND)).own['status']).toBe('sent');
  });

  it('repeats a read after a server error, but not for ever', async () => {
    failTimes(2, 503);
    expect((await call('list_chats')).isError).toBe(false);
    failTimes(99, 503);
    expect((await call('list_chats')).own.error?.code).toBe('GRAPH_UNAVAILABLE');
    expect(world.graph.requests).toHaveLength(3 + 4);
  });

  it('keeps the distance between requests of one kind', async () => {
    await call('list_chats');
    await call('list_chats');
    expect(world.clock.sleeps).toEqual([1200]);
  });

  it('does not follow a page link to another host', async () => {
    world.graph.interfere = () => ({ status: 200, body: { value: [], '@odata.nextLink': 'https://evil.example/v1.0/me/chats' } });
    expect((await call('list_chats')).own.error?.code).toBe('GRAPH_REJECTED');
    expect(world.graph.requests).toHaveLength(1);
  });

  it('reports an answer it does not understand', async () => {
    world.graph.interfere = () => ({ status: 200, body: { surprise: true } });
    expect((await call('list_chats')).own.error?.code).toBe('GRAPH_REJECTED');
  });
});
