// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { FakeChat } from '../fakes/graph.js';
import type { Call } from '../fakes/world.js';
import { ANNA, World } from '../fakes/world.js';

const CHAT = '19:send@thread.v2';
const MESSAGE = { chat_id: `contoso/chat/${CHAT}`, text: 'Shall we ship <today>?\nYes', idempotency_key: 'release-question-1' };

describe('sending', () => {
  let world: World;
  let chat: FakeChat;
  let call: Call;

  beforeEach(async () => {
    world = await World.create();
    chat = world.addChat(CHAT, { topic: 'Release' });
    call = await world.start();
  });
  afterEach(() => world.destroy());

  const isSend = ({ method, path }: { method: string; path: string }): boolean => method === 'POST' && path.endsWith('/messages');

  it('sends escaped text and says where it went', async () => {
    const answer = await call('send_message', MESSAGE);
    expect(answer.own).toMatchObject({ status: 'sent', profile: 'contoso' });
    expect(answer.teams.chat).toMatchObject({ name: 'Release', members: [{ name: 'Me', is_me: true }, { name: ANNA.displayName }] });
    expect(chat.messages[0]?.body.content).toBe('Shall we ship &lt;today&gt;?<br>Yes');
  });

  it('a dry run shows the recipients, sends nothing and leaves the key free', async () => {
    expect((await call('send_message', { ...MESSAGE, dry_run: true })).own['status']).toBe('dry_run');
    expect(chat.messages).toHaveLength(0);
    expect((await call('send_message', MESSAGE)).own['status']).toBe('sent');
  });

  it('sends once for a repeated key, also after a restart', async () => {
    const first = await call('send_message', MESSAGE);
    const again = await call('send_message', MESSAGE);
    const restarted = await (await world.start())('send_message', MESSAGE);
    expect([again.own['status'], restarted.own['status']]).toEqual(['already_sent', 'already_sent']);
    expect(restarted.own['message_id']).toBe(first.own['message_id']);
    expect(chat.messages).toHaveLength(1);
  });

  it('sends once when two processes use the key at the same time', async () => {
    const other = await world.start();
    const answers = await Promise.all([call('send_message', MESSAGE), other('send_message', MESSAGE)]);
    expect(chat.messages).toHaveLength(1);
    expect(answers.filter((answer) => answer.own['status'] === 'sent')).toHaveLength(1);
  });

  it('refuses a known key with another text', async () => {
    await call('send_message', MESSAGE);
    expect((await call('send_message', { ...MESSAGE, text: 'Something else' })).own.error?.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(chat.messages).toHaveLength(1);
  });

  it('finds a message whose answer was lost, instead of sending it again', async () => {
    world.graph.interfere = (request) => (isSend(request) ? 'drop_after' : undefined);
    expect((await call('send_message', MESSAGE)).own.error?.code).toBe('SEND_OUTCOME_UNKNOWN');
    world.graph.interfere = () => undefined;
    const repeated = await (await world.start())('send_message', MESSAGE);
    expect(repeated.own).toMatchObject({ status: 'already_sent', message_id: `contoso/message/${chat.messages[0]?.id}` });
    expect(chat.messages).toHaveLength(1);
  });

  it.each([
    ['the connection broke', 'drop' as const],
    ['the server failed', { status: 503 }],
  ])('does not send again on its own when %s', async (_name, interference) => {
    world.graph.interfere = (request) => (isSend(request) ? interference : undefined);
    expect((await call('send_message', MESSAGE)).own.error?.code).toBe('SEND_OUTCOME_UNKNOWN');
    world.graph.interfere = () => undefined;
    expect((await call('send_message', MESSAGE)).own.error?.code).toBe('SEND_OUTCOME_UNKNOWN');
    expect(world.graph.count('POST', /messages$/)).toBe(1);
  });

  it('does not take an older message with the same text for the lost one', async () => {
    await call('send_message', { ...MESSAGE, idempotency_key: 'an-earlier-message' });
    world.graph.interfere = (request) => (isSend(request) ? 'drop' : undefined);
    await call('send_message', MESSAGE);
    expect((await call('send_message', MESSAGE)).own.error?.code).toBe('SEND_OUTCOME_UNKNOWN');
  });

  it('treats a damaged record as an unknown outcome', async () => {
    await call('send_message', MESSAGE);
    const [name] = await readdir(world.paths.sent);
    await writeFile(join(world.paths.sent, name!), '{"state":');
    expect((await call('send_message', MESSAGE)).own.error?.code).toBe('SEND_OUTCOME_UNKNOWN');
    expect(chat.messages).toHaveLength(1);
  });

  it('keeps no message text in its records', async () => {
    await call('send_message', MESSAGE);
    const [name] = await readdir(world.paths.sent);
    expect(await readFile(join(world.paths.sent, name!), 'utf-8')).not.toMatch(/ship|today|release-question/);
  });

  it('frees the key when Microsoft refused the message', async () => {
    world.graph.interfere = (request) => (isSend(request) ? { status: 403 } : undefined);
    expect((await call('send_message', MESSAGE)).own.error?.code).toBe('ACCESS_DENIED');
    world.graph.interfere = () => undefined;
    expect((await call('send_message', MESSAGE)).own['status']).toBe('sent');
  });

  it('answers a message by quoting it', async () => {
    const question = world.say(chat, 'Ready?');
    const reply_to = `contoso/message/${question.id}`;
    await call('send_message', { ...MESSAGE, reply_to });
    const { teams } = await call('read_chat', { chat_id: MESSAGE.chat_id, limit: 50 });
    const reply = teams.messages.find((message: { quotes?: unknown }) => message.quotes);
    expect(reply.quotes[0]).toMatchObject({ message_id: reply_to, preview: 'Ready?' });
  });

  it('does not answer a message that is not in the chat', async () => {
    const answer = await call('send_message', { ...MESSAGE, reply_to: 'contoso/message/404' });
    expect(answer.own.error?.code).toBe('NOT_FOUND');
    expect(world.graph.count('POST', /./)).toBe(0);
  });

  it('mentions a member by address or id', async () => {
    const text = `Hi @{ANNA@contoso.example}, and @{contoso/person/${ANNA.id}}`;
    const { teams } = await call('send_message', { ...MESSAGE, text });
    expect(teams.mentions).toEqual([ANNA.displayName, ANNA.displayName]);
    expect(chat.messages[0]?.body.content).toBe('Hi <at id="0">Anna Example</at>, and <at id="1">Anna Example</at>');
    expect(chat.messages[0]?.['mentions']).toHaveLength(2);
  });

  it.each([
    ['somebody outside the chat', 'Hi @{eve@contoso.example}', 'MENTION_UNRESOLVED'],
    ['an unclosed mention', 'Hi @{anna@contoso.example', 'INVALID_INPUT'],
    ['an empty text', '  \n ', 'INVALID_INPUT'],
    ['a text that is too long', 'x'.repeat(4001), 'INVALID_INPUT'],
  ])('refuses %s', async (_name, text, code) => {
    expect((await call('send_message', { ...MESSAGE, text })).own.error?.code).toBe(code);
    expect(world.graph.count('POST', /./)).toBe(0);
  });

  it('keeps to the chosen chats and the enabled features', async () => {
    world.say(world.addChat('19:other@thread.v2'), 'secret plan');
    const { config } = world.runtime();
    await config.updateProfile('contoso', (profile) => ({ ...profile, allowed_chats: [CHAT] }));
    const other = 'contoso/chat/19:other@thread.v2';
    expect((await call('send_message', { ...MESSAGE, chat_id: other })).own.error?.code).toBe('CHAT_NOT_ALLOWED');
    expect((await call('read_chat', { chat_id: other })).own.error?.code).toBe('CHAT_NOT_ALLOWED');
    expect((await call('list_chats')).raw).not.toContain('secret plan');
    await config.updateProfile('contoso', (profile) => ({ ...profile, features: { ...profile.features, send: false } }));
    expect((await call('send_message', MESSAGE)).own.error?.code).toBe('FEATURE_DISABLED');
  });
});
