// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { FEATURE_SCOPES } from '../../src/auth/scopes.js';
import type { Paths } from '../../src/config/paths.js';
import { resolvePaths } from '../../src/config/paths.js';
import type { Clock } from '../../src/graph/rate-limiter.js';
import { Runtime } from '../../src/operations/runtime.js';
import { createServer } from '../../src/server.js';
import type { FakeChat, FakeMessage, FakeOrganization } from './graph.js';
import { FakeGraph } from './graph.js';
import type { FakeUser } from './sign-in.js';
import { FakeSignIn } from './sign-in.js';

export const CLIENT_ID = '00000000-0000-4000-8000-00000000c11e';
export const TENANTS = {
  contoso: '11111111-1111-4111-8111-111111111111',
  fabrikam: '22222222-2222-4222-8222-222222222222',
} as const;
export type OrganizationName = keyof typeof TENANTS;

export const ME: Readonly<Record<OrganizationName, FakeUser>> = {
  contoso: { tenant: TENANTS.contoso, id: 'aaaaaaaa-0000-4000-8000-000000000001', username: 'me@contoso.example' },
  fabrikam: { tenant: TENANTS.fabrikam, id: 'aaaaaaaa-0000-4000-8000-000000000002', username: 'me@fabrikam.example' },
};
export const ANNA = { id: 'bbbbbbbb-0000-4000-8000-000000000001', displayName: 'Anna Example', mail: 'anna@contoso.example' };
export const ALL_SCOPES = ['User.Read', 'Chat.Read', ...Object.values(FEATURE_SCOPES).flat()];

const START = Date.parse('2026-03-02T10:00:00.000Z');

/** Time that passes only when a test, or a wait of the server, says so. */
export class FakeClock implements Clock {
  private time = START;
  readonly sleeps: number[] = [];

  now(): number {
    return this.time;
  }

  sleep(milliseconds: number): Promise<void> {
    this.sleeps.push(milliseconds);
    this.time += milliseconds;
    return Promise.resolve();
  }

  advance(milliseconds: number): void {
    this.time += milliseconds;
  }
}

export interface Answer {
  readonly isError: boolean;
  /** The whole document, as a client reads it. */
  readonly raw: string;
  /** Fields the server vouches for. */
  readonly own: Record<string, unknown> & { error?: { code: string; message: string; [detail: string]: unknown } };
  /** Fields that hold text from Teams. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests look into many shapes
  readonly teams: any;
}

export type Call = (tool: string, args?: Record<string, unknown>) => Promise<Answer>;

export class World {
  readonly clock = new FakeClock();
  readonly graph = new FakeGraph(() => this.clock.now());
  readonly signIn = new FakeSignIn(ME.contoso, ALL_SCOPES);
  /** Leads the public address of the relay to a local process, when a test starts one. */
  relayFetch: typeof fetch = () => Promise.reject(new Error('no relay'));
  private readonly clients: Client[] = [];

  private constructor(readonly paths: Paths) {}

  static async create(profiles: readonly OrganizationName[] = ['contoso']): Promise<World> {
    const world = new World(resolvePaths(await mkdtemp(join(tmpdir(), 'teams-mcp-'))));
    await world.graph.start();
    for (const name of profiles) await world.addProfile(name);
    return world;
  }

  async addProfile(name: OrganizationName): Promise<void> {
    this.graph.organizations.set(TENANTS[name], emptyOrganization());
    const runtime = this.runtime();
    await runtime.config.addProfile(name, { tenant_id: TENANTS[name], client_id: CLIENT_ID });
    await this.logIn(name);
  }

  async logIn(name: OrganizationName): Promise<void> {
    this.signIn.person = ME[name];
    const { profile } = await this.profile(name);
    await this.runtime().authenticator(profile).login({ kind: 'device_code', show: () => undefined });
  }

  async profile(name: OrganizationName): Promise<{ profile: Parameters<Runtime['authenticator']>[0] }> {
    const config = await this.runtime().config.load();
    return { profile: { name, ...config.profiles[name]! } };
  }

  /** A new one behaves like a restarted process: only the files are shared. */
  runtime(): Runtime {
    return new Runtime({
      paths: this.paths,
      clock: this.clock,
      graphOrigin: this.graph.origin,
      signInFetch: (input, init) => this.signIn.fetch(String(input), init),
      relayFetch: (input, init) => this.relayFetch(input, init),
    });
  }

  async connect(runtime: Runtime = this.runtime()): Promise<Client> {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1.0.0' });
    await createServer(runtime).connect(serverSide);
    await client.connect(clientSide);
    this.clients.push(client);
    return client;
  }

  /** Starts a server and returns a function that calls its tools through the protocol. */
  async start(): Promise<Call> {
    const client = await this.connect();
    return async (tool, args = {}) => {
      const result = await client.callTool({ name: tool, arguments: args });
      const raw = (result.content as { text: string }[])[0]!.text;
      const { untrusted_teams_content: teams, ...own } = JSON.parse(raw) as Record<string, unknown>;
      return { isError: result.isError === true, raw, own, teams };
    };
  }

  organization(name: OrganizationName = 'contoso'): FakeOrganization {
    return this.graph.organizations.get(TENANTS[name])!;
  }

  addChat(id: string, options: Partial<FakeChat> & { organization?: OrganizationName } = {}): FakeChat {
    const { organization = 'contoso', ...rest } = options;
    const me = ME[organization];
    const chat: FakeChat = {
      id,
      topic: null,
      chatType: 'group',
      members: [
        { userId: me.id, displayName: 'Me', email: me.username },
        { userId: ANNA.id, displayName: ANNA.displayName, email: ANNA.mail },
      ],
      messages: [],
      ...rest,
    };
    this.organization(organization).chats.push(chat);
    return chat;
  }

  /** A message of Anna, sent now. */
  say(chat: { messages: FakeMessage[] }, content: string, extra: Partial<FakeMessage> = {}): FakeMessage {
    const time = new Date(this.clock.now()).toISOString();
    const message: FakeMessage = {
      id: String(this.clock.now() * 100 + chat.messages.length),
      messageType: 'message',
      createdDateTime: time,
      lastModifiedDateTime: time,
      from: { user: { id: ANNA.id, displayName: ANNA.displayName } },
      body: { contentType: 'html', content },
      ...extra,
    };
    chat.messages.push(message);
    return message;
  }

  async destroy(): Promise<void> {
    await Promise.all(this.clients.map((client) => client.close()));
    await this.graph.stop();
    await rm(this.paths.root, { recursive: true });
  }
}

function emptyOrganization(): FakeOrganization {
  return { chats: [], people: [ANNA], teams: [], hits: [] };
}
