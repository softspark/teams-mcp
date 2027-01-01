// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { describe, expect, it } from 'vitest';

import { GraphClient } from '../../src/graph/client.js';
import { RateLimiter } from '../../src/graph/rate-limiter.js';
import { FakeClock } from '../fakes/world.js';

const CHUNK = 64 * 1024;
const LIMIT = 10 * 1024 * 1024;
const identity = { userId: 'u', tenantId: 't', username: 'me@contoso.example' };

describe('a picture that is answered with an error', () => {
  /** An error whose body is far larger than any picture may be. */
  const ask = async (status: number, start: string): Promise<{ error: unknown; sent: number; isCancelled: boolean }> => {
    let sent = 0;
    let isCancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        controller.enqueue(Buffer.from(sent === 0 ? start.padEnd(CHUNK) : ' '.repeat(CHUNK)));
        sent += CHUNK;
        if (sent > 2 * LIMIT) controller.close();
      },
      cancel: () => void (isCancelled = true),
    });
    const clock = new FakeClock();
    const client = new GraphClient({
      tokens: { identity: () => Promise.resolve(identity), token: () => Promise.resolve({ token: 'x', identity }) },
      limiter: new RateLimiter(clock),
      clock,
      fetch: () => Promise.resolve(new Response(body, { status })),
    });
    const error: unknown = await client.getBytes({ path: '/picture', scopes: ['Chat.Read'], limits: [] }, LIMIT).catch((reason: unknown) => reason);
    return { error, sent, isCancelled };
  };

  it.each([
    [400, '{"error":{"code":"BadRequest"}}', 'GRAPH_REJECTED'],
    [403, '{"error":{"message":"Missing scope permissions"}}', 'CONSENT_MISSING'],
    [404, 'gone', 'NOT_FOUND'],
  ])('%i: only the beginning of the body is read', async (status, start, code) => {
    const { error, sent, isCancelled } = await ask(status, start);
    expect(error).toMatchObject({ code, status });
    expect(error).not.toHaveProperty('details.graph_code');
    expect(sent).toBeLessThan(5 * CHUNK);
    expect(isCancelled).toBe(true);
  });
});
