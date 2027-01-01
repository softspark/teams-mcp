// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { toAuthError } from '../../src/auth/auth-errors.js';
import { browserCommand, openBrowser } from '../../src/auth/browser.js';
import { networkFailure } from '../../src/graph/failures.js';
import { systemClock } from '../../src/graph/rate-limiter.js';

describe('toAuthError', () => {
  it.each(['50105', '50020', '50034', '90072', '99999'])('keeps account and unknown failures private (%s)', (number) => {
    const error = toAuthError({ errorCode: 'provider_failure', errorMessage: `AADSTS${number}` });
    expect(error).toMatchObject({ code: 'SIGN_IN_FAILED', message: 'The sign-in failed.' });
    expect(error.details).toEqual({});
  });

  it.each([
    [{ errorCode: 'consent_required' }, 'CONSENT_MISSING'],
    [{ errorCode: 'login_required' }, 'SIGN_IN_EXPIRED'],
    [{ errorMessage: 'AADSTS7000218: secret' }, 'SIGN_IN_FAILED'],
    [{ errorCode: 'Secret Person' }, 'SIGN_IN_FAILED'],
    ['a text', 'SIGN_IN_FAILED'],
  ])('maps %j to %s without its text', (error, code) => {
    const result = toAuthError(error);
    expect(result.code).toBe(code);
    expect(result.details).not.toHaveProperty('aadsts');
    expect(JSON.stringify([result.message, result.details])).not.toMatch(/secret/i);
  });
});

describe('openBrowser', () => {
  const url = 'https://login.example/?a=1&b=2';

  it.each(['darwin', 'linux', 'win32'] as const)('passes the address to no shell on %s', (platform) => {
    const { command, args } = browserCommand(url, platform);
    expect(command).not.toMatch(/cmd|sh$/);
    expect(args.at(-1)).toBe(url);
  });

  it('says whether a browser could be started, and opens nothing but https', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'teams-mcp-'));
    vi.stubEnv('PATH', directory);
    expect(await openBrowser(url, 'linux')).toBe(false);
    await writeFile(join(directory, 'xdg-open'), '#!/bin/sh\n', { mode: 0o755 });
    expect(await openBrowser(url, 'linux')).toBe(true);
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true });
    await expect(openBrowser('file:///etc/passwd', 'linux')).rejects.toThrow('https');
  });
});

it('networkFailure knows a request that never left from one that may have arrived', () => {
  const refused = new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
  const broken = new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
  expect(networkFailure(refused, true).outcomeUnknown).toBe(false);
  expect(networkFailure(broken, true).outcomeUnknown).toBe(true);
  expect(networkFailure(broken, false).outcomeUnknown).toBe(false);
});

it('systemClock waits', async () => {
  const start = systemClock.now();
  await systemClock.sleep(15);
  expect(systemClock.now() - start).toBeGreaterThanOrEqual(10);
});
