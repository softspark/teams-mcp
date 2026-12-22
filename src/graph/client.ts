// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { z } from 'zod';

import type { TokenSource } from '../auth/authenticator.js';
import { GraphError } from '../errors/index.js';
import { readBounded } from './body.js';
import { graphFailure, isRetryable, networkFailure, retryDelay } from './failures.js';
import type { Clock, Limit, RateLimiter } from './rate-limiter.js';
import { MAX_WAIT_MS } from './rate-limiter.js';

const GRAPH_ORIGIN = 'https://graph.microsoft.com';
const API_ROOT = '/v1.0';
const TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 4;

export interface GraphRequest<T> {
  readonly path: string;
  readonly schema: z.ZodType<T>;
  readonly scopes: readonly string[];
  readonly limits: readonly Limit[];
  readonly query?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
  /** Asks for a new access token instead of one that may end soon. */
  readonly freshToken?: boolean;
}

interface GraphPatch<T> extends GraphRequest<T> {
  readonly body: unknown;
}

interface GraphPost<T> extends GraphPatch<T> {
  /** True for a request that changes something: it is repeated only when Microsoft surely refused it. */
  readonly writes: boolean;
}

export interface GraphResponse<T> {
  readonly data: T;
  /** The server's clock at the time of the answer. */
  readonly serverTime: Date;
}

interface GraphClientOptions {
  readonly tokens: TokenSource;
  readonly limiter: RateLimiter;
  readonly clock: Clock;
  /** Tests point this at a local fake. There is no setting for it: tokens go to Microsoft only. */
  readonly origin?: string;
  readonly fetch?: typeof fetch;
}

interface Call {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  readonly url: string;
  readonly writes: boolean;
  readonly body?: string;
  readonly request: Omit<GraphRequest<unknown>, 'schema'>;
}

export class GraphClient {
  private readonly origin: string;
  private readonly fetch: typeof fetch;

  constructor(private readonly options: GraphClientOptions) {
    this.origin = options.origin ?? GRAPH_ORIGIN;
    this.fetch = options.fetch ?? fetch;
  }

  async get<T>(request: GraphRequest<T>): Promise<GraphResponse<T>> {
    return this.run({ method: 'GET', url: this.buildUrl(request), writes: false, request }, readJson(request.schema, false));
  }

  /** The bytes of a file. More than `maxBytes` are refused without reading them to the end. */
  async getBytes(request: Omit<GraphRequest<unknown>, 'schema'>, maxBytes: number): Promise<Buffer> {
    const call: Call = { method: 'GET', url: this.buildUrl(request), writes: false, request };
    return (await this.run(call, (response) => readBounded(response, maxBytes))).data;
  }

  async post<T>(request: GraphPost<T>): Promise<GraphResponse<T>> {
    const body = JSON.stringify(request.body);
    return this.run({ method: 'POST', url: this.buildUrl(request), writes: request.writes, body, request }, readJson(request.schema, request.writes));
  }

  /** For changes that end the same when they happen twice, so they are repeated like a read. */
  async patch<T>(request: GraphPatch<T>): Promise<GraphResponse<T>> {
    const body = JSON.stringify(request.body);
    return this.run({ method: 'PATCH', url: this.buildUrl(request), writes: false, body, request }, readJson(request.schema, false));
  }

  async delete<T>(request: GraphRequest<T>): Promise<GraphResponse<T>> {
    return this.run({ method: 'DELETE', url: this.buildUrl(request), writes: false, request }, readJson(request.schema, false));
  }

  /**
   * Turns an @odata.nextLink into a path for `get`. A link to another host is
   * refused: following it would hand the access token over.
   */
  nextPath(nextLink: string): string {
    const prefix = `${this.origin}${API_ROOT}/`;
    if (!nextLink.startsWith(prefix)) {
      throw new GraphError('GRAPH_REJECTED', 'The next page points to an unexpected address.', { status: 0 });
    }
    return nextLink.slice(this.origin.length + API_ROOT.length);
  }

  private buildUrl(request: Omit<GraphRequest<unknown>, 'schema'>): string {
    const url = `${this.origin}${API_ROOT}${request.path}`;
    const query = Object.entries(request.query ?? {})
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join('&');
    return query ? `${url}?${query}` : url;
  }

  private async run<T>(call: Call, read: (response: Response) => Promise<T>): Promise<GraphResponse<T>> {
    let refreshed = call.request.freshToken ?? false;
    for (let attempt = 1; ; attempt += 1) {
      const response = await this.send(call, refreshed);
      if (response instanceof GraphError) {
        await this.waitOrThrow(call, response, attempt, null);
      } else if (response.ok) {
        return { data: await read(response), serverTime: this.serverTime(response) };
      } else if (response.status === 401 && !refreshed) {
        await response.body?.cancel();
        refreshed = true;
      } else {
        const failure = await graphFailure(response, call.writes, call.request.scopes);
        await this.waitOrThrow(call, failure, attempt, response.headers.get('retry-after'));
      }
    }
  }

  private async waitOrThrow(call: Call, failure: GraphError, attempt: number, retryAfter: string | null): Promise<void> {
    if (!isRetryable(failure, call.writes)) throw failure;
    const delay = retryDelay(retryAfter, attempt, this.options.clock.now());
    if (failure.status === 429) this.options.limiter.pause(call.request.limits, delay);
    if (attempt >= MAX_ATTEMPTS || delay > MAX_WAIT_MS) {
      throw new GraphError(failure.code, failure.message, {
        status: failure.status,
        outcomeUnknown: failure.outcomeUnknown,
        details: { ...failure.details, retry_after_seconds: Math.ceil(delay / 1000) },
      });
    }
    // The pause above already delays a throttled request; others wait here.
    if (failure.status !== 429) await this.options.clock.sleep(delay);
  }

  private async send(call: Call, forceRefresh: boolean): Promise<Response | GraphError> {
    const { token } = await this.options.tokens.token(call.request.scopes, { forceRefresh });
    await this.options.limiter.acquire(call.request.limits);
    try {
      return await this.fetch(call.url, {
        method: call.method,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          accept: 'application/json',
          ...(call.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...call.request.headers,
          authorization: `Bearer ${token}`,
        },
        ...(call.body === undefined ? {} : { body: call.body }),
      });
    } catch (error) {
      return networkFailure(error, call.writes);
    }
  }

  private serverTime(response: Response): Date {
    const parsed = Date.parse(response.headers.get('date') ?? '');
    return new Date(Number.isNaN(parsed) ? this.options.clock.now() : parsed);
  }
}

function readJson<T>(schema: z.ZodType<T>, writes: boolean): (response: Response) => Promise<T> {
  return (response) => parseBody(response, schema, writes);
}

async function parseBody<T>(response: Response, schema: z.ZodType<T>, writes: boolean): Promise<T> {
  const text = await response.text().catch(() => {
    throw new GraphError('NO_CONNECTION', 'The connection to Microsoft Graph broke during the answer.', { status: 0, outcomeUnknown: writes });
  });
  const parsed = schema.safeParse(toJson(text));
  if (parsed.success) return parsed.data;
  throw new GraphError('GRAPH_REJECTED', 'Microsoft Graph answered in an unexpected form.', {
    status: response.status,
    // The request was accepted, so a write may well have happened.
    outcomeUnknown: writes,
  });
}

function toJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
