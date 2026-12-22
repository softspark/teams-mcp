// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { FakeTokenClaims } from './sign-in.js';
import { readToken } from './sign-in.js';
import { FakeSubscriptions } from './subscriptions.js';

export interface FakeMessage {
  id: string;
  messageType: string;
  createdDateTime: string;
  lastModifiedDateTime: string;
  lastEditedDateTime?: string | null;
  deletedDateTime?: string | null;
  from: { user: { id: string; displayName: string } } | null;
  body: { contentType: string; content: string };
  [field: string]: unknown;
}

export interface FakeMember {
  userId: string;
  displayName: string;
  email: string;
}

export interface FakeChat {
  id: string;
  topic: string | null;
  chatType: string;
  members: FakeMember[];
  messages: FakeMessage[];
  readUntil?: string;
  webUrl?: string;
}

/** What one organization holds. */
export interface FakeOrganization {
  chats: FakeChat[];
  people: { id: string; displayName: string; mail: string }[];
  teams: { id: string; displayName: string; channels: { id: string; displayName: string; messages: FakeMessage[] }[] }[];
  hits: { summary: string; resource: Record<string, unknown> }[];
}

export interface FakeRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: unknown;
  readonly claims: FakeTokenClaims;
}

/** `drop`: the connection breaks before the request is handled; `drop_after`: after it. */
export type Interference = { status: number; headers?: Record<string, string>; body?: object } | 'drop' | 'drop_after' | undefined;

export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

/** Microsoft Graph over real HTTP, with the rules this package relies on. */
export class FakeGraph {
  readonly requests: FakeRequest[] = [];
  readonly organizations = new Map<string, FakeOrganization>();
  readonly subscriptions: FakeSubscriptions;
  /** Bytes of hosted content by its path, with the type Microsoft claims, and the size when it is announced. */
  readonly pictures = new Map<string, { bytes: Buffer; type: string; announced?: number }>();
  interfere: (request: FakeRequest) => Interference = () => undefined;
  private readonly server: Server;

  constructor(private readonly now: () => number) {
    this.subscriptions = new FakeSubscriptions(now);
    this.server = createServer((request, response) => void this.handle(request, response));
  }

