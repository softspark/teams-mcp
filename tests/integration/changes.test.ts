// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { FakeChat } from '../fakes/graph.js';
import type { Answer, Call } from '../fakes/world.js';
import { World } from '../fakes/world.js';

const HOUR = 3_600_000;
const MINUTE = 60_000;

describe('get_changes', () => {
  let world: World;
  let chat: FakeChat;
  let call: Call;

  beforeEach(async () => {
    world = await World.create();
    chat = world.addChat('19:one@thread.v2');
    world.say(chat, 'before the first mark');
    world.clock.advance(MINUTE);
    call = await world.start();
  });
  afterEach(() => world.destroy());

  const changes = (args: Record<string, unknown> = {}): Promise<Answer> => call('get_changes', { trigger: 'user', ...args });
  const markNow = async (): Promise<unknown> => {
    const mark = (await changes()).own['next_mark'];
    world.clock.advance(MINUTE);
    return mark;
  };
  const texts = (answer: Answer): string[] => answer.teams.changes.map((change: { text?: string }) => change.text);

  it.each(['19:bad/path', `19:${'x'.repeat(251)}`])('rejects a pending chat outside the id format (case %#)', async (id) => {
    const envelope = JSON.parse(Buffer.from(String(await markNow()), 'base64url').toString('utf-8'));
    const until = new Date(world.clock.now()).toISOString();
    envelope.data.round = { until, after: '', pending: [{ chat: id, position: { before: until, seen: [] } }] };
    const mark = Buffer.from(JSON.stringify(envelope)).toString('base64url');
    const requests = world.graph.requests.length;
    expect((await changes({ mark })).own.error?.code).toBe('INVALID_INPUT');
    expect(world.graph.requests).toHaveLength(requests);
  });

  it('starts from now on: the first call returns only a mark', async () => {
    const answer = await changes();
    expect(answer.teams.changes).toEqual([]);
    expect(answer.own).toMatchObject({ complete: true, next_mark: expect.any(String) });
  });

  it('returns new, edited, deleted and touched messages with a new version each', async () => {
    const [edited, deleted, touched] = ['will be edited', 'will be deleted', 'gets a reaction'].map((text) => world.say(chat, text));
    world.clock.advance(MINUTE);
    const mark = await markNow();
    const time = new Date(world.clock.now()).toISOString();
    Object.assign(edited!, { lastModifiedDateTime: time, lastEditedDateTime: time, body: { contentType: 'html', content: 'edited' } });
    Object.assign(deleted!, { lastModifiedDateTime: time, deletedDateTime: time });
    Object.assign(touched!, { lastModifiedDateTime: time });
    world.say(chat, 'new');
    world.clock.advance(MINUTE);
    const answer = await changes({ mark });
    const byKind = Object.fromEntries(answer.teams.changes.map((change: { change: string }) => [change.change, change]));
    expect(byKind['new']).toMatchObject({ text: 'new' });
    expect(byKind['edited']).toMatchObject({ text: 'edited', edited_at: time, version: time, message_id: `contoso/message/${edited!.id}` });
    expect(byKind['deleted']).toMatchObject({ kind: 'deleted', deleted_at: time });
    expect(byKind['deleted']).not.toHaveProperty('text');
    expect(byKind['touched']).toMatchObject({ text: 'gets a reaction' });
  });

  it('repeats the same changes for the same mark after a crash, and never the other way round', async () => {
    const mark = await markNow();
    world.say(chat, 'first');
    world.clock.advance(MINUTE);
    const read = await changes({ mark });
    // The caller crashed here: next_mark was never stored, and the server restarts.
    call = await world.start();
    world.say(chat, 'second');
    world.clock.advance(MINUTE);
    const repeated = await changes({ mark });
    expect(texts(read)).toEqual(['first']);
    expect(texts(repeated)).toEqual(['first', 'second']);
    world.clock.advance(MINUTE);
    expect(texts(await changes({ mark: repeated.own['next_mark'] }))).toEqual([]);
  });

  it('loses nothing and doubles nothing on the edge of two periods', async () => {
    let mark = await markNow();
    const seen: string[] = [];
    for (let index = 0; index < 40; index += 1) {
      world.say(chat, `m${index}`);
      world.clock.advance(1700);
      if (index % 3 !== 0) continue;
      const answer = await changes({ mark });
      seen.push(...texts(answer));
      mark = answer.own['next_mark'];
    }
    world.clock.advance(MINUTE);
    seen.push(...texts(await changes({ mark })));
    expect(seen).toEqual(Array.from({ length: 40 }, (_unused, index) => `m${index}`));
  });

  it('reads a long period in several calls that a crash may interrupt', async () => {
    const other = world.addChat('19:two@thread.v2');
    const mark = await markNow();
    for (let index = 0; index < 130; index += 1) world.say(chat, `a${index}`);
    world.say(other, 'b');
    world.clock.advance(MINUTE);
    const seen = new Set<string>();
    let next: unknown = mark;
    let calls = 0;
    for (let complete = false; !complete; calls += 1) {
      const answer = await changes({ mark: next, limit: 20 });
      texts(answer).forEach((text) => seen.add(text));
      if (calls === 1) call = await world.start();
      // Later messages belong to the next period, not to this one.
      world.say(other, `late${calls}`);
      world.clock.advance(MINUTE);
      ({ next_mark: next, complete } = answer.own as { next_mark: string; complete: boolean });
    }
    expect(calls).toBeGreaterThan(2);
    expect(seen.size).toBe(131);
    world.clock.advance(MINUTE);
    expect(texts(await changes({ mark: next }))).toHaveLength(calls);
  });

  it('starts at a given time, and refuses a time together with a mark', async () => {
    const since = new Date(world.clock.now() - HOUR).toISOString();
    expect(texts(await changes({ since }))).toEqual(['before the first mark']);
    const mark = await markNow();
    expect((await changes({ since, mark })).own.error?.code).toBe('INVALID_INPUT');
    expect((await changes({ mark: 'not-a-mark' })).own.error?.code).toBe('INVALID_INPUT');
  });

  it('names a chat it could not read, and reads the others', async () => {
    const closed = world.addChat('19:closed@thread.v2');
    const mark = await markNow();
    world.say(closed, 'hidden');
    world.say(chat, 'visible');
    world.clock.advance(MINUTE);
    world.graph.interfere = ({ path }) => (path === '/chats/19:closed@thread.v2/messages' ? { status: 403 } : undefined);
    const answer = await changes({ mark });
    expect(texts(answer)).toEqual(['visible']);
    expect(answer.own['unreadable_chats']).toEqual([{ chat_id: 'contoso/chat/19:closed@thread.v2', reason: 'ACCESS_DENIED' }]);
  });

  it('returns no mark when a read failed half way', async () => {
    const mark = await markNow();
    world.say(chat, 'kept');
    world.clock.advance(MINUTE);
    world.graph.interfere = ({ path }) => (path.endsWith('/messages') ? { status: 500 } : undefined);
    const failed = await changes({ mark });
    expect(failed.own).toEqual({ error: expect.objectContaining({ code: 'GRAPH_UNAVAILABLE' }) });
    world.graph.interfere = () => undefined;
    expect(texts(await changes({ mark }))).toEqual(['kept']);
  });

  it('reads more chats than fit on one page or into one call', async () => {
    const others = Array.from({ length: 119 }, (_unused, index) => world.addChat(`19:n${index}@thread.v2`));
    others.forEach((other) => world.say(other, 'old'));
    world.clock.advance(MINUTE);
    const mark = await markNow();
    others.forEach((other, index) => world.say(other, `n${index}`));
    world.clock.advance(MINUTE);
    const first = await changes({ mark, limit: 200 });
    const second = await changes({ mark: first.own['next_mark'], limit: 200 });
    expect([first.own['complete'], second.own['complete']]).toEqual([false, true]);
    expect(first.own['chats_read']).toBe(100);
    expect(new Set([...texts(first), ...texts(second)]).size).toBe(119);
  });

  it('leaves idle chats out and says how many', async () => {
    world.clock.advance(31 * 24 * HOUR);
    world.say(world.addChat('19:fresh@thread.v2'), 'recent');
    expect((await changes()).own['idle_chats_left_out']).toBe(1);
  });

  describe('scheduled', () => {
    const scheduled = (mark: unknown): Promise<Answer> => changes({ trigger: 'schedule', mark });

    it('runs once per day, as Microsoft requires, also after a restart', async () => {
      const mark = await markNow();
      const first = await scheduled(mark);
      call = await world.start();
      world.clock.advance(5 * HOUR);
      const tooEarly = await scheduled(first.own['next_mark']);
      expect(tooEarly.own.error).toMatchObject({ code: 'POLLING_LIMIT', next_run_at: expect.any(String) });
      expect((await changes({ mark: first.own['next_mark'] })).isError).toBe(false);
      world.clock.advance(19 * HOUR);
      expect((await scheduled(first.own['next_mark'])).isError).toBe(false);
    });

    it('may repeat a run that broke off, a few times', async () => {
      const mark = await markNow();
      const codes: (string | undefined)[] = [];
      for (let run = 0; run < 5; run += 1) {
        codes.push((await scheduled(mark)).own.error?.code);
        world.clock.advance(MINUTE);
      }
      expect(codes).toEqual([undefined, undefined, undefined, undefined, 'POLLING_LIMIT']);
    });

    it('may finish a long run', async () => {
      const mark = await markNow();
      for (let index = 0; index < 120; index += 1) world.say(chat, `a${index}`);
      world.clock.advance(MINUTE);
      const first = await changes({ trigger: 'schedule', mark, limit: 20 });
      expect(first.own['complete']).toBe(false);
      expect((await scheduled(first.own['next_mark'])).isError).toBe(false);
    });
  });
});
