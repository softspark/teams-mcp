// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { ICachePlugin, TokenCacheContext } from '@azure/msal-node';
import { TokenCache } from '@azure/msal-node';

import { readIfExists, writePrivateFile } from '../config/files.js';

export function tokenCachePath(directory: string, profileName: string): string {
  return join(directory, `${profileName}.json`);
}

/**
 * Keeps the MSAL cache of ONE profile in ONE file with mode 0600.
 *
 * The file is read before every access, so a server that is already running
 * notices `teams-mcp login` and `teams-mcp logout`.
 */
export class FileTokenCache implements ICachePlugin {
  /** What this process last read from the file or wrote to it. */
  private known: string | null = null;

  constructor(private readonly path: string) {}

  async beforeCacheAccess(context: TokenCacheContext): Promise<void> {
    const content = await readIfExists(this.path);
    // MSAL adds what it reads to what it remembers. After a logout elsewhere it
    // would go on using, and write back, the tokens the user has just removed.
    if (content !== this.known) forgetAll(context);
    this.known = content;
    if (content !== null) context.tokenCache.deserialize(content);
  }

  async afterCacheAccess(context: TokenCacheContext): Promise<void> {
    if (!context.cacheHasChanged) return;
    const content = context.tokenCache.serialize();
    await writePrivateFile(this.path, content);
    this.known = content;
  }

  async clear(): Promise<void> {
    await rm(this.path, { force: true });
  }
}

function forgetAll(context: TokenCacheContext): void {
  if (!(context.tokenCache instanceof TokenCache)) return;
  const remembered = context.tokenCache.getKVStore();
  for (const key of Object.keys(remembered)) Reflect.deleteProperty(remembered, key);
}
