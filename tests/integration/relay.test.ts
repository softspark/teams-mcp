// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { fork } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SecretStore } from '../../src/live/secrets.js';
import type { FakeChat } from '../fakes/graph.js';
import type { NotificationBody, NotifyOptions } from '../fakes/live-world.js';
import { LiveWorld, RELAY_URL } from '../fakes/live-world.js';
import type { TokenOverrides } from '../fakes/publisher.js';
import type { OrganizationName } from '../fakes/world.js';
import { TENANTS } from '../fakes/world.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

interface Page {
  epoch: string;
  floor: number;
  head: number;
  more: boolean;
  items: { seq: number; notification: Record<string, unknown> }[];
}

describe.each(['own process', 'this process'] as const)('relay in %s', (where) => {
  let live: LiveWorld;
  let chat: FakeChat;
  const keys: Partial<Record<OrganizationName, string>> = {};

  beforeAll(async () => {
    live = await LiveWorld.create(['contoso', 'fabrikam'], { RELAY_MAX_ITEMS: '5', RELAY_MAX_BODY_KB: '64' }, where);
    chat = live.world.addChat('19:one@thread.v2');
    for (const name of ['contoso', 'fabrikam'] as const) {
      keys[name] = (await new SecretStore(live.world.paths.relay, name).load()).access_key;
      expect((await live.watch(name)).code).toBe(0);
    }
  });
  afterAll(() => live.destroy());
  beforeEach(async () => {
    // A new minute for the limits, and an empty mailbox.
    live.world.clock.advance(MINUTE);
    const { epoch, head } = await read();
    await call('DELETE', `messages?epoch=${epoch}&through=${head}`);
  });

  const mailbox = (name: OrganizationName): string => live.mailboxes[name === 'contoso' ? 0 : 1]!.id;
  const call = (method: string, resource: string, init: RequestInit & { name?: OrganizationName; key?: string } = {}): Promise<Response> => {
    const { name = 'contoso', key = keys[name], ...rest } = init;
    const headers = { authorization: `Bearer ${key}`, ...(rest.headers as Record<string, string> | undefined) };
    return live.request(`${RELAY_URL}/v1/mailboxes/${mailbox(name)}/${resource}`, { ...rest, method, headers });
  };
  const read = async (query = '', name: OrganizationName = 'contoso'): Promise<Page> =>
    (await (await call('GET', `messages${query}`, { name })).json()) as Page;
  const notify = (options: NotifyOptions = {}): Promise<number> => live.notify(chat, live.world.say(chat, 'secret text'), options);
  const item = (change: (first: Record<string, unknown>) => void) => ({
    alter: (body: NotificationBody): unknown => {
      change(body.value[0]!);
      return body;
    },
  });
  const files = async (): Promise<string[]> => {
    const names = await readdir(live.dataDirectory, { recursive: true });
    return names.filter((name) => name.includes('messages/') && !name.endsWith('floor.json'));
  };

  describe('handshake', () => {
    const shake = (query: string, id = mailbox('contoso')): Promise<Response> =>
      live.request(`${RELAY_URL}/v1/notify/${id}/messages${query}`, { method: 'POST' });

    it('sets transport and framing headers on success and refusal', async () => {
      for (const response of [await shake('?validationToken=a'), await shake('?validationToken=')]) {
        expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000');
        expect(response.headers.get('x-frame-options')).toBe('DENY');
      }
    });

    it('returns the decoded token as plain text', async () => {
      const response = await shake('?validationToken=Validation%3A+a%2Bb%2F%C5%BC');
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await response.text()).toBe('Validation: a+b/ż');
    });

    it.each(['?validationToken=%3Cscript%3E', '?validationToken=', '?validationToken=a%0D%0Ab', `?validationToken=${'x'.repeat(5000)}`])(
      'does not echo %.40s',
      async (query) => {
        const response = await shake(query);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'handshake' });
      },
    );

    it('answers for known mailboxes only', async () => {
      expect((await shake('?validationToken=a', 'f'.repeat(32))).status).toBe(404);
    });
  });

  it('keeps a notification encrypted until it is acknowledged, and then deletes it', async () => {
    expect(await notify()).toBe(202);
    const page = await read();
    expect(page.items).toHaveLength(1);
    expect(Object.keys(page.items[0]!.notification).sort()).toEqual(['changeType', 'encryptedContent', 'resource', 'subscriptionId']);
    const [file] = await files();
    const stored = await readFile(join(live.dataDirectory, file!), 'utf-8');
    expect(stored).not.toContain('secret text');
    expect(stored).not.toContain(live.subscription().clientState);
    const position = `epoch=${page.epoch}&through=${page.head}`;
    expect((await call('DELETE', `messages?${position}`)).status).toBe(204);
    expect(await files()).toEqual([]);
    expect(await read()).toMatchObject({ items: [], floor: page.head, head: page.head });
    // Repeating it is harmless.
    expect((await call('DELETE', `messages?${position}`)).status).toBe(204);
  });

  it('refuses to acknowledge beyond the head without deleting anything', async () => {
    expect(await notify()).toBe(202);
    const page = await read();
    expect((await call('DELETE', `messages?epoch=${page.epoch}&through=${page.head + 1}`)).status).toBe(409);
    expect((await read()).items).toEqual(page.items);
  });

  it('refuses to delete by a position of another storage', async () => {
    expect((await call('DELETE', 'messages?epoch=other&through=9')).status).toBe(409);
  });

  it('stores a repeated delivery once', async () => {
    const body = live.body(chat, live.world.say(chat, 'twice'));
    const { notificationUrl } = live.subscription();
    expect([await live.post(notificationUrl, body), await live.post(notificationUrl, body)]).toEqual([202, 202]);
    expect((await read()).items).toHaveLength(1);
  });

  it('pushes the oldest out when the mailbox is full, and says so', async () => {
    const before = await read();
    for (let index = 0; index < 7; index += 1) expect(await notify()).toBe(202);
    const page = await read('?limit=3');
    expect(page.floor).toBe(before.head + 2);
    expect(page.items.map(({ seq }) => seq)).toEqual([1, 2, 3].map((step) => page.floor + step));
    expect(page.more).toBe(true);
  });

  it('forgets what nobody fetched in time', async () => {
    await notify();
    live.world.clock.advance(73 * HOUR);
    const page = await read();
    expect(page.items).toEqual([]);
    expect(page.floor).toBe(page.head);
    for (const name of ['contoso', 'fabrikam'] as const) await live.watch(name);
  });

  it('survives being killed, with a half-written file on the disk', async () => {
    await notify();
    const before = await read();
    await live.stopRelay('SIGKILL');
    await writeFile(join(live.dataDirectory, mailbox('contoso'), 'messages', 'x.tmp'), '{"half');
    await live.startRelay();
    expect(await read()).toEqual({ ...before, now: expect.any(String) });
    expect(await notify()).toBe(202);
    expect((await read()).head).toBe(before.head + 1);
    expect((await files()).some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  describe('strangers', () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const HOUR_AGO = Date.parse('2026-01-01') / 1000;
    const tokens: [string, TokenOverrides][] = [
      ['for another application', { claims: { aud: TENANTS.fabrikam } }],
      ['for another organization', { claims: { tid: TENANTS.fabrikam } }],
      ['of another issuer', { claims: { iss: 'https://sts.evil.example/' } }],
      ['of another service', { claims: { appid: TENANTS.fabrikam } }],
      ['naming the service in the wrong claim', { claims: { appid: undefined, azp: '0bf30f3b-4a52-48df-9a82-234910c4a086' } }],
      ['that ended', { claims: { exp: HOUR_AGO } }],
      ['of the future', { claims: { nbf: 4_000_000_000 } }],
      ['without an end', { claims: { exp: undefined } }],
      ['signed by somebody else', { key: other }],
      ['with an unknown key', { header: { kid: 'key-2' } }],
      ['without a signature algorithm', { header: { alg: 'none' } }],
      ['with a symmetric algorithm', { header: { alg: 'HS256' } }],
    ];
    it.each(tokens)('refuses a token %s', async (_name, token) => {
      expect(await notify({ token })).toBe(403);
      expect((await read()).items).toEqual([]);
    });

    it('accepts a token of version 2.0', async () => {
      const claims = { ver: '2.0', iss: `https://login.microsoftonline.com/${TENANTS.contoso}/v2.0`, appid: undefined };
      expect(await notify({ token: { claims: { ...claims, azp: '0bf30f3b-4a52-48df-9a82-234910c4a086' } } })).toBe(202);
    });

    it.each([null, [], ['garbage'], ['a.b.c'], ['']])('refuses validationTokens %j', async (validationTokens) => {
      expect(await notify({ alter: (body) => ({ ...body, validationTokens }) })).toBe(403);
    });

    it('refuses when one of two tokens is wrong', async () => {
      expect(await notify({ alter: (body) => ({ ...body, validationTokens: [...body.validationTokens!, 'a.b.c'] }) })).toBe(403);
    });

    it.each([
      ['client state', 'clientState', 'guess'],
      ['organization', 'tenantId', TENANTS.fabrikam],
    ])('refuses another %s, also when only one of two items has it', async (_name, field, value) => {
      expect(await notify(item((first) => (first[field] = value)))).toBe(403);
      const mixed = (body: NotificationBody): object => ({ ...body, value: [...body.value, { ...body.value[0], [field]: value }] });
      expect(await notify({ alter: mixed })).toBe(403);
      expect((await read()).items).toEqual([]);
    });

    it('does not store for an unexpected subscription, and lets Microsoft try again', async () => {
      const unknown = item((first) => (first['subscriptionId'] = 'dddddddd-0000-4000-8000-000000000001'));
      expect(await notify(unknown)).toBe(503);
      expect((await read()).items).toEqual([]);
    });

    it.each(['', '[]', 'null', '{"value":[]}', '{"value":{}}', '{"__proto__":{"value":1}}', '['.repeat(30_000), '\u0000'])(
      'refuses the body %.30j',
      async (body) => {
        expect(await live.post(live.subscription().notificationUrl, body)).toBe(400);
      },
    );

    it('refuses a new message without content', async () => {
      expect(await notify(item((first) => delete first['encryptedContent']))).toBe(400);
    });

    it('refuses a body that is too large, announced or not', async () => {
      const url = live.subscription().notificationUrl;
      expect(await live.post(url, 'x'.repeat(65 * 1024))).toBe(413);
      const socket = connect(live.port, '127.0.0.1');
      socket.on('error', () => undefined);
      let answer = '';
      socket.on('data', (chunk) => (answer += chunk.toString()));
      socket.write(`POST ${new URL(url).pathname} HTTP/1.1\r\nhost: relay\r\ntransfer-encoding: chunked\r\n\r\n`);
      // Never says that it is finished: only the relay can end this.
      socket.write(`14000\r\n${'x'.repeat(0x14000)}\r\n`);
      await once(socket, 'close');
      expect(answer).toMatch(/^HTTP\/1\.1 413 /);
      expect((await call('GET', 'status')).status).toBe(200);
    });

    it.each(['/', '/v1', '/v1/notify', '/v1/mailboxes', '//evil.example/v1', '/v1/notify/../../etc/passwd', '/v1/mailboxes/%2e%2e/status'])(
      'has nothing at %s',
      async (path) => {
        expect([400, 404]).toContain((await live.request(`${RELAY_URL}${path}`)).status);
      },
    );
  });

  describe('owners', () => {
    it('open only their own mailbox', async () => {
      await notify();
      expect((await read('', 'fabrikam')).items).toEqual([]);
      for (const key of [keys.fabrikam!, 'x'.repeat(43), '', live.mailboxes[0]!.id]) {
        const response = await call('GET', 'messages', { key });
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'unauthorized' });
      }
    });

    it('do not get a notification for another mailbox', async () => {
      const body = live.body(chat, live.world.say(chat, 'for contoso'));
      expect(await live.post(live.subscription('fabrikam').notificationUrl, body)).toBe(403);
    });

    it('are refused without TLS in front', async () => {
      expect((await call('GET', 'status', { headers: { 'x-forwarded-proto': 'http' } })).status).toBe(403);
    });

    it.each([
      ['POST', 'messages'],
      ['GET', 'subscriptions'],
      ['PUT', 'status'],
    ])('cannot %s %s', async (method, resource) => {
      expect((await call(method, resource)).status).toBe(405);
    });

    it.each(['?limit=0', '?limit=201', '?after=-1', '?after=x'])('get an error for %s', async (query) => {
      expect((await call('GET', `messages${query}`)).status).toBe(400);
    });

    it('cannot expect arbitrary things', async () => {
      for (const body of ['{"ids":["../x"]}', '{"ids":[],"more":1}', '{}']) {
        expect((await call('PUT', 'subscriptions', { body })).status).toBe(400);
      }
    });
  });

  it('does not let a stranger lock Microsoft out through paths and mailboxes of others', async () => {
    const wrong = [`${RELAY_URL}/v1/notify/${'f'.repeat(32)}/messages?validationToken=a`, live.subscription('fabrikam').notificationUrl];
    for (const url of wrong) for (let index = 0; index < 61; index += 1) await live.post(url, '{}');
    expect(await live.post(wrong[1]!, '{}')).toBe(429);
    expect(await notify()).toBe(202);
  });

  it('makes an address wait after too many faults, and nobody else', async () => {
    const attempt = (address: string): Promise<Response> =>
      call('GET', 'status', { key: 'x'.repeat(43), headers: { 'x-forwarded-for': address } });
    // The left part is what the caller claims; only the right one was seen by the proxy.
    for (let index = 0; index < 60; index += 1) expect((await attempt(`10.0.0.${index}, 203.0.113.9`)).status).toBe(401);
    const refused = await attempt('203.0.113.9');
    expect([refused.status, refused.headers.get('retry-after')]).toEqual([429, '60']);
    expect(await notify()).toBe(202);
    live.world.clock.advance(MINUTE);
    expect((await attempt('203.0.113.9')).status).toBe(401);
  });

  it('asks Microsoft to try again while the signing keys cannot be read', async () => {
    await live.stopRelay('SIGTERM');
    live.publisher.keysStatus = 500;
    await live.startRelay();
    expect(await notify()).toBe(503);
    live.publisher.keysStatus = 200;
    live.world.clock.advance(MINUTE);
    expect(await notify()).toBe(202);
  });

  it('does not take a key that signs for another organization only', async () => {
    live.publisher.issuer = `https://login.microsoftonline.com/${TENANTS.fabrikam}/v2.0`;
    live.world.clock.advance(2 * HOUR);
    expect(await notify()).toBe(403);
    live.publisher.issuer = 'https://login.microsoftonline.com/{tenantid}/v2.0';
    live.world.clock.advance(2 * HOUR);
    expect(await notify()).toBe(202);
  });

  // Last: it looks back at everything the tests above made the relay log.
  it('logged no payload, key, address, or id of a message', () => {
    expect(live.log).toContain('"event":"refused"');
    const { clientState, encryptionCertificateId, id } = live.subscription();
    for (const secret of [clientState, encryptionCertificateId, id, keys.contoso!, keys.fabrikam!, chat.id, '203.0.113.9', 'encryptedContent', 'eyJ']) {
      expect(live.log).not.toContain(secret);
    }
  });
});

