// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';

import { z } from 'zod';

import { answer, callerAddress, HttpRefusal, readJson } from './http.js';
import type { QueueName } from './mailbox-store.js';
import { MailboxStore } from './mailbox-store.js';
import type { RefusalReason } from './notifications.js';
import { examine, matchesHash } from './notifications.js';
import type { RelaySettings } from './settings.js';
import { Throttle, throttleKey } from './throttle.js';
import { KeysUnavailable, MICROSOFT_KEYS_URL, ValidationTokens } from './validation-tokens.js';

export type Log = (event: string, fields?: Readonly<Record<string, string | number>>) => void;

export interface RelayOptions {
  readonly log: Log;
  readonly now?: () => number;
  /** Replaced in tests only; there is no setting for it. */
  readonly keysUrl?: string;
}

interface Box {
  readonly store: MailboxStore;
  readonly refused: Partial<Record<RefusalReason, number>>;
}

/** Refused requests and handshakes per address, mailbox and minute, before the caller has to wait. */
const FAULTS_PER_MINUTE = 60;
const NOTIFICATIONS_PER_MINUTE = 1200;
const CALLS_PER_MINUTE = 240;
const MAX_BODIES_AT_ONCE = 32;
const MAX_CONNECTIONS = 256;
const REQUEST_TIMEOUT_MS = 10_000;
const HOUSEKEEPING_MS = 60_000;
const NO_KEY = '0'.repeat(64);

const PATH = /^\/v1\/(?:notify\/([a-z0-9]{16,64})\/(messages|lifecycle)|mailboxes\/([a-z0-9]{16,64})\/(messages|lifecycle|subscriptions|status))$/;
const MAILBOX_IN_PATH = /^\/v1\/(?:notify|mailboxes)\/([a-z0-9]{16,64})\//;
/** Microsoft never sends markup in a validation token, so nothing that looks like it is echoed. */
const HANDSHAKE_TOKEN = /^[^<>\p{Cc}]{1,4096}$/u;

const whole = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const ReadQuery = z.object({ epoch: z.string().max(64).optional(), after: whole.default(0), limit: whole.pipe(z.number().min(1).max(200)).default(100) });
const AcknowledgeQuery = z.object({ epoch: z.string().max(64), through: whole });
const SubscriptionsBody = z.strictObject({ ids: z.array(z.guid().toLowerCase()).max(5) });

/**
 * Takes Microsoft's encrypted notifications in and hands them to their owner.
 * It has no key to read them, and nothing it logs comes out of a request.
 */
export class RelayService {
  private readonly server: Server;
  private readonly boxes: ReadonlyMap<string, Box>;
  private readonly tokens: ValidationTokens;
  private readonly now: () => number;
  private readonly faults: Throttle;
  private readonly arrivals: Throttle;
  private readonly calls: Throttle;
  private readonly logged: Throttle;
  private bodies = 0;
  private housekeeping: NodeJS.Timeout | undefined;

  constructor(
    private readonly settings: RelaySettings,
    private readonly options: RelayOptions,
  ) {
    this.now = options.now ?? Date.now;
    this.tokens = new ValidationTokens(options.keysUrl ?? MICROSOFT_KEYS_URL, this.now);
    this.faults = new Throttle(FAULTS_PER_MINUTE, this.now);
    this.arrivals = new Throttle(NOTIFICATIONS_PER_MINUTE, this.now);
    this.calls = new Throttle(CALLS_PER_MINUTE, this.now);
    this.logged = new Throttle(1, this.now);
    this.boxes = new Map(
      settings.mailboxes.map((mailbox) => [
        mailbox.id,
        { store: new MailboxStore(mailbox, settings.dataDirectory, settings.queue), refused: {} },
      ]),
    );
    this.server = createServer(
      { requestTimeout: REQUEST_TIMEOUT_MS, headersTimeout: REQUEST_TIMEOUT_MS, connectionsCheckingInterval: 1000, maxHeaderSize: 16_384 },
      (request, response) => void this.handle(request, response),
    );
    this.server.maxConnections = MAX_CONNECTIONS;
  }

