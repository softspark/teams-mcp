// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

/** Lines typed or piped by the user, one at a time. */
export interface Prompt {
  /** Null when the input ended, the user pressed Ctrl+C, or the time is over. */
  read(timeoutMs: number): Promise<string | null>;
  close(): void;
}

/**
 * Reads lines without showing them. In a terminal the line is read key by key:
 * nothing appears on the screen, and the limit of 1024 or 4096 characters that
 * terminals set for a line, less than a sign-in address needs, does not apply.
 */
export function openHiddenPrompt(input: NodeJS.ReadStream | NodeJS.ReadableStream = process.stdin): Prompt {
  const nowhere = new Writable({ write: (_chunk, _encoding, done) => done() });
  const isTerminal = 'isTTY' in input && input.isTTY;
  const lines = createInterface({ input, output: nowhere, terminal: isTerminal, historySize: 0 });
  // In this mode Ctrl+C is a key like any other.
  lines.on('SIGINT', () => lines.close());
  const iterator = lines[Symbol.asyncIterator]();
  return {
    read: async (timeoutMs) => {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), timeoutMs)));
      const next = iterator.next().then((result) => (result.done ? null : result.value));
      const line = await Promise.race([next, timeout]);
      clearTimeout(timer);
      return line;
    },
    close: () => lines.close(),
  };
}