  get origin(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  count(method: string, path: RegExp): number {
    return this.requests.filter((request) => request.method === method && path.test(request.path)).length;
  }

  private async handle(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(incoming.url ?? '/', this.origin);
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf-8');
    const request: FakeRequest = {
      method: incoming.method ?? '',
      path: decodeURIComponent(url.pathname.replace('/v1.0', '')),
      query: url.searchParams,
      body: text ? JSON.parse(text) : undefined,
      claims: readToken((incoming.headers.authorization ?? '').replace('Bearer ', '')),
    };
    this.requests.push(request);
    const interference = this.interfere(request);
    if (interference === 'drop') return void incoming.socket.destroy();
    if (typeof interference === 'object') return this.answer(response, interference.status, interference.body ?? {}, interference.headers);
    const picture = request.method === 'GET' ? this.pictures.get(request.path) : undefined;
    if (picture) {
      requireScope(request, request.path.startsWith('/teams') ? 'ChannelMessage.Read.All' : 'Chat.Read');
      const { announced, bytes, type } = picture;
      response.writeHead(200, { 'content-type': type, ...(announced === undefined ? {} : { 'content-length': announced }) });
      if (announced === undefined) return void response.end(bytes);
      // Fewer bytes than announced: the connection breaks in the middle.
      return void response.write(bytes, () => incoming.socket.end());
    }
    try {
      const body = request.path.startsWith('/subscriptions') ? await this.subscriptions.handle(request) : this.route(request);
      if (interference === 'drop_after') return void incoming.socket.destroy();
      this.answer(response, request.method === 'POST' ? 201 : 200, body);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      this.answer(response, error.status, { error: { code: error.code, message: 'Refused for secret.person@example.com' } });
    }
  }

  private answer(response: ServerResponse, status: number, body: object, headers: Record<string, string> = {}): void {
    response.writeHead(status, { 'content-type': 'application/json', date: new Date(this.now()).toUTCString(), ...headers });
    response.end(JSON.stringify(body));
  }

  private route(request: FakeRequest): object {
    const organization = this.organizations.get(request.claims.tenant);
    if (!organization) throw new Refusal(401, 'InvalidAuthenticationToken');
    const { method, path } = request;
    if (path === '/me/chats') return this.listChats(request, organization);
    if (path === '/search/query') return this.search(request, organization);
    if (path === '/users') return this.users(request, organization);
    if (path === '/me/joinedTeams') return { value: organization.teams.map(({ id, displayName }) => ({ id, displayName })) };
    const chat = /^\/chats\/([^/]+)(.*)$/.exec(path);
    if (chat) return this.chat(request, find(organization.chats, chat[1]), chat[2] ?? '');
    const team = /^\/teams\/([^/]+)\/channels(?:\/([^/]+)\/messages(?:\/([^/]+)\/replies)?)?$/.exec(path);
    if (!team) throw new Refusal(404, 'NotFound');
    const { channels } = find(organization.teams, team[1]);
    if (!team[2]) return { value: channels.map(({ id, displayName }) => ({ id, displayName })) };
    const channel = find(channels, team[2]);
    if (method === 'POST') return this.add(request, channel.messages, request.body as Partial<FakeMessage>);
    return this.paged(request, channel.messages);
  }

  private listChats(request: FakeRequest, organization: FakeOrganization): object {
    requireScope(request, 'Chat.Read');
    const items = organization.chats
      .map((chat) => ({ ...describeChat(chat), lastMessagePreview: preview(chat) }))
      .sort((a, b) => (b.lastMessagePreview?.createdDateTime ?? '').localeCompare(a.lastMessagePreview?.createdDateTime ?? ''));
    return this.paged(request, items);
  }

  private chat(request: FakeRequest, chat: FakeChat, rest: string): object {
    if (rest === '') return describeChat(chat);
    if (rest === '/members') return { value: chat.members };
    if (rest === '/messages/replyWithQuote') {
      const { messageIds, replyMessage } = request.body as { messageIds: string[]; replyMessage: Partial<FakeMessage> };
      const quoted = find(chat.messages, messageIds[0]);
      return this.add(request, chat.messages, {
        ...replyMessage,
        attachments: [{ id: quoted.id, contentType: 'messageReference', content: JSON.stringify({ messagePreview: quoted.body.content }) }],
      });
    }
    if (request.method === 'POST') return this.add(request, chat.messages, request.body as Partial<FakeMessage>);
    const one = /^\/messages\/(\d+)$/.exec(rest);
    if (one) return find(chat.messages, one[1]);
    if (rest !== '/messages') throw new Refusal(404, 'NotFound');
    return this.listMessages(request, chat);
  }

  /** As documented: the filter works only together with the order on the same property. */
  private listMessages(request: FakeRequest, chat: FakeChat): object {
    const field = (request.query.get('$orderby') ?? 'createdDateTime desc').replace(' desc', '');
    const conditions = (request.query.get('$filter') ?? '').split(' and ').filter(Boolean).map((part) => part.split(' '));
    if (conditions.some(([name]) => name !== field)) throw new Refusal(400, 'BadRequest');
    const time = (message: FakeMessage): number => Date.parse(String(message[field]));
    const items = chat.messages
      .filter((message) =>
        conditions.every(([, operator, value]) =>
          operator === 'gt' ? time(message) > Date.parse(value ?? '') : time(message) < Date.parse(value ?? ''),
        ),
      )
      .sort((a, b) => time(b) - time(a));
    return this.paged(request, items);
  }

  private add(request: FakeRequest, messages: FakeMessage[], message: Partial<FakeMessage>): FakeMessage {
    requireScope(request, /^\/teams/.test(request.path) ? 'ChannelMessage.Send' : 'ChatMessage.Send');
    const time = new Date(this.now()).toISOString();
    const created: FakeMessage = {
      ...message,
      id: String(1_700_000_000_000 + messages.length),
      messageType: 'message',
      createdDateTime: time,
      lastModifiedDateTime: time,
      from: { user: { id: request.claims.user, displayName: 'Me' } },
      body: message.body ?? { contentType: 'html', content: '' },
    };
    messages.push(created);
    return created;
  }

  private search(request: FakeRequest, organization: FakeOrganization): object {
    const [{ from, size }] = (request.body as { requests: [{ from: number; size: number }] }).requests;
    const hits = organization.hits.slice(from, from + size);
    return { value: [{ hitsContainers: [{ hits, moreResultsAvailable: from + size < organization.hits.length }] }] };
  }

  private users(request: FakeRequest, organization: FakeOrganization): object {
    const term = /"displayName:(.*)"|mail eq '([^']*)'/.exec(`${request.query.get('$search') ?? ''}${request.query.get('$filter') ?? ''}`);
    const [, name, mail] = term ?? [];
    return {
      value: organization.people.filter((person) =>
        name === undefined ? person.mail === mail : person.displayName.toLowerCase().startsWith(name.toLowerCase()),
      ),
    };
  }

  private paged(request: FakeRequest, items: readonly object[]): object {
    const top = Number(request.query.get('$top') ?? 20);
    const skip = Number(request.query.get('$skiptoken') ?? 0);
    if (skip + top >= items.length) return { value: items.slice(skip) };
    const query = new URLSearchParams(request.query);
    query.set('$skiptoken', String(skip + top));
    return { value: items.slice(skip, skip + top), '@odata.nextLink': `${this.origin}/v1.0${request.path}?${query}` };
  }
}

function describeChat(chat: FakeChat): object {
  const { id, topic, chatType, members, readUntil, webUrl } = chat;
  return { id, topic, chatType, members, webUrl, viewpoint: { lastMessageReadDateTime: readUntil ?? null } };
}

function preview(chat: FakeChat): { id: string; createdDateTime: string; from: unknown; body: unknown; isDeleted: boolean } | null {
  const last = [...chat.messages].sort((a, b) => a.createdDateTime.localeCompare(b.createdDateTime)).at(-1);
  if (!last) return null;
  const { id, createdDateTime, from, body } = last;
  return { id, createdDateTime, from, body, isDeleted: Boolean(last.deletedDateTime) };
}

function requireScope(request: FakeRequest, scope: string): void {
  if (!request.claims.scopes.includes(scope)) throw new Refusal(403, 'Forbidden');
}

function find<T extends { id: string }>(items: readonly T[], id: string | undefined): T {
  const item = items.find((candidate) => candidate.id === id);
  if (!item) throw new Refusal(404, 'NotFound');
  return item;
}
