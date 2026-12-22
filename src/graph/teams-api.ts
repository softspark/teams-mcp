// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { z } from 'zod';

import { FEATURE_SCOPES } from '../auth/scopes.js';
import type { GraphClient, GraphRequest } from './client.js';
import { limits } from './rate-limiter.js';
import type { ChannelMessage, Chat, Member, Message, Named, Person, SearchHit } from './schemas.js';
import {
  ChannelMessageSchema,
  ChatSchema,
  MemberSchema,
  MessageSchema,
  NamedSchema,
  PersonSchema,
  SearchSchema,
} from './schemas.js';

export interface Page<T> {
  readonly items: readonly T[];
  /** Path of the next page, ready for the same method; null on the last page. */
  readonly next: string | null;
  readonly serverTime: Date;
}

export interface OutgoingMention {
  readonly id: number;
  readonly mentionText: string;
  readonly mentioned: {
    readonly user: { readonly id: string; readonly displayName: string; readonly userIdentityType: 'aadUser' };
  };
}

/** A message to send, as Graph wants it. */
export interface OutgoingMessage {
  readonly body: { readonly contentType: 'html'; readonly content: string };
  readonly mentions?: readonly OutgoingMention[];
}

export interface MessageWindow {
  readonly field: 'createdDateTime' | 'lastModifiedDateTime';
  readonly after?: string;
  readonly before?: string;
}

/** A message in a chat, or in a channel; there a reply is found only below the first message of its thread. */
export type MessagePlace =
  | { readonly chatId: string; readonly messageId: string }
  | { readonly teamId: string; readonly channelId: string; readonly messageId: string; readonly threadId?: string | undefined };

type PageRequest = Omit<GraphRequest<unknown>, 'schema'>;

const READ = ['Chat.Read'];
const PAGE_SIZE = 50;
const enc = encodeURIComponent;

/** Every Microsoft Graph call this package makes, with its permission and its limits. */
export class TeamsApi {
  constructor(private readonly client: GraphClient) {}

  async listChats(options: { top?: number; next?: string } = {}): Promise<Page<Chat>> {
    const query = {
      $top: String(options.top ?? PAGE_SIZE),
      $expand: 'members,lastMessagePreview',
      $orderby: 'lastMessagePreview/createdDateTime desc',
    };
    return this.page(ChatSchema, {
      path: options.next ?? '/me/chats',
      scopes: READ,
      limits: [limits.perUser('chats')],
      ...(options.next === undefined ? { query } : {}),
    });
  }

  async getChat(chatId: string): Promise<Chat> {
    const { data } = await this.client.get({
      path: `/chats/${enc(chatId)}`,
      schema: ChatSchema,
      scopes: READ,
      limits: [limits.perChat('chat', chatId)],
    });
    return data;
  }

  async listMembers(chatId: string): Promise<Member[]> {
    return this.all(MemberSchema, {
      path: `/chats/${enc(chatId)}/members`,
      scopes: READ,
      limits: [limits.perUser('members')],
    });
  }

  /** Messages of a chat, newest first. Graph applies a filter only with the matching order. */
  async listMessages(chatId: string, window: MessageWindow, next?: string): Promise<Page<Message>> {
    const conditions = [
      ...(window.after ? [`${window.field} gt ${window.after}`] : []),
      ...(window.before ? [`${window.field} lt ${window.before}`] : []),
    ];
    const query = {
      $top: String(PAGE_SIZE),
      $orderby: `${window.field} desc`,
      ...(conditions.length > 0 ? { $filter: conditions.join(' and ') } : {}),
    };
    return this.page(MessageSchema, {
      path: next ?? `/chats/${enc(chatId)}/messages`,
      scopes: READ,
      limits: [limits.perChat('messages', chatId), limits.perTenant('messages')],
      ...(next === undefined ? { query } : {}),
    });
  }

  async getMessage(chatId: string, messageId: string): Promise<Message> {
    const { data } = await this.client.get({
      path: `/chats/${enc(chatId)}/messages/${enc(messageId)}`,
      schema: MessageSchema,
      scopes: READ,
      limits: [limits.perUser('message'), limits.perChat('message', chatId)],
    });
    return data;
  }

  /** Bytes of a picture that was pasted into a message. */
  async getPicture(place: MessagePlace, pictureId: string, maxBytes: number): Promise<Buffer> {
    const isChat = 'chatId' in place;
    const conversation = isChat ? place.chatId : place.channelId;
    return this.client.getBytes(
      {
        path: `${messagePath(place)}/hostedContents/${enc(pictureId)}/$value`,
        scopes: isChat ? READ : ['ChannelMessage.Read.All'],
        limits: [limits.perChat('picture', conversation), limits.perTenant('picture')],
        headers: { accept: '*/*' },
      },
      maxBytes,
    );
  }

