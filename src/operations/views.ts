// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { Picture, Rendered } from '../content/html.js';
import { htmlToMarkdown } from '../content/html.js';
import { chatLink, httpsLink, messageLink } from '../content/links.js';
import { cleanLabel, defuseImages, MAX_TEXT, shorten, stripHidden } from '../content/sanitize.js';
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
  /** Files stay where they are: `link` opens one in the browser. */
  readonly attachments?: readonly { readonly name: string; readonly type: string; readonly link?: string }[];
  /** One entry for each picture shown as `[image]` in `text`, in the same order; none for the part that was cut off. Without `picture_id` it cannot be fetched. */
  readonly pictures?: readonly { readonly picture_id?: string; readonly name: string }[];
  readonly reactions?: readonly ReactionView[];
  readonly quotes?: readonly QuoteView[];
  /** Opens the message in Teams. */
  readonly web_url?: string;
}

export interface ReactionView {
  /** The character, `custom`, or an older name such as `like`, as Microsoft gives it. */
  readonly reaction: string;
  readonly name?: string;
  readonly count: number;
  /** Who reacted. Microsoft usually gives the id only. */
  readonly people: readonly ReactingPerson[];
}

export type ReactingPerson = Partial<PersonView>;

export interface ChatView {
  readonly chat_id: string;
  readonly name: string;
  readonly type: string;
  /** Opens the chat in Teams. */
  readonly web_url: string;
  readonly members: readonly (PersonView & { readonly email?: string })[];
}

const QUOTE = 'messageReference';

/** `chatId` is null for a message of a channel. */
export function viewMessage(owner: Owner, message: Message, chatId: string | null): MessageView {
  const head = {
    message_id: toHandle(owner.profile, 'message', message.id),
    sent_at: message.createdDateTime,
    version: message.lastModifiedDateTime ?? message.createdDateTime,
    from: viewSender(owner, message.from),
  };
  if (message.deletedDateTime) return { ...head, kind: 'deleted', deleted_at: message.deletedDateTime };
  const body = renderBody(message.body);
  const { text, shortened } = shorten(body.text);
  const mentions = (message.mentions ?? []).map(({ mentionText, mentioned }) =>
    viewPerson(owner, mentioned?.user?.id, mentionText ?? mentioned?.user?.displayName),
  );
  const kind = (message.messageType ?? 'message') === 'message' ? 'message' : 'system';
  const link = kind === 'message' ? messageLink(message.webUrl, chatId, message.id) : null;
  return {
    ...head,
    kind,
    ...(message.lastEditedDateTime ? { edited_at: message.lastEditedDateTime } : {}),
    ...(message.subject ? { subject: cleanLabel(message.subject) } : {}),
    text,
    ...(shortened ? { text_shortened: true } : {}),
    ...(message.importance && message.importance !== 'normal' ? { importance: cleanLabel(message.importance) } : {}),
    ...(mentions.length > 0 ? { mentions } : {}),
    ...viewAttachments(owner, message),
    ...viewPictures(owner, body.pictures.filter((picture) => picture.end <= MAX_TEXT)),
    ...viewReactions(owner, message.reactions),
    ...(link ? { web_url: link } : {}),
  };
}

export function viewChat(owner: Owner, chat: Chat, members: readonly Member[]): ChatView {
  return {
    chat_id: toHandle(owner.profile, 'chat', chat.id),
    name: chatName(owner, chat, members),
    type: cleanLabel(chat.chatType) || 'unknown',
    web_url: chatLink(chat.webUrl, chat.id),
    members: members.map((member) => ({
      ...viewPerson(owner, member.userId, member.displayName),
      ...(member.email ? { email: cleanLabel(member.email) } : {}),
    })),
  };
}

export function renderBody(body: Message['body']): Rendered {
  const content = body?.content ?? '';
  return body?.contentType === 'html' ? htmlToMarkdown(content) : { text: defuseImages(stripHidden(content)).trim(), pictures: [] };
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
    .map((file) => viewFile(file));
  const quotes = all
    .filter((attachment) => attachment.contentType === QUOTE)
    .map((quote) => viewQuote(owner, quote.id, quote.content));
  return { ...(files.length > 0 ? { attachments: files } : {}), ...(quotes.length > 0 ? { quotes } : {}) };
}

function viewFile(file: NonNullable<Message['attachments']>[number]): NonNullable<MessageView['attachments']>[number] {
  const link = httpsLink(file.contentUrl);
  return { name: cleanLabel(file.name) || 'unnamed', type: cleanLabel(file.contentType) || 'unknown', ...(link ? { link } : {}) };
}

function viewPictures(owner: Owner, shown: readonly Picture[]): Pick<MessageView, 'pictures'> {
  const pictures = shown.map(({ id, name }) => ({
    ...(id ? { picture_id: toHandle(owner.profile, 'picture', id) } : {}),
    name: cleanLabel(name) || 'image',
  }));
  return pictures.length > 0 ? { pictures } : {};
}

/** The same reaction of several people becomes one entry with a count. */
function viewReactions(owner: Owner, reactions: Message['reactions']): Pick<MessageView, 'reactions'> {
  const groups = new Map<string, { reaction: string; name: string; people: ReactingPerson[] }>();
  for (const { reactionType, displayName, user } of reactions ?? []) {
    const reaction = cleanLabel(reactionType) || 'unknown';
    const name = cleanLabel(displayName);
    // Custom reactions share the type and differ in the name.
    const key = JSON.stringify(reaction === 'custom' ? [reaction, name] : [reaction]);
    const group = groups.get(key) ?? { reaction, name, people: [] };
    group.people.push(viewReactingPerson(owner, user?.user));
    groups.set(key, group);
  }
  const views = [...groups.values()].map(({ reaction, name, people }) => ({
    reaction,
    ...(name ? { name } : {}),
    count: people.length,
    people: people.filter((person) => person.person_id !== undefined || person.name !== undefined),
  }));
  return views.length > 0 ? { reactions: views } : {};
}

function viewReactingPerson(owner: Owner, user: Optional<{ id?: Optional<string>; displayName?: Optional<string> }>): ReactingPerson {
  const { name, ...person } = viewPerson(owner, user?.id, user?.displayName);
  return user?.displayName ? { ...person, name } : person;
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
