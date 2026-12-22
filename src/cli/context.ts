// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { Runtime } from '../operations/runtime.js';
import type { Prompt } from './prompt.js';

/** What the commands touch outside this package; tests replace it. */
export interface CliContext {
  readonly runtime: Runtime;
  readonly print: (line: string) => void;
  readonly printError: (line: string) => void;
  readonly openBrowser: (url: string) => Promise<boolean>;
  /** Reads what the user pastes, without showing it. */
  readonly openPrompt: () => Prompt;
  readonly serve: (runtime: Runtime) => Promise<void>;
  /** Asked after each round of `watch`. */
  readonly keepWatching: () => boolean;
}
