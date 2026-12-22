// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { htmlToMarkdown } from '../content/html.js';
import { cleanLabel, defuseImages, shorten, stripHidden } from '../content/sanitize.js';
import type { Chat, Member, Message } from '../graph/schemas.js';
import { toHandle } from './ids.js';
import type { Session } from './session.js';

type Owner = Pick<Session, 'profile' | 'identity'>;
type Optional<T> = T | null | undefined;

export interface PersonView {
  readonly person_id?: string;
  readonly name: string;
  readonly is_me?: boolean;
}

export interface QuoteView {
  readonly message_id?: string;
  readonly from: string;
  readonly preview: string;
}

export interface MessageView {
  readonly message_id: string;
  readonly kind: 'message' | 'system' | 'deleted';
  readonly sent_at: string;
  /** Changes whenever the message changes; id and version together name one state of it. */
  readonly version: string;
  readonly edited_at?: string;
  readonly deleted_at?: string;
  readonly from: PersonView | null;
  readonly subject?: string;
  readonly text?: string;
  readonly text_shortened?: boolean;
  readonly importance?: string;
  readonly mentions?: readonly PersonView[];
  readonly attachments?: readonly { readonly name: string; readonly type: string }[];
  readonly quotes?: readonly QuoteView[];
}

export interface ChatView {
  readonly chat_id: string;
  readonly name: string;
  readonly type: string;
  readonly members: readonly (PersonView & { readonly email?: string })[];
}

const QUOTE = 'messageReference';

export function viewMessage(owner: Owner, message: Message): MessageView {
  const head = {
    message_id: toHandle(owner.profile, 'message', message.id),
    sent_at: message.createdDateTime,
    version: message.lastModifiedDateTime ?? message.createdDateTime,
    from: viewSender(owner, message.from),
  };
  if (message.deletedDateTime) return { ...head, kind: 'deleted', deleted_at: message.deletedDateTime };
  const { text, shortened } = shorten(bodyText(message.body));
  const mentions = (message.mentions ?? []).map(({ mentionText, mentioned }) =>
    viewPerson(owner, mentioned?.user?.id, mentionText ?? mentioned?.user?.displayName),
  );
  return {
    ...head,
    kind: (message.messageType ?? 'message') === 'message' ? 'message' : 'system',
    ...(message.lastEditedDateTime ? { edited_at: message.lastEditedDateTime } : {}),
    ...(message.subject ? { subject: cleanLabel(message.subject) } : {}),
    text,
    ...(shortened ? { text_shortened: true } : {}),
    ...(message.importance && message.importance !== 'normal' ? { importance: cleanLabel(message.importance) } : {}),
    ...(mentions.length > 0 ? { mentions } : {}),
    ...viewAttachments(owner, message),
  };
}

export function viewChat(owner: Owner, chat: Chat, members: readonly Member[]): ChatView {
  return {
    chat_id: toHandle(owner.profile, 'chat', chat.id),
    name: chatName(owner, chat, members),
    type: cleanLabel(chat.chatType) || 'unknown',
    members: members.map((member) => ({
      ...viewPerson(owner, member.userId, member.displayName),
      ...(member.email ? { email: cleanLabel(member.email) } : {}),
    })),
  };
}

export function bodyText(body: Message['body']): string {
  const content = body?.content ?? '';
  return body?.contentType === 'html' ? htmlToMarkdown(content) : defuseImages(stripHidden(content)).trim();
}

export function viewSender(owner: Owner, from: Message['from']): PersonView | null {
  if (from?.user) return viewPerson(owner, from.user.id, from.user.displayName);
  if (from?.application) return { name: `${cleanLabel(from.application.displayName) || 'unnamed'} (app)` };
  return null;
}

function viewPerson(owner: Owner, id: Optional<string>, name: Optional<string>): PersonView {
  return {
    ...(id ? { person_id: toHandle(owner.profile, 'person', id) } : {}),
    name: cleanLabel(name) || 'unknown',
    ...(id && id === owner.identity.userId ? { is_me: true } : {}),
  };
}

function chatName(owner: Owner, chat: Chat, members: readonly Member[]): string {
  const topic = cleanLabel(chat.topic);
  if (topic) return topic;
  const others = members.filter((member) => member.userId !== owner.identity.userId);
  return others.map((member) => cleanLabel(member.displayName) || 'unknown').join(', ') || 'chat without a name';
}

function viewAttachments(owner: Owner, message: Message): Pick<MessageView, 'attachments' | 'quotes'> {
  const all = message.attachments ?? [];
  const files = all
    .filter((attachment) => attachment.contentType !== QUOTE)
    .map((file) => ({ name: cleanLabel(file.name) || 'unnamed', type: cleanLabel(file.contentType) || 'unknown' }));
  const quotes = all
    .filter((attachment) => attachment.contentType === QUOTE)
    .map((quote) => viewQuote(owner, quote.id, quote.content));
  return { ...(files.length > 0 ? { attachments: files } : {}), ...(quotes.length > 0 ? { quotes } : {}) };
}

function viewQuote(owner: Owner, id: Optional<string>, content: Optional<string>): QuoteView {
  const quote = parseObject(content);
  const user = asObject(asObject(quote['messageSender'])['user']);
  return {
    ...(id && /^\d+$/.test(id) ? { message_id: toHandle(owner.profile, 'message', id) } : {}),
    from: cleanLabel(asText(user['displayName'])) || 'unknown',
    preview: cleanLabel(asText(quote['messagePreview'])),
  };
}

function parseObject(text: Optional<string>): Record<string, unknown> {
  try {
    return asObject(JSON.parse(text ?? '{}'));
  } catch {
    return {};
  }
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