  /** Returns the port, which matters when the settings ask for any free one. */
  async start(): Promise<number> {
    for (const { store } of this.boxes.values()) await store.load();
    // Not awaited: the service answers handshakes also while Microsoft's keys are out of reach.
    if (this.boxes.size > 0) void this.tokens.refresh();
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.settings.port, this.settings.host, resolve);
    });
    this.housekeeping = setInterval(() => void this.expire(), HOUSEKEEPING_MS);
    const address = this.server.address();
    const port = typeof address === 'object' && address ? address.port : this.settings.port;
    this.options.log('started', { port, mailboxes: this.boxes.size });
    return port;
  }

  async stop(): Promise<void> {
    clearInterval(this.housekeeping);
    const closed = new Promise((resolve) => this.server.close(resolve));
    this.server.closeIdleConnections();
    await closed;
    this.options.log('stopped');
  }

  private async expire(): Promise<void> {
    for (const { store } of this.boxes.values()) {
      await store.expire(this.now()).catch(() => this.options.log('storage_failed', { mailbox: store.mailbox.id }));
    }
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const caller = this.callerOf(request);
    try {
      if (this.faults.isSpent(caller)) throw new HttpRefusal(429, 'slow_down');
      await this.route(request, response, caller);
    } catch (error) {
      const refusal = toRefusal(error);
      if (refusal.isCallersFault) this.faults.take(caller);
      if (refusal.status >= 500 || refusal.isCallersFault) this.note(refusal.code, refusal.status);
      if (response.headersSent) return void response.destroy();
      if (refusal.status === 429) response.setHeader('retry-after', '60');
      // The rest of a body that was not read must not be taken for the next request.
      if (!request.complete) response.setHeader('connection', 'close');
      answer(response, refusal.status, { error: refusal.code });
    }
  }

  /**
   * Faults count per address AND mailbox. Anybody can make Microsoft call this
   * service, so with the address alone a stranger could have Microsoft locked
   * out of every mailbox.
   */
  private callerOf(request: IncomingMessage): string {
    const id = MAILBOX_IN_PATH.exec(request.url ?? '')?.[1];
    const address = throttleKey(callerAddress(request, this.settings.proxyHops));
    return `${address} ${id !== undefined && this.boxes.has(id) ? id : '-'}`;
  }

  private async route(request: IncomingMessage, response: ServerResponse, caller: string): Promise<void> {
    // Joined, not resolved: "//host/path" stays a path.
    const requested = `http://relay.invalid${request.url ?? '/'}`;
    if (!URL.canParse(requested)) throw new HttpRefusal(400, 'form', true);
    const url = new URL(requested);
    if (url.pathname === '/healthz' && request.method === 'GET') return answer(response, 200, 'ok');
    const [, target, arrivalQueue, owner, resource] = PATH.exec(url.pathname) ?? [];
    if (target !== undefined) {
      const box = this.boxes.get(target);
      if (!box) throw new HttpRefusal(404, 'not_found', true);
      if (request.method !== 'POST') throw new HttpRefusal(405, 'method', true);
      const handshake = url.searchParams.get('validationToken');
      if (handshake !== null) return this.shakeHands(response, handshake, caller);
      return this.receive(request, response, box, arrivalQueue as QueueName);
    }
    if (owner === undefined) throw new HttpRefusal(404, 'not_found', true);
    const { store, refused } = this.authorize(request, owner);
    if (resource === 'subscriptions') return this.expect(request, response, store);
    if (resource === 'status' && request.method === 'GET') {
      const { epoch, waiting, subscriptions } = store;
      return answer(response, 200, { epoch, waiting, subscriptions, refused, now: new Date(this.now()).toISOString() });
    }
    if (resource === 'status') throw new HttpRefusal(405, 'method', true);
    return this.serve(request, response, store, resource as QueueName, url.searchParams);
  }

  /** Microsoft asks for its own text back before it accepts the address of a subscription. */
  private shakeHands(response: ServerResponse, token: string, caller: string): void {
    // Anybody can ask, so it counts like a fault: the echo is no service for strangers.
    this.faults.take(caller);
    if (!HANDSHAKE_TOKEN.test(token)) throw new HttpRefusal(400, 'handshake', true);
    answer(response, 200, token);
  }

  private async receive(request: IncomingMessage, response: ServerResponse, box: Box, queue: QueueName): Promise<void> {
    const verdict = await examine(box.store, queue, await this.readBody(request), this.tokens);
    if (verdict.kind === 'refused') {
      box.refused[verdict.reason] = (box.refused[verdict.reason] ?? 0) + 1;
      throw new HttpRefusal(verdict.reason === 'form' ? 400 : 403, verdict.reason, true);
    }
    if (!this.arrivals.take(box.store.mailbox.id)) throw new HttpRefusal(429, 'slow_down');
    await box.store.append(queue, verdict.items, this.now());
    if (verdict.unknownSubscriptions > 0) {
      box.refused.unknown_subscription = (box.refused.unknown_subscription ?? 0) + 1;
      // The owner registers a new subscription a moment after Microsoft created it. Microsoft tries again.
      throw new HttpRefusal(503, 'unknown_subscription');
    }
    answer(response, 202);
  }

  private authorize(request: IncomingMessage, id: string): Box {
    if (this.settings.proxyHops > 0 && request.headers['x-forwarded-proto'] !== 'https') {
      throw new HttpRefusal(403, 'https_required', true);
    }
    const [, key = ''] = /^Bearer ([\w-]{32,200})$/.exec(request.headers.authorization ?? '') ?? [];
    const box = this.boxes.get(id);
    if (!matchesHash(key, box?.store.mailbox.key_sha256 ?? NO_KEY) || !box) throw new HttpRefusal(401, 'unauthorized', true);
    if (!this.calls.take(id)) throw new HttpRefusal(429, 'slow_down');
    return box;
  }

  private async expect(request: IncomingMessage, response: ServerResponse, store: MailboxStore): Promise<void> {
    if (request.method !== 'PUT') throw new HttpRefusal(405, 'method', true);
    const { ids } = SubscriptionsBody.parse(await this.readBody(request));
    await store.expectSubscriptions(ids);
    answer(response, 200, { epoch: store.epoch });
  }

  private async serve(
    request: IncomingMessage,
    response: ServerResponse,
    store: MailboxStore,
    queue: QueueName,
    search: URLSearchParams,
  ): Promise<void> {
    const query = Object.fromEntries(search);
    if (request.method === 'GET') {
      const { epoch, after, limit } = ReadQuery.parse(query);
      const now = this.now();
      const page = await store.read(queue, { after, ...(epoch === undefined ? {} : { epoch }) }, limit, now);
      return answer(response, 200, { epoch: store.epoch, now: new Date(now).toISOString(), ...page });
    }
    if (request.method !== 'DELETE') throw new HttpRefusal(405, 'method', true);
    const { epoch, through } = AcknowledgeQuery.parse(query);
    if (epoch !== store.epoch) throw new HttpRefusal(409, 'epoch');
    if (!(await store.acknowledge(queue, through))) throw new HttpRefusal(409, 'position');
    answer(response, 204);
  }

  private async readBody(request: IncomingMessage): Promise<unknown> {
    if (this.bodies >= MAX_BODIES_AT_ONCE) throw new HttpRefusal(503, 'busy');
    this.bodies += 1;
    try {
      return await readJson(request, this.settings.maxBodyBytes);
    } finally {
      this.bodies -= 1;
    }
  }

  /** One line per reason and minute, so that a stranger cannot fill the log. */
  private note(reason: string, status: number): void {
    if (this.logged.take(reason)) this.options.log('refused', { reason, status });
  }
}

function toRefusal(error: unknown): HttpRefusal {
  if (error instanceof HttpRefusal) return error;
  if (error instanceof z.ZodError) return new HttpRefusal(400, 'form', true);
  if (error instanceof KeysUnavailable) return new HttpRefusal(503, 'keys_unavailable');
  return new HttpRefusal(500, 'internal');
}
