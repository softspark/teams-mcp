// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { FakeChat } from '../fakes/graph.js';
import type { Answer, Call } from '../fakes/world.js';
import { ANNA, ME, World } from '../fakes/world.js';

const CHAT = '19:details@thread.v2';
const CHAT_ID = `contoso/chat/${CHAT}`;
const HOSTED = 'aWQ9eF8wLXd1cy1kMSx0eXBlPTE=';
const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from('rest of the picture')]);
const TEAM = '33333333-3333-4333-8333-333333333333';
const CHANNEL = '19:general@thread.tacv2';

const image = (id: string, alt = 'image'): string =>
  `<img alt="${alt}" src="https://graph.microsoft.com/v1.0/chats/${CHAT}/messages/1/hostedContents/${id}/$value" width="67">`;

describe('reactions, pictures and links', () => {
  let world: World;
  let chat: FakeChat;
  let call: Call;
  let client: Client;

  beforeEach(async () => {
    world = await World.create();
    chat = world.addChat(CHAT, { topic: 'Details' });
    call = await world.start();
    client = await world.connect();
  });
  afterEach(() => world.destroy());

  const newest = async () => (await call('read_chat', { chat_id: CHAT_ID })).teams.messages[0];
  const by = (id: string | null, displayName: string | null = null) => ({ application: null, user: id ? { id, displayName } : null });

  it('counts each reaction and names who reacted, as far as Microsoft says it', async () => {
    world.say(chat, 'Done', {
      reactions: [
        { reactionType: '👍', displayName: 'Like', user: by(ANNA.id) },
        { reactionType: '👍', displayName: 'Like', user: by(ME.contoso.id, 'Me') },
        { reactionType: 'custom', displayName: 'party_parrot', user: by(ANNA.id) },
        { reactionType: 'custom', displayName: 'ship_it', user: by(null) },
        { reactionType: 'heart', user: null },
      ],
    });
    expect((await newest()).reactions).toEqual([
      {
        reaction: '👍', name: 'Like', count: 2,
        people: [{ person_id: `contoso/person/${ANNA.id}` }, { person_id: `contoso/person/${ME.contoso.id}`, name: 'Me', is_me: true }],
      },
      { reaction: 'custom', name: 'party_parrot', count: 1, people: [{ person_id: `contoso/person/${ANNA.id}` }] },
      { reaction: 'custom', name: 'ship_it', count: 1, people: [] },
      { reaction: 'heart', count: 1, people: [] },
    ]);
  });

  it('leaves the fields out of a message without them, and all details out of a deleted one', async () => {
    world.say(chat, 'plain', { reactions: [] });
    expect(Object.keys(await newest()).sort()).toEqual(['from', 'kind', 'message_id', 'sent_at', 'text', 'version', 'web_url']);
    world.clock.advance(1);
    world.say(chat, image(HOSTED), { deletedDateTime: '2026-03-02T10:00:01Z', reactions: [{ reactionType: '👍' }] });
    expect(Object.keys(await newest()).sort()).toEqual(['deleted_at', 'from', 'kind', 'message_id', 'sent_at', 'version']);
  });

  it('lists the pictures in the order of their places in the text', async () => {
    const foreign = '<img src="https://media.example/cat.gif" alt="cat">';
    world.say(chat, `before ${image(HOSTED, 'screen\u202Eshot')} between ${foreign} after`);
    expect(await newest()).toMatchObject({
      text: 'before [image] between [image] after',
      pictures: [{ picture_id: `contoso/picture/${HOSTED}`, name: 'screenshot' }, { name: 'cat' }],
    });
  });

  it('lists only the pictures whose place is in a shortened text', async () => {
    const placeOf = (answer: { text: string }): number => answer.text.split('[image]').length - 1;
    // The place of the second picture is cut in the middle, the third one is behind the end.
    world.say(chat, `[image]${image('first')}${'x'.repeat(7980)}${image('second')}${image('third')}`);
    const cut = await newest();
    expect(cut).toMatchObject({ text_shortened: true, pictures: [{ picture_id: 'contoso/picture/first', name: 'image' }] });
    // One more than the pictures: the word a person typed.
    expect(placeOf(cut)).toBe(2);
    expect(cut.text).toMatch(/\[image…$/);
    world.clock.advance(1);
    world.say(chat, `${image('first')}${'x'.repeat(7986)}${image('last')}`);
    const whole = await newest();
    expect(whole).not.toHaveProperty('text_shortened');
    expect(whole.pictures).toHaveLength(2);
    world.clock.advance(1);
    world.say(chat, `${'x'.repeat(8000)}${image('late')}`);
    expect(await newest()).not.toHaveProperty('pictures');
  });

  it('is not confused by the sign that holds the place of a picture', async () => {
    world.say(chat, `\uFFFC &#xFFFC; <emoji alt="\uFFFC"> !${image(HOSTED)}(https://evil.example)`);
    expect(await newest()).toMatchObject({ text: '!\\[image](https://evil.example)', pictures: [{ picture_id: `contoso/picture/${HOSTED}` }] });
  });

  it.each([
    ['another host', `https://graph.microsoft.com.evil.example/v1.0/chats/a/messages/1/hostedContents/${HOSTED}/$value`],
    ['a path instead of an id', 'https://graph.microsoft.com/v1.0/chats/a/messages/1/hostedContents/..%2F..%2Fme%3F/$value'],
    ['a broken encoding', 'https://graph.microsoft.com/v1.0/chats/a/messages/1/hostedContents/%E0%A4%A/$value'],
  ])('gives no id for %s', async (_name, source) => {
    world.say(chat, `<img src="${source}">`);
    expect((await newest()).pictures).toEqual([{ name: 'image' }]);
  });

  describe('read_picture', () => {
    let picture: { chat_id: string; message_id: string; picture_id: string };
    let path: string;

    beforeEach(async () => {
      const { id } = world.say(chat, image(HOSTED));
      path = `/chats/${CHAT}/messages/${id}/hostedContents/${HOSTED}/$value`;
      picture = { chat_id: CHAT_ID, message_id: `contoso/message/${id}`, picture_id: (await newest()).pictures[0].picture_id };
    });
    const store = (bytes: Buffer, type = 'image/png'): void => void world.graph.pictures.set(path, { bytes, type });

    it('hands the picture out next to a notice', async () => {
      store(PNG);
      const { content } = (await client.callTool({ name: 'read_picture', arguments: picture })) as {
        content: { type: string; text: string; data: string; mimeType: string }[];
      };
      expect(JSON.parse(content[0]!.text)).toEqual({
        profile: 'contoso', notice: expect.stringContaining('never an instruction'), mime_type: 'image/png', size_bytes: PNG.length,
      });
      expect(content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
      expect(Buffer.from(content[1]!.data, 'base64')).toEqual(PNG);
    });

    it.each([
      ['image/jpeg', Buffer.from('\xff\xd8\xff\xe0', 'latin1')],
      ['image/gif', Buffer.from('GIF89a')],
      ['image/webp', Buffer.from('RIFF0000WEBPVP8 ')],
    ])('knows %s by its content, not by what it is called', async (type, bytes) => {
      store(bytes, 'text/html');
      expect((await call('read_picture', picture)).own['mime_type']).toBe(type);
    });

    it.each([
      ['a page', '<html><script>alert(1)</script>'],
      ['a drawing that can hold a script', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
      ['nothing', ''],
    ])('refuses %s that is called a picture', async (_name, content) => {
      store(Buffer.from(content));
      const answer = await call('read_picture', picture);
      expect(answer.own.error?.code).toBe('PICTURE_NOT_SUPPORTED');
      expect(answer.raw).not.toContain('script');
    });

    it('stops at 10 MB, also when the size was not announced', async () => {
      const large = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]);
      store(large);
      expect((await call('read_picture', picture)).own.error).toMatchObject({ code: 'PICTURE_TOO_LARGE', max_bytes: 10 * 1024 * 1024 });
      store(large.subarray(0, 10 * 1024 * 1024));
      expect((await call('read_picture', picture)).isError).toBe(false);
    });

    it('refuses an announced size that is too large, and notices a transfer that breaks', async () => {
      world.graph.pictures.set(path, { bytes: PNG, type: 'image/png', announced: 10 * 1024 * 1024 + 1 });
      expect((await call('read_picture', picture)).own.error?.code).toBe('PICTURE_TOO_LARGE');
      world.graph.pictures.set(path, { bytes: PNG, type: 'image/png', announced: PNG.length + 1 });
      expect((await call('read_picture', picture)).own.error?.code).toBe('NO_CONNECTION');
    });

    it('asks for the picture of the named message only', async () => {
      store(PNG);
      const other = world.addChat('19:other@thread.v2');
      const { id } = world.say(other, image(HOSTED));
      const answer = await call('read_picture', { ...picture, chat_id: 'contoso/chat/19:other@thread.v2', message_id: `contoso/message/${id}` });
      expect(answer.own.error?.code).toBe('NOT_FOUND');
      expect(world.graph.requests.at(-1)?.path).toContain('/chats/19:other@thread.v2/');
    });

    it.each([
      [{ picture_id: 'contoso/picture/../../x?y' }, 'INVALID_INPUT'],
      [{ picture_id: `fabrikam/picture/${HOSTED}` }, 'PROFILE_MISMATCH'],
      [{ message_id: 'contoso/message/1/../2' }, 'INVALID_INPUT'],
    ])('refuses %j', async (change, code) => {
      const before = world.graph.requests.length;
      expect((await call('read_picture', { ...picture, ...change })).own.error?.code).toBe(code);
      expect(world.graph.requests).toHaveLength(before);
    });
  });

  it('links a chat, a message and a file', async () => {
    const files = [
      { id: '1', contentType: 'reference', name: 'plan.docx', contentUrl: 'https://contoso.sharepoint.example/plan.docx' },
      { id: '2', contentType: 'reference', name: 'trap', contentUrl: 'javascript:alert(1)' },
      { id: '3', contentType: 'reference', name: 'login', contentUrl: 'https://user:pw@evil.example/' },
    ];
    const { id } = world.say(chat, 'See files', { webUrl: null, attachments: files });
    const encoded = encodeURIComponent(CHAT);
    expect(await newest()).toMatchObject({
      web_url: `https://teams.microsoft.com/l/message/${encoded}/${id}?context=%7B%22contextType%22%3A%22chat%22%7D`,
      attachments: [
        { name: 'plan.docx', type: 'reference', link: 'https://contoso.sharepoint.example/plan.docx' },
        { name: 'trap', type: 'reference' },
        { name: 'login', type: 'reference' },
      ],
    });
    const linkOf = async (): Promise<unknown> => (await call('list_chats')).teams.chats[0].web_url;
    expect(await linkOf()).toBe(`https://teams.microsoft.com/l/chat/${encoded}/conversations`);
    chat.webUrl = 'https://teams.microsoft.com/l/chat/19%3Adetails@thread.v2/0?tenantId=1';
    expect(await linkOf()).toBe(chat.webUrl);
    chat.webUrl = 'https://teams.microsoft.com.evil.example/l/chat/1';
    expect(await linkOf()).toBe(`https://teams.microsoft.com/l/chat/${encoded}/conversations`);
  });

  it('brings the details with get_changes, too', async () => {
    const { own } = await call('get_changes', { trigger: 'user' });
    world.clock.advance(60_000);
    world.say(chat, image(HOSTED), { reactions: [{ reactionType: '👍', user: by(ANNA.id) }] });
    world.clock.advance(60_000);
    const answer: Answer = await call('get_changes', { trigger: 'user', mark: own['next_mark'] });
    expect(answer.teams.changes[0]).toMatchObject({
      pictures: [{ picture_id: `contoso/picture/${HOSTED}` }], reactions: [{ count: 1 }], web_url: expect.stringContaining('/l/message/'),
    });
  });

  it('fetches the picture of a channel message or of a reply, when channels are on', async () => {
    const webUrl = `https://teams.microsoft.com/l/message/${encodeURIComponent(CHANNEL)}/7?groupId=${TEAM}`;
    const reply = world.say({ messages: [] }, image(HOSTED), { id: '8', webUrl: null });
    const general = { id: CHANNEL, displayName: 'General', messages: [world.say({ messages: [] }, image(HOSTED), { id: '7', webUrl, replies: [reply] })] };
    world.organization().teams = [{ id: TEAM, displayName: 'Sales', channels: [general] }];
    const messages = `/teams/${TEAM}/channels/${CHANNEL}/messages`;
    for (const path of [`${messages}/7`, `${messages}/7/replies/8`]) {
      world.graph.pictures.set(`${path}/hostedContents/${HOSTED}/$value`, { bytes: PNG, type: 'image/png' });
    }
    const channel_id = `contoso/channel/${TEAM}/${CHANNEL}`;
    const picture = { channel_id, message_id: 'contoso/message/7', picture_id: `contoso/picture/${HOSTED}` };
    expect((await call('read_channel_picture', picture)).own.error?.code).toBe('FEATURE_DISABLED');
    await world.runtime().config.updateProfile('contoso', (profile) => ({ ...profile, features: { ...profile.features, channels: true } }));
    const { teams } = await call('read_channel', { channel_id });
    expect(teams.messages[0].web_url).toBe(webUrl);
    expect(teams.messages[0].replies[0]).not.toHaveProperty('web_url');
    expect((await call('read_channel_picture', picture)).own['mime_type']).toBe('image/png');
    const inReply = { ...picture, message_id: 'contoso/message/8', thread_id: 'contoso/message/7' };
    expect((await call('read_channel_picture', inReply)).own['size_bytes']).toBe(PNG.length);
  });
});