  async sendToChat(chatId: string, message: OutgoingMessage, replyTo?: string): Promise<Message> {
    const base = `/chats/${enc(chatId)}/messages`;
    const { data } = await this.client.post({
      path: replyTo === undefined ? base : `${base}/replyWithQuote`,
      body: replyTo === undefined ? message : { messageIds: [replyTo], replyMessage: message },
      schema: MessageSchema,
      scopes: FEATURE_SCOPES.send,
      limits: [limits.perUser('send'), limits.perChat('send', chatId)],
      writes: true,
    });
    return data;
  }

  async search(query: string, from: number, size: number): Promise<{ hits: readonly SearchHit[]; more: boolean }> {
    const { data } = await this.client.post({
      path: '/search/query',
      body: { requests: [{ entityTypes: ['chatMessage'], query: { queryString: query }, from, size }] },
      schema: SearchSchema,
      scopes: READ,
      limits: [limits.perUser('search')],
      writes: false,
    });
    const containers = data.value.flatMap((answer) => answer.hitsContainers ?? []);
    return {
      hits: containers.flatMap((container) => container.hits ?? []),
      more: containers.some((container) => container.moreResultsAvailable === true),
    };
  }

  async findPeople(query: string, limit: number): Promise<readonly Person[]> {
    const isAddress = query.includes('@');
    const literal = isAddress ? query.replaceAll("'", "''") : query.replace(/["\\]/g, ' ').trim();
    const criteria: Record<string, string> = isAddress
      ? { $filter: `mail eq '${literal}' or userPrincipalName eq '${literal}'` }
      : { $search: `"displayName:${literal}"`, $count: 'true' };
    const page = await this.page(PersonSchema, {
      path: '/users',
      query: { $select: 'id,displayName,mail,userPrincipalName', $top: String(limit), ...criteria },
      headers: isAddress ? {} : { ConsistencyLevel: 'eventual' },
      scopes: FEATURE_SCOPES.people,
      limits: [limits.perUser('people')],
    });
    return page.items;
  }

  async listTeams(): Promise<readonly Named[]> {
    return this.all(NamedSchema, {
      path: '/me/joinedTeams',
      scopes: ['Team.ReadBasic.All'],
      limits: [limits.perTenant('teams')],
    });
  }

  async listChannels(teamId: string): Promise<readonly Named[]> {
    return this.all(NamedSchema, {
      path: `/teams/${enc(teamId)}/channels`,
      scopes: ['Channel.ReadBasic.All'],
      limits: [limits.perTenant('channels')],
    });
  }

  async listChannelMessages(
    channel: { teamId: string; channelId: string },
    options: { top: number; next?: string },
  ): Promise<Page<ChannelMessage>> {
    return this.page(ChannelMessageSchema, {
      path: options.next ?? channelMessages(channel),
      scopes: ['ChannelMessage.Read.All'],
      limits: [limits.perChat('channel', channel.channelId), limits.perTenant('channel')],
      ...(options.next === undefined ? { query: { $top: String(options.top), $expand: 'replies' } } : {}),
    });
  }

  async sendToChannel(
    channel: { teamId: string; channelId: string },
    message: OutgoingMessage,
    replyTo?: string,
  ): Promise<Message> {
    const base = channelMessages(channel);
    const { data } = await this.client.post({
      path: replyTo === undefined ? base : `${base}/${enc(replyTo)}/replies`,
      body: message,
      schema: MessageSchema,
      scopes: FEATURE_SCOPES.channel_send,
      limits: [limits.perUser('channel-send'), limits.perChat('channel-send', channel.channelId)],
      writes: true,
    });
    return data;
  }

  private async all<T extends z.ZodType>(item: T, request: PageRequest): Promise<z.infer<T>[]> {
    const items: z.infer<T>[] = [];
    let page = await this.page(item, request);
    items.push(...page.items);
    while (page.next !== null) {
      page = await this.page(item, { path: page.next, scopes: request.scopes, limits: request.limits });
      items.push(...page.items);
    }
    return items;
  }

  private async page<T extends z.ZodType>(item: T, request: PageRequest): Promise<Page<z.infer<T>>> {
    const schema = z.object({ value: z.array(item), '@odata.nextLink': z.string().optional() });
    const { data, serverTime } = await this.client.get({ ...request, schema });
    const link = data['@odata.nextLink'];
    return { items: data.value, next: link === undefined ? null : this.client.nextPath(link), serverTime };
  }
}

function channelMessages(channel: { teamId: string; channelId: string }): string {
  return `/teams/${enc(channel.teamId)}/channels/${enc(channel.channelId)}/messages`;
}

function messagePath(place: MessagePlace): string {
  if ('chatId' in place) return `/chats/${enc(place.chatId)}/messages/${enc(place.messageId)}`;
  const { messageId, threadId } = place;
  const base = channelMessages(place);
  return threadId === undefined ? `${base}/${enc(messageId)}` : `${base}/${enc(threadId)}/replies/${enc(messageId)}`;
}
