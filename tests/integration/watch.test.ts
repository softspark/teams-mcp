// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { X509Certificate } from 'node:crypto';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WatchState } from '../../src/live/watch-state.js';
import { LiveWorld, RELAY_URL } from '../fakes/live-world.js';
import type { World } from '../fakes/world.js';
import { ME } from '../fakes/world.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('teams-mcp watch', () => {
  let live: LiveWorld;
  let world: World;

  beforeEach(async () => {
    live = await LiveWorld.create(['contoso'], {}, 'this process');
    world = live.world;
  });
  afterEach(() => live.destroy());

  const statePath = (): string => join(world.paths.watch, 'contoso.json');
  const state = async (): Promise<WatchState> => JSON.parse(await readFile(statePath(), 'utf-8')) as WatchState;
  const asked = (method: string): number => world.graph.count(method, /^\/subscriptions/);
  const last = (method: string) => world.graph.requests.filter((request) => request.method === method).at(-1)!;
  const status = async (): Promise<Record<string, unknown>> => {
    const call = await world.start();
    const { own } = await call('list_profiles');
    return (own['profiles'] as { live_messages: Record<string, unknown> }[])[0]!.live_messages;
  };
  /** Microsoft's clock, as the Date header gives it. */
  const secondNow = (): string => new Date(Math.floor(world.clock.now() / 1000) * 1000).toISOString();
  const keepLive = async (): Promise<void> => {
    expect(await live.watch()).toMatchObject({ code: 0 });
  };

  it('asks Microsoft for encrypted messages of all chats, with a certificate made here', async () => {
    expect(await status()).toEqual({ state: 'not_started' });
    await keepLive();
    expect(last('POST').body).toEqual({
      changeType: 'created,updated,deleted',
      resource: `/users/${ME.contoso.id}/chats/getAllMessages`,
      notificationUrl: `${RELAY_URL}/v1/notify/${live.mailboxes[0]!.id}/messages`,
      lifecycleNotificationUrl: `${RELAY_URL}/v1/notify/${live.mailboxes[0]!.id}/lifecycle`,
      clientState: expect.stringMatching(/^[\w-]{43}$/),
      expirationDateTime: new Date(world.clock.now() + DAY).toISOString(),
      includeResourceData: true,
      encryptionCertificate: expect.any(String),
      encryptionCertificateId: expect.any(String),
      latestSupportedTlsVersion: 'v1_2',
    });
    const certificate = new X509Certificate(Buffer.from(live.subscription().encryptionCertificate, 'base64'));
    expect(certificate.verify(certificate.publicKey)).toBe(true);
    expect(certificate.publicKey.asymmetricKeyDetails?.modulusLength).toBe(3072);
    expect(certificate.subject).toBe('CN=teams-mcp');
    expect(await status()).toMatchObject({ state: 'live', since: expect.any(String), until: expect.any(String) });
    expect(await live.run('doctor')).toMatchObject({ code: 0, text: expect.stringContaining('relay: works, 0 notifications waiting') });
  });

  it('keeps private key and secrets in a file only the user can read, and out of everything else', async () => {
    const path = join(world.paths.relay, 'contoso.json');
    const secrets = JSON.parse(await readFile(path, 'utf-8')) as { access_key: string; client_state: string; keys: { private_key: string }[] };
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    await keepLive();
    const shown = await live.run('relay', 'show');
    const list = await readFile(join(world.paths.root, 'mailboxes.json'), 'utf-8');
    const sent = JSON.stringify(world.graph.requests.map(({ body }) => body));
    const config = await readFile(world.paths.config, 'utf-8');
    for (const text of [shown.text, list, config]) {
      expect(text).not.toContain(secrets.access_key);
      expect(text).not.toContain(secrets.client_state);
    }
    for (const text of [shown.text, list, config, sent]) expect(text).not.toContain('PRIVATE KEY');
    expect(secrets.keys[0]!.private_key).toContain('PRIVATE KEY');
    expect(sent).not.toContain(secrets.access_key);
  });

  it('renews every half hour with a new access token, and otherwise leaves Microsoft alone', async () => {
    await keepLive();
    const { claims } = last('POST');
    for (let round = 0; round < 20; round += 1) {
      world.clock.advance(MINUTE);
      await keepLive();
    }
    expect(asked('PATCH')).toBe(0);
    world.clock.advance(10 * MINUTE);
    await keepLive();
    expect(asked('PATCH')).toBe(1);
    expect(last('PATCH').claims.serial).toBeGreaterThan(claims.serial);
    expect(Date.parse(live.subscription().expirationDateTime)).toBe(world.clock.now() + DAY);
    expect((await state()).covered_since).toBe(new Date(Date.parse('2026-03-02T10:00:00Z')).toISOString());
  });

  it('answers a request to reauthorize at once, but not again and again', async () => {
    await keepLive();
    world.clock.advance(10 * MINUTE);
    expect(await live.lifecycle('reauthorizationRequired')).toBe(202);
    world.clock.advance(1000);
    await keepLive();
    expect(asked('PATCH')).toBe(1);
    world.clock.advance(MINUTE);
    await live.lifecycle('reauthorizationRequired');
    world.clock.advance(1000);
    await keepLive();
    expect(asked('PATCH')).toBe(1);
    world.clock.advance(5 * MINUTE);
    await keepLive();
    await keepLive();
    expect(asked('PATCH')).toBe(2);
  });

  it('makes a new subscription when Microsoft removed it, and notes the gap', async () => {
    await keepLive();
    const { id } = live.subscription();
    world.clock.advance(10 * MINUTE);
    await live.lifecycle('subscriptionRemoved');
    world.graph.subscriptions.active = [];
    world.clock.advance(MINUTE);
    await keepLive();
    expect(live.subscription().id).not.toBe(id);
    expect(await state()).toMatchObject({ previous_id: id, covered_since: secondNow() });
  });

  it('notes a gap when Microsoft missed something', async () => {
    await keepLive();
    world.clock.advance(MINUTE);
    await live.lifecycle('missed');
    world.clock.advance(1000);
    await keepLive();
    expect((await state()).covered_since).toBe(new Date(world.clock.now()).toISOString());
    expect(asked('PATCH')).toBe(0);
  });

  it('does not believe a lifecycle notification with a wrong client state or for another subscription', async () => {
    await keepLive();
    world.clock.advance(10 * MINUTE);
    expect(await live.lifecycle('subscriptionRemoved', (item) => ({ ...item, clientState: 'guess' }))).toBe(403);
    expect(await live.lifecycle('subscriptionRemoved', (item) => ({ ...item, subscriptionId: 'dddddddd-0000-4000-8000-000000000001' }))).toBe(503);
    await keepLive();
    expect(asked('PATCH')).toBe(0);
  });

  it('is interrupted an hour after the last renewal, and then starts a new period', async () => {
    await keepLive();
    world.clock.advance(61 * MINUTE);
    expect(await status()).toMatchObject({ state: 'interrupted' });
    expect(await live.run('doctor')).toMatchObject({ code: 1, text: expect.stringContaining('teams-mcp watch --profile contoso') });
    await keepLive();
    expect((await state()).covered_since).toBe(secondNow());
    world.clock.advance(2 * DAY);
    await keepLive();
    expect(asked('POST')).toBe(2);
  });

  it('replaces a subscription it lost track of', async () => {
    await keepLive();
    const { id } = live.subscription();
    await rm(statePath());
    await keepLive();
    expect(world.graph.subscriptions.active).toHaveLength(1);
    expect(live.subscription().id).not.toBe(id);
  });

  it('does not take the subscription of another computer away, unless told to', async () => {
    await keepLive();
    const theirs = { ...live.subscription(), notificationUrl: 'https://other.example.com/v1/notify/x/messages' };
    world.graph.subscriptions.active = [theirs];
    await rm(statePath());
    expect(await live.watch()).toMatchObject({ code: 1, text: expect.stringContaining('SUBSCRIPTION_CONFLICT') });
    expect(world.graph.subscriptions.active).toEqual([theirs]);
    expect(await status()).toMatchObject({ state: 'not_started', problem: expect.stringContaining('SUBSCRIPTION_CONFLICT') });
    expect((await live.run('watch', '--once', '--replace')).code).toBe(0);
    expect(live.subscription().notificationUrl).toContain(RELAY_URL);
  });

  it.each([true, false])('changes the certificate after half a year (Microsoft lets it: %s)', async (canChange) => {
    await keepLive();
    const old = live.subscription().encryptionCertificateId;
    const chat = world.addChat('19:one@thread.v2');
    const call = await world.start();
    const { own } = await call('get_changes', { trigger: 'user' });
    const body = live.body(chat, world.say(chat, 'under the old certificate'));
    // As if made long ago: the subscription must not end meanwhile.
    const path = join(world.paths.relay, 'contoso.json');
    const secrets = JSON.parse(await readFile(path, 'utf-8')) as { keys: { created_at: string }[] };
    secrets.keys[0]!.created_at = new Date(world.clock.now() - 181 * DAY).toISOString();
    await writeFile(path, JSON.stringify(secrets));
    world.graph.subscriptions.canChangeCertificate = canChange;
    world.clock.advance(31 * MINUTE);
    await keepLive();
    expect(live.subscription().encryptionCertificateId).not.toBe(old);
    expect(asked('POST')).toBe(canChange ? 1 : 2);
    expect(await live.post(live.subscription().notificationUrl, body)).toBe(202);
    const answer = await call('get_changes', { trigger: 'user', mark: own['next_mark'] });
    expect(answer.own['refused_notifications']).toBeUndefined();
    expect(answer.teams.changes).toMatchObject([{ text: 'under the old certificate' }]);
  });

  it('says what is wrong when relay, address or sign-in do not work', async () => {
    await live.stopRelay();
    expect(await live.watch()).toMatchObject({ code: 1, text: expect.stringContaining('RELAY_UNAVAILABLE') });
    expect((await live.run('doctor')).text).toContain('relay: RELAY_UNAVAILABLE');
    await live.startRelay();
    const { outside } = world.graph.subscriptions;
    world.graph.subscriptions.outside = () => Promise.resolve(new Response('login page'));
    expect((await live.watch()).text).toContain('could not reach the relay at its public https address');
    world.graph.subscriptions.outside = outside;
    world.signIn.failure = '700082';
    expect((await live.watch()).text).toContain('SIGN_IN_EXPIRED');
    world.signIn.failure = null;
    await keepLive();
    expect(await status()).not.toHaveProperty('problem');
  });

  it('explains the missing validation token', async () => {
    await keepLive();
    const chat = world.addChat('19:one@thread.v2');
    await live.notify(chat, world.say(chat, 'x'), { alter: (body) => ({ ...body, validationTokens: null }) });
    expect(await live.run('doctor')).toMatchObject({ code: 1, text: expect.stringContaining('Assignment required') });
  });

  it('runs once per profile', async () => {
    await keepLive();
    const lock = join(world.paths.watch, 'contoso.lock');
    // The parent process runs for sure.
    await writeFile(lock, JSON.stringify({ pid: process.ppid, beat: world.clock.now() }));
    expect(await live.watch()).toMatchObject({ code: 1, text: expect.stringContaining('WATCH_BUSY') });
    world.clock.advance(4 * MINUTE);
    await keepLive();
    await writeFile(lock, 'damaged');
    await keepLive();
  });

  it('ends the delivery with logout and with relay remove', async () => {
    await keepLive();
    await live.run('logout');
    expect(world.graph.subscriptions.active).toEqual([]);
    await world.logIn('contoso');
    await keepLive();
    const removed = await live.run('relay', 'remove');
    expect(removed.text).toContain(live.mailboxes[0]!.id);
    expect(world.graph.subscriptions.active).toEqual([]);
    await expect(stat(join(world.paths.relay, 'contoso.json'))).rejects.toThrow();
    expect(await status()).toEqual({ state: 'off' });
    expect((await live.watch()).text).toContain('RELAY_NOT_CONFIGURED');
    expect((await live.run('doctor')).text).toContain('live messages: off');
  });

  it('removes the profile also when Microsoft cannot be reached', async () => {
    await keepLive();
    world.graph.interfere = () => 'drop';
    const removed = await live.run('profile', 'remove', 'contoso');
    expect(removed).toMatchObject({ code: 0, text: expect.stringContaining('stops by itself within the hour') });
    await expect(stat(join(world.paths.relay, 'contoso.json'))).rejects.toThrow();
  });

  it.each(['http://relay.example.com', 'https://user:key@relay.example.com', 'https://relay.example.com?x=1', 'relay.example.com', 'https://a b'])(
    'refuses the address %s',
    async (url) => {
      await live.run('relay', 'remove');
      expect(await live.run('relay', 'set', '--url', url)).toMatchObject({ code: 1, text: expect.stringContaining('INVALID_INPUT') });
    },
  );

  it('keeps an existing relay until it is removed', async () => {
    expect((await live.run('relay', 'set', '--url', RELAY_URL)).text).toContain('has a relay already');
  });
});
