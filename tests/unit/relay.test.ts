// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { MailboxStore } from '../../src/relay/mailbox-store.js';
import { Throttle, throttleKey } from '../../src/relay/throttle.js';

describe('throttleKey', () => {
  it.each([
    ['203.0.113.9', '203.0.113.9'],
    ['::ffff:203.0.113.9', '203.0.113.9'],
    ['2001:db8:1:2:aaaa::1', '2001:db8:1:2'],
    ['2001:db8:1:2:bbbb:cccc:dddd:eeee', '2001:db8:1:2'],
    ['2001:db8::1', '2001:db8:0:0'],
    ['::1', '0:0:0:0'],
  ])('%s counts as %s', (address, key) => {
    expect(throttleKey(address)).toBe(key);
  });
});

describe('Throttle', () => {
  it('forgets the oldest of very many keys', () => {
    const throttle = new Throttle(1, () => 0);
    throttle.take('first');
    expect(throttle.isSpent('first')).toBe(true);
    for (let index = 0; index < 10_000; index += 1) throttle.take(`k${index}`);
    expect(throttle.isSpent('first')).toBe(false);
    expect(throttle.isSpent('k9999')).toBe(true);
  });
});

describe('MailboxStore', () => {
  let directory = '';
  afterEach(() => rm(directory, { recursive: true }));

  const DAY = 86_400_000;
  const open = async (limits = { maxAgeMs: DAY, maxItems: 10, maxBytes: 1000 }): Promise<MailboxStore> => {
    const guid = '11111111-1111-4111-8111-111111111111';
    const hash = '0'.repeat(64);
    const mailbox = { id: 'a'.repeat(16), tenant_id: guid, client_id: guid, key_sha256: hash, client_state_sha256: hash };
    const store = new MailboxStore(mailbox, directory, limits);
    await store.load();
    return store;
  };
  const item = (text: string) => ({ digest: createHash('md5').update(text).digest('hex'), notification: { text } });

  it('removes what is too old without anybody asking, and numbers go on after a restart', async () => {
    directory = await mkdtemp(join(tmpdir(), 'relay-'));
    const store = await open();
    await store.append('messages', [item('a'), item('b')], 0);
    await store.expire(2 * DAY);
    expect(store.waiting).toEqual({ messages: 0, lifecycle: 0 });
    const again = await open();
    await again.append('messages', [item('c')], 2 * DAY);
    const page = await again.read('messages', { epoch: store.epoch, after: 2 }, 10, 2 * DAY);
    expect(page).toMatchObject({ floor: 2, head: 3, items: [{ seq: 3, notification: { text: 'c' } }] });
  });

  it('keeps to the size, and keeps calls that arrive together apart', async () => {
    directory = await mkdtemp(join(tmpdir(), 'relay-'));
    const store = await open();
    await Promise.all(Array.from({ length: 6 }, (_unused, index) => store.append('messages', [item(`${index}${'x'.repeat(300)}`)], 0)));
    const page = await store.read('messages', { after: 0 }, 10, 0);
    expect(page.items.map(({ seq }) => seq)).toEqual([4, 5, 6]);
    expect(page.floor).toBe(3);
  });
});
