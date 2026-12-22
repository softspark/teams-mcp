// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPrivateFile, readIfExists, writePrivateFile } from '../../src/config/files.js';
import { ConfigStore } from '../../src/config/store.js';
import { PollGuard } from '../../src/state/poll-guard.js';

describe('files and settings', () => {
  let directory: string;
  let path: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'teams-mcp-'));
    path = join(directory, 'config.json');
  });
  afterEach(() => rm(directory, { recursive: true }));

  it.each([
    ['broken JSON', '{', 'is not valid JSON'],
    ['an unknown field', '{"profiles":{},"secret":1}', 'secret'],
    ['a default that does not exist', '{"profiles":{},"default_profile":"x"}', 'does not exist'],
    ['any organization instead of one', '{"profiles":{"a":{"tenant_id":"common","client_id":"x"}}}', 'tenant_id'],
  ])('reports %s', async (_name, content, message) => {
    await writeFile(path, content);
    await expect(new ConfigStore(path).load()).rejects.toMatchObject({ code: 'CONFIG_INVALID', message: expect.stringContaining(message) });
  });

  it('gives a file to the first who creates it', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, (_unused, index) => createPrivateFile(path, String(index))));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('leaves the old content and no rest when a write fails', async () => {
    await expect(writePrivateFile(directory, 'x')).rejects.toThrow();
    expect(await readdir(directory)).toEqual([]);
    await expect(readIfExists(directory)).rejects.toThrow();
    await expect(createPrivateFile(join(directory, 'x'.repeat(300)), '')).rejects.toThrow();
  });

  it('leaves no half-written file behind that would look like a finished one', async () => {
    await expect(createPrivateFile(path, Symbol('not a text') as never)).rejects.toThrow();
    expect(await readdir(directory)).toEqual([]);
    expect(await createPrivateFile(path, 'x')).toBe(true);
  });

  it('does not poll when its record is damaged', async () => {
    await writeFile(join(directory, 'contoso.json'), '{}');
    await expect(new PollGuard(directory).begin('contoso', 'mark', 0)).rejects.toMatchObject({ code: 'STATE_CORRUPT' });
  });
});
