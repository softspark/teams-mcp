// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { ChildProcess } from 'node:child_process';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runCli } from '../../src/cli/program.js';
import { RelayService } from '../../src/relay/service.js';
import { loadSettings } from '../../src/relay/settings.js';
import type { FakeChat, FakeMessage } from './graph.js';
import type { TokenOverrides } from './publisher.js';
import { encryptFor, FakePublisher } from './publisher.js';
import type { FakeSubscription } from './subscriptions.js';
import type { OrganizationName } from './world.js';
import { CLIENT_ID, TENANTS, World } from './world.js';

export const RELAY_URL = 'https://relay.example.com';

interface Entry {
  readonly id: string;
}

/** `own process` is the real thing; `this process` lets the coverage see the same tests. */
export type RelayPlace = 'own process' | 'this process';

export interface NotifyOptions {
  readonly changeType?: string;
  readonly organization?: OrganizationName;
  readonly token?: TokenOverrides;
  /** Changes the finished body, for hostile senders and relays. */
  readonly alter?: (body: NotificationBody) => unknown;
}

export interface NotificationBody {
  value: Record<string, unknown>[];
  validationTokens: string[] | null;
}

/** World with a relay in a real process, Microsoft's publisher, and the command line. */
export class LiveWorld {
  readonly publisher: FakePublisher;
  readonly mailboxes: Entry[] = [];
  /** Everything the relay ever wrote to its log. */
  log = '';
  /** Address the outermost proxy reports for Microsoft and for the user. */
  address = '20.20.32.1';
  private child: ChildProcess | null = null;
  private service: RelayService | null = null;
  port = 0;

  private constructor(
    readonly world: World,
    private readonly environment: Record<string, string>,
    private readonly where: RelayPlace,
  ) {
    this.publisher = new FakePublisher(() => world.clock.now());
    world.relayFetch = (input, init) => this.request(String(input), init);
    world.graph.subscriptions.outside = (input, init) => this.request(String(input), init);
  }

  static async create(
    names: readonly OrganizationName[] = ['contoso'],
    environment: Record<string, string> = {},
    where: RelayPlace = 'own process',
  ): Promise<LiveWorld> {
    const live = new LiveWorld(await World.create(names), environment, where);
    await live.publisher.start();
    for (const name of names) {
      const { text } = await live.run('relay', 'set', '--profile', name, '--url', RELAY_URL);
      live.mailboxes.push(JSON.parse(/^\{[\s\S]*?^\}/m.exec(text)?.[0] ?? '') as Entry);
    }
    await live.startRelay();
    return live;
  }

  get dataDirectory(): string {
    return join(this.world.paths.root, 'relay-data');
  }

