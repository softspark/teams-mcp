// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { z } from 'zod';

import { getChanges } from '../operations/changes.js';
import { listChannels, readChannel, sendChannelMessage } from '../operations/channels.js';
import { listChats, readChat } from '../operations/chats.js';
import { getLiveChanges } from '../operations/live-changes.js';
import { findPerson, searchMessages } from '../operations/lookup.js';
import { readChannelPicture, readPicture } from '../operations/pictures.js';
import type { Runtime } from '../operations/runtime.js';
import { sendMessage } from '../operations/send.js';
import type { Session } from '../operations/session.js';
import type { ToolAnswer } from './results.js';

const profile = z
  .string()
  .max(32)
  .optional()
  .describe('Profile (organization) to work in. Needed when several exist and none is the default; see list_profiles.');
const cursor = z.string().max(20_000).optional().describe('next_cursor of the previous answer, to read on.');
const limit = (max: number, preset: number): z.ZodDefault<z.ZodNumber> => z.number().int().min(1).max(max).default(preset);
const chatId = z.string().max(400).describe('Chat id from list_chats, get_changes or search_messages.');
const channelId = z.string().max(400).describe('Channel id from list_channels.');
const text = z
  .string()
  .max(10_000)
  .describe('Plain text, at most 4000 characters. Markdown is not rendered. Mention a person with @{e-mail address}.');
const idempotencyKey = z
  .string()
  .min(8)
  .max(200)
  .describe('Unique name of THIS message. Repeat the call with the same key after an error or a timeout: it is never sent twice.');
const dryRun = z.boolean().default(false).describe('Check everything and show the recipients without sending.');
const checkOnly = z
  .boolean()
  .default(false)
  .describe('Only look what became of an earlier call with this key and the same arguments. Never sends. Not together with dry_run.');
const messageId = z.string().max(100).describe('Id of the message that shows the picture.');
const pictureId = z.string().max(1100).describe('picture_id from the pictures of that message.');

/** Both together would leave open which question is answered. */
const isOneMode = (args: { dry_run: boolean; check_only: boolean }): boolean => !(args.dry_run && args.check_only);
const ONE_MODE = { message: 'dry_run and check_only exclude each other' };

export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly input: z.ZodObject;
  readonly readOnly: boolean;
  run(runtime: Runtime, args: unknown): Promise<ToolAnswer>;
}

interface SessionTool<S extends z.ZodObject> {
  readonly name: string;
  readonly description: string;
  readonly input: S;
  readonly readOnly: boolean;
  /** Returns what this server says itself, and what comes from Teams. */
  readonly handle: (session: Session, args: z.infer<S>) => Promise<Omit<ToolAnswer, 'profile'>>;
}

/** A tool that works in one profile. */
function inProfile<S extends z.ZodObject>(tool: SessionTool<S>): Tool {
  return {
    ...tool,
    run: async (runtime, args) => {
      const input = tool.input.parse(args);
      const session = await runtime.open((input as { profile?: string }).profile);
      return { profile: session.profile.name, ...(await tool.handle(session, input)) };
    },
  };
}

const listProfiles: Tool = {
  name: 'list_profiles',
  description: 'Lists the profiles (one per organization): who is signed in, which features work, which permissions are missing, and whether messages arrive live.',
  input: z.strictObject({}),
  readOnly: true,
  run: async (runtime, args) => {
    listProfiles.input.parse(args);
    return { own: await runtime.status() };
  },
};

