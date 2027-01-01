// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { IncomingMessage, ServerResponse } from 'node:http';

/** An answer other than success. Its code is all a stranger learns. */
export class HttpRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** True when the caller itself is at fault; too many of these close the door for its address. */
    readonly isCallersFault = false,
  ) {
    super(code);
  }
}

const HEADERS = {
  'cache-control': 'no-store',
  'strict-transport-security': 'max-age=31536000',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'",
} as const;

export function answer(response: ServerResponse, status: number, body?: object | string): void {
  const type = typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json';
  response.writeHead(status, { ...HEADERS, ...(body === undefined ? {} : { 'content-type': type }) });
  response.end(typeof body === 'object' ? JSON.stringify(body) : body);
}

/** Reads a JSON body and stops as soon as it is too large. */
export async function readJson(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  if (Number(request.headers['content-length'] ?? 0) > maxBytes) throw new HttpRefusal(413, 'too_large', true);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpRefusal(413, 'too_large', true);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf-8'));
  } catch {
    throw new HttpRefusal(400, 'not_json', true);
  }
}

/** The address the outermost trusted proxy saw. What a caller wrote further left is not believed. */
export function callerAddress(request: IncomingMessage, proxyHops: number): string {
  const direct = request.socket.remoteAddress ?? 'unknown';
  if (proxyHops === 0) return direct;
  const forwarded = String(request.headers['x-forwarded-for'] ?? '').split(',');
  return forwarded.at(-proxyHops)?.trim() || direct;
}
