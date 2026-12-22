// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where everything persistent lives. Tests pass their own root. */
export interface Paths {
  readonly root: string;
  readonly config: string;
  readonly tokens: string;
  readonly sent: string;
  readonly polls: string;
  /** Secrets of the relay mailboxes. */
  readonly relay: string;
  readonly watch: string;
}

export function resolvePaths(root: string = join(homedir(), '.softspark', 'teams-mcp')): Paths {
  return {
    root,
    config: join(root, 'config.json'),
    tokens: join(root, 'tokens'),
    sent: join(root, 'state', 'sent'),
    polls: join(root, 'state', 'polls'),
    relay: join(root, 'relay'),
    watch: join(root, 'state', 'watch'),
  };
}