const chatTools: readonly Tool[] = [
  inProfile({
    name: 'list_chats',
    description: "Lists the user's Teams chats, latest first, with members, last message and unread state.",
    input: z.strictObject({ profile, limit: limit(50, 20), unread_only: z.boolean().default(false), cursor }),
    readOnly: true,
    handle: async (session, args) => {
      const { chats, next_cursor } = await listChats(session, args);
      return { own: { next_cursor }, teams: { chats } };
    },
  }),
  inProfile({
    name: 'read_chat',
    description:
      'Reads the messages of one chat as markdown, newest first, with quotes, mentions, reactions, the names of files and pictures, and a link to each message.',
    input: z.strictObject({ profile, chat_id: chatId, limit: limit(50, 20), cursor }),
    readOnly: true,
    handle: async (session, args) => {
      const { messages, ...own } = await readChat(session, args);
      return { own, teams: { messages } };
    },
  }),
  inProfile({
    name: 'read_picture',
    description: 'Fetches one picture that was pasted into a message of a chat: PNG, JPEG, GIF or WebP, at most 10 MB. Files are not fetched.',
    input: z.strictObject({ profile, chat_id: chatId, message_id: messageId, picture_id: pictureId }),
    readOnly: true,
    handle: async (session, args) => ({ own: {}, picture: await readPicture(session, args) }),
  }),
  inProfile({
    name: 'get_changes',
    description:
      'New, edited and deleted messages in all watched chats since a mark. Returns next_mark; store it only after the changes ' +
      'are processed, a repeated mark is safe. While complete is false call again with next_mark. Without mark and since it ' +
      'only returns a mark for "from now on". Microsoft allows scheduled polling once per day: say honestly what triggers the call. ' +
      'A profile whose live_messages are "live" in list_profiles does not poll: there a timer may call it every minute.',
    input: z.strictObject({
      profile,
      trigger: z
        .enum(['user', 'schedule'])
        .describe(
          '"user": a person asked for it just now. "schedule": a timer, loop or background job; ' +
            'accepted once per day, or at any time with live messages.',
        ),
      mark: z.string().max(100_000).optional().describe('next_mark of an earlier answer.'),
      since: z.iso.datetime({ offset: true }).optional().describe('Start of the first read, ISO 8601. Not together with mark.'),
      limit: limit(200, 100).describe('Stop after about this many messages.'),
    }),
    readOnly: true,
    handle: async (session, args) => {
      const { live } = session;
      const { changes, ...own } = live ? await getLiveChanges(session, live, args) : await getChanges(session, args);
      return { own, teams: { changes } };
    },
  }),
  inProfile({
    name: 'search_messages',
    description:
      "Searches the user's chats. Words, or terms such as from:anna, sent>2026-01-31, IsMentioned:true, hasAttachment:true. Not for guests.",
    input: z.strictObject({ profile, query: z.string().trim().min(1).max(500), limit: limit(25, 15), cursor }),
    readOnly: true,
    handle: async (session, args) => {
      const { messages, ...own } = await searchMessages(session, args);
      return { own, teams: { messages } };
    },
  }),
  inProfile({
    name: 'find_person',
    description: 'Finds people of the organization by the beginning of a name, or by the exact e-mail address.',
    input: z.strictObject({ profile, query: z.string().max(200), limit: limit(25, 10) }),
    readOnly: true,
    handle: async (session, args) => ({ own: {}, teams: { people: await findPerson(session, args) } }),
  }),
  inProfile({
    name: 'send_message',
    description:
      "Sends a message to a chat in the user's own name, optionally as a reply that quotes a message. Answers with the chat's name and members.",
    input: z.strictObject({
      profile,
      chat_id: chatId,
      text,
      reply_to: z.string().max(100).optional().describe('Message id of the same chat to quote.'),
      idempotency_key: idempotencyKey,
      dry_run: dryRun,
      check_only: checkOnly,
    }).refine(isOneMode, ONE_MODE),
    readOnly: false,
    handle: async (session, args) => {
      const { recipients, ...own } = await sendMessage(session, args);
      return { own, ...(recipients ? { teams: { ...recipients } } : {}) };
    },
  }),
];

const channelTools: readonly Tool[] = [
  inProfile({
    name: 'list_channels',
    description: "Without team_id: the user's teams. With team_id: the channels of that team. Optional feature.",
    input: z.strictObject({ profile, team_id: z.string().max(100).optional().describe('Team id from this tool.') }),
    readOnly: true,
    handle: async (session, args) => ({ own: {}, teams: { ...(await listChannels(session, args)) } }),
  }),
  inProfile({
    name: 'read_channel',
    description: "Reads the messages of a channel with their replies. Optional feature; needs an administrator's approval.",
    input: z.strictObject({ profile, channel_id: channelId, limit: limit(50, 20), cursor }),
    readOnly: true,
    handle: async (session, args) => {
      const { messages, ...own } = await readChannel(session, args);
      return { own, teams: { messages } };
    },
  }),
  inProfile({
    name: 'read_channel_picture',
    description: 'Like read_picture, for a message of a channel. Optional feature.',
    input: z.strictObject({
      profile,
      channel_id: channelId,
      message_id: messageId,
      thread_id: z.string().max(100).optional().describe('For a picture in a reply: id of the first message of the thread.'),
      picture_id: pictureId,
    }),
    readOnly: true,
    handle: async (session, args) => ({ own: {}, picture: await readChannelPicture(session, args) }),
  }),
  inProfile({
    name: 'send_channel_message',
    description: "Sends a message to a channel in the user's own name, or a reply to a message there. Optional feature.",
    input: z.strictObject({
      profile,
      channel_id: channelId,
      text,
      reply_to: z.string().max(100).optional().describe('Id of the first message of the thread to answer.'),
      idempotency_key: idempotencyKey,
      dry_run: dryRun,
      check_only: checkOnly,
    }).refine(isOneMode, ONE_MODE),
    readOnly: false,
    handle: async (session, args) => {
      const { mentions, ...own } = await sendChannelMessage(session, args);
      return { own, ...(mentions ? { teams: { mentions } } : {}) };
    },
  }),
];

export const TOOLS: readonly Tool[] = [listProfiles, ...chatTools, ...channelTools];