  async startRelay(): Promise<void> {
    const list = join(this.world.paths.root, 'mailboxes.json');
    await writeFile(list, JSON.stringify({ mailboxes: this.mailboxes }));
    const settings = {
      RELAY_PORT: '0',
      RELAY_DATA_DIR: this.dataDirectory,
      RELAY_MAILBOXES_FILE: list,
      ...this.environment,
    };
    if (this.where === 'this process') {
      this.service = new RelayService(await loadSettings(settings), {
        log: (event, fields) => (this.log += JSON.stringify({ event, ...fields })),
        now: () => this.world.clock.now(),
        keysUrl: this.publisher.keysUrl,
      });
      this.port = await this.service.start();
      return;
    }
    const child = fork('tests/fakes/relay-process.ts', {
      execArgv: ['--import', 'tsx'],
      silent: true,
      env: {
        PATH: process.env['PATH'],
        ...settings,
        TEST_KEYS_URL: this.publisher.keysUrl,
        TEST_NOW: String(this.world.clock.now()),
      },
    });
    this.child = child;
    child.stderr?.on('data', (chunk: Buffer) => (this.log += chunk.toString()));
    this.port = await new Promise<number>((resolve, reject) => {
      let output = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        this.log += chunk.toString();
        output += chunk.toString();
        const port = /"event":"started","port":(\d+)/.exec(output)?.[1];
        if (port) resolve(Number(port));
      });
      child.once('exit', () => reject(new Error(`relay ended: ${this.log}`)));
    });
  }

  /** SIGKILL: nothing in the relay gets a chance to tidy up. */
  async stopRelay(signal: 'SIGKILL' | 'SIGTERM' = 'SIGKILL'): Promise<void> {
    await this.service?.stop();
    this.service = null;
    if (!this.child) return;
    const ended = once(this.child, 'exit');
    this.child.kill(signal);
    this.child = null;
    await ended;
  }

  /** A request to the public address, as the TLS proxy passes it on. */
  async request(url: string, init: RequestInit = {}): Promise<Response> {
    if (!this.child && !this.service) throw new TypeError('fetch failed');
    if (this.child) {
      const answered = once(this.child, 'message');
      this.child.send(this.world.clock.now());
      await answered;
    }
    const headers = new Headers(init.headers);
    if (!headers.has('x-forwarded-proto')) headers.set('x-forwarded-proto', 'https');
    if (!headers.has('x-forwarded-for')) headers.set('x-forwarded-for', this.address);
    return fetch(url.replace(RELAY_URL, `http://127.0.0.1:${this.port}`), { ...init, headers });
  }

  async run(...args: string[]): Promise<{ code: number; text: string }> {
    const output: string[] = [];
    const print = (line: string): void => void output.push(line);
    const code = await runCli(['node', 'teams-mcp', ...args], {
      runtime: this.world.runtime(),
      print,
      printError: print,
      openBrowser: () => Promise.resolve(false),
      openPrompt: () => ({ read: () => Promise.resolve(null), close: () => undefined }),
      serve: () => Promise.resolve(),
      keepWatching: () => false,
    });
    return { code, text: output.join('\n') };
  }

  async watch(name: OrganizationName = 'contoso'): Promise<{ code: number; text: string }> {
    return this.run('watch', '--once', '--profile', name);
  }

  subscription(organization: OrganizationName = 'contoso'): FakeSubscription {
    const found = this.world.graph.subscriptions.active.find((item) => item.tenant === TENANTS[organization]);
    if (!found) throw new Error('no subscription');
    return found;
  }

  body(chat: FakeChat, message: FakeMessage, options: NotifyOptions = {}): NotificationBody {
    const subscription = this.subscription(options.organization);
    const item = {
      subscriptionId: subscription.id,
      changeType: options.changeType ?? 'created',
      clientState: subscription.clientState,
      subscriptionExpirationDateTime: subscription.expirationDateTime,
      resource: `chats('${chat.id}')/messages('${message.id}')`,
      resourceData: { id: message.id, '@odata.type': '#Microsoft.Graph.chatMessage' },
      encryptedContent: encryptFor(subscription, { ...message, chatId: chat.id }),
      tenantId: subscription.tenant,
    };
    return { value: [item], validationTokens: [this.publisher.token(subscription.tenant, CLIENT_ID, options.token)] };
  }

  /** Microsoft sends a notification about a message. Returns the status the relay answered with. */
  async notify(chat: FakeChat, message: FakeMessage, options: NotifyOptions = {}): Promise<number> {
    const body = this.body(chat, message, options);
    return this.post(this.subscription(options.organization).notificationUrl, options.alter ? options.alter(body) : body);
  }

  async lifecycle(event: string, alter: (item: Record<string, unknown>) => object = (item) => item): Promise<number> {
    const { id, clientState, tenant, expirationDateTime, lifecycleNotificationUrl } = this.subscription();
    const item = { subscriptionId: id, clientState, tenantId: tenant, subscriptionExpirationDateTime: expirationDateTime, lifecycleEvent: event };
    return this.post(lifecycleNotificationUrl, { value: [alter(item)] });
  }

  async post(url: string, body: unknown): Promise<number> {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    const response = await this.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text });
    await response.arrayBuffer();
    return response.status;
  }

  async destroy(): Promise<void> {
    await this.stopRelay();
    await this.publisher.stop();
    await this.world.destroy();
  }
}
