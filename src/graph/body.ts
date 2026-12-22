// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { GraphError } from '../errors/index.js';

/** Reads an answer up to a limit and stops the transfer as soon as it is passed. */
export async function readBounded(response: Response, maxBytes: number): Promise<Buffer> {
  const announced = Number(response.headers.get('content-length') ?? 0);
  if (announced > maxBytes) {
    await response.body?.cancel();
    throw tooLarge(maxBytes);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    // Leaving the loop early cancels the transfer.
    for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > maxBytes) throw tooLarge(maxBytes);
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof GraphError) throw error;
    throw new GraphError('NO_CONNECTION', 'The connection to Microsoft Graph broke during the answer.', { status: 0 });
  }
  return Buffer.concat(chunks);
}

/** The beginning of an answer as text, for one that is only looked into. The rest is not transferred. */
export async function readStart(response: Response, maxBytes: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
      chunks.push(chunk.subarray(0, maxBytes - size));
      size += chunk.length;
      if (size >= maxBytes) break;
    }
  } catch {
    // The connection broke. What arrived until then is enough.
  }
  return Buffer.concat(chunks).toString('utf-8');
}

function tooLarge(maxBytes: number): GraphError {
  return new GraphError('PICTURE_TOO_LARGE', 'The picture is larger than this server passes on. Open it in Teams.', {
    status: 200,
    details: { max_bytes: maxBytes },
  });
}
