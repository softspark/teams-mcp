// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

/**
 * The relay as a process of its own, with two differences from production: the
 * parent sets the clock, and the signing keys come from a fake Microsoft.
 */
import { startRelay } from '../../src/relay/start.js';

let now = Number(process.env['TEST_NOW']);
process.on('message', (time: number) => {
  now = time;
  process.send?.('clock');
});
const service = await startRelay(process.env, { now: () => now, keysUrl: process.env['TEST_KEYS_URL'] ?? '' });
process.once('SIGTERM', () => void service?.stop().then(() => process.exit(0)));
