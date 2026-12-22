// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { z } from 'zod';

import { cleanLabel } from '../content/sanitize.js';
import type { Chat } from '../graph/schemas.js';
import { fromHandle, isAllowedChat, requireAllowedChat } from './ids.js';
import { PositionSchema, readPage, stopAfter } from './pages.js';
import type { Session } from './session.js';
import { decodeToken, encodeToken } from './tokens.js';
import type { ChatView, MessageView, PersonView } from './views.js';
import { renderBody, viewChat, viewMessage, viewSender } from './views.js';

/** Graph expands at most this many members in a list of chats. */
const MAX_EXPANDED_MEMBERS = 25;
/** Pages looked through for a match before the call returns with a cursor. */
const MAX_PAGES = 10;

export interface ChatListItem extends ChatView {
  readonly members_may_be_incomplete?: boolean;
  readonly unread: boolean;
  readonly last_message: {
    readonly sent_at: string;
    readonly from: PersonView | null;
    readonly preview: string;
  } | null;
}

export interface ChatList {
  readonly chats: readonly ChatListItem[];
  readonly next_cursor: string | null;
}

const ChatListCursor = z.strictObject({ list: z.string().startsWith('/me/chats?') });
const ReadCursor = z.strictObject({ chat: z.string(), position: PositionSchema });

export async function listChats(
  session: Session,
  input: { limit: number; unread_only: boolean; cursor?: string | undefined },
): Promise<ChatList> {
  const found: ChatListItem[] = [];
  let next = input.cursor === undefined ? undefined : decodeToken(session, 'cursor', input.cursor, ChatListCursor).list;
  for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber += 1) {
    const page = await session.api.listChats({ top: input.limit, ...(next === undefined ? {} : { next }) });
    const items = page.items.filter((chat) => isAllowedChat(session.profile, chat.id)).map((chat) => viewItem(session, chat));
    found.push(...items.filter((item) => item.unread || !input.unread_only));
    if (page.next === null) return { chats: found, next_cursor: null };
    next = page.next;
    if (found.length > 0) break;
  }
  return { chats: found, next_cursor: encodeToken(session, 'cursor', { list: next }) };
}

export interface ChatMessages {
  readonly chat_id: string;
  readonly messages: readonly MessageView[];
  readonly next_cursor: string | null;
}

/** Messages of one chat, newest first. */
export async function readChat(
  session: Session,
  input: { chat_id: string; limit: number; cursor?: string | undefined },
): Promise<ChatMessages> {
  const chatId = fromHandle(session.profile, 'chat', input.chat_id);
  requireAllowedChat(session.profile, chatId);
  const cursor = input.cursor === undefined ? null : decodeToken(session, 'cursor', input.cursor, readCursorOf(chatId));
  const start = cursor?.position ?? null;
  const page = await readPage(session.api, chatId, { field: 'createdDateTime' }, start);
  const messages = page.messages.slice(0, input.limit);
  const isCut = messages.length < page.messages.length;
  const position = isCut ? stopAfter(messages, 'createdDateTime', start) : page.position;
  return {
    chat_id: input.chat_id,
    messages: messages.map((message) => viewMessage(session, message, chatId)),
    next_cursor: position ? encodeToken(session, 'cursor', { chat: chatId, position }) : null,
  };
}

function readCursorOf(chatId: string): z.ZodType<z.infer<typeof ReadCursor>> {
  return ReadCursor.refine((cursor) => cursor.chat === chatId);
}

function viewItem(session: Session, chat: Chat): ChatListItem {
  const members = chat.members ?? [];
  const last = chat.lastMessagePreview;
  return {
    ...viewChat(session, chat, members),
    ...(members.length >= MAX_EXPANDED_MEMBERS ? { members_may_be_incomplete: true } : {}),
    unread: isUnread(session, chat),
    last_message: last
      ? {
          sent_at: last.createdDateTime,
          from: viewSender(session, last.from),
          preview: last.isDeleted ? '(deleted)' : cleanLabel(renderBody(last.body).text),
        }
      : null,
  };
}

function isUnread(session: Session, chat: Chat): boolean {
  const last = chat.lastMessagePreview;
  if (!last || last.from?.user?.id === session.identity.userId) return false;
  const readUntil = Date.parse(chat.viewpoint?.lastMessageReadDateTime ?? '');
  return Number.isNaN(readUntil) || Date.parse(last.createdDateTime) > readUntil;
}
