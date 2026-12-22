// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { ZodError } from 'zod';

import type { Log, RelayOptions } from './service.js';
import { RelayService } from './service.js';
import { loadSettings } from './settings.js';

/** One JSON object per line. The callers pass reasons and counts, never a part of a request. */
export const logToStdout: Log = (event, fields = {}) => {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), event, ...fields })}\n`);
};

/** Runs the relay until the process is told to stop. */
export async function startRelay(
  environment: Readonly<Record<string, string | undefined>>,
  options: Partial<RelayOptions> = {},
): Promise<RelayService | null> {
  const log = options.log ?? logToStdout;
  try {
    const service = new RelayService(await loadSettings(environment), { ...options, log });
    await service.start();
    return service;
  } catch (error) {
    log('not_started', { reason: describe(error) });
    return null;
  }
}

function describe(error: unknown): string {
  if (error instanceof ZodError) return error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
  if (error instanceof SyntaxError) return 'the file with the mailboxes is not valid JSON';
  return (error as NodeJS.ErrnoException).code ?? 'unknown';
}