describe('relay from the command line', () => {
  const start = async (mailboxes: string, extra: Record<string, string> = {}) => {
    const live = await LiveWorld.create([]);
    const file = join(live.world.paths.root, 'list.json');
    await writeFile(file, mailboxes);
    const child = fork('src/relay/main.ts', {
      execArgv: ['--import', 'tsx'],
      silent: true,
      env: { PATH: process.env['PATH'], RELAY_PORT: '0', RELAY_DATA_DIR: join(live.world.paths.root, 'd'), RELAY_MAILBOXES_FILE: file, ...extra },
    });
    const [line] = (await once(child.stdout!, 'data')) as [Buffer];
    return { live, child, log: JSON.parse(line.toString()) as Record<string, string> };
  };

  it('starts, answers the health check and stops when told to', async () => {
    const { live, child, log } = await start('{"mailboxes":[]}');
    expect(log).toMatchObject({ event: 'started', mailboxes: 0 });
    const response = await fetch(`http://127.0.0.1:${log['port']}/healthz`);
    expect([response.status, await response.text()]).toEqual([200, 'ok']);
    const ended = once(child, 'exit');
    child.kill('SIGTERM');
    expect(await ended).toEqual([0, null]);
    await live.destroy();
  });

  const entry = { id: 'a'.repeat(32), tenant_id: TENANTS.contoso, client_id: TENANTS.contoso, key_sha256: '0'.repeat(64), client_state_sha256: '0'.repeat(64) };
  it.each([
    ['no JSON', '{', {}, 'not valid JSON'],
    ['a secret instead of a hash', JSON.stringify({ mailboxes: [{ ...entry, key_sha256: 'my-key' }] }), {}, 'key_sha256'],
    ['two mailboxes with one id', JSON.stringify({ mailboxes: [entry, entry] }), {}, 'share an id'],
    ['a senseless limit', '{"mailboxes":[]}', { RELAY_MAX_AGE_HOURS: '0' }, 'RELAY_MAX_AGE_HOURS'],
  ])('does not start with %s', async (_name, mailboxes, extra, reason) => {
    const { live, child, log } = await start(mailboxes, extra);
    expect(log).toMatchObject({ event: 'not_started', reason: expect.stringContaining(reason) });
    if (child.exitCode === null) await once(child, 'exit');
    expect(child.exitCode).toBe(1);
    await live.destroy();
  });
});
