// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { ErrorCode } from '../errors/index.js';
import { GraphError, InvalidInputError } from '../errors/index.js';
import type { Chat, Message } from '../graph/schemas.js';
import { isAllowedChat, toHandle } from './ids.js';
import type { Mark, Round } from './marks.js';
import { decodeMark, encodeMark } from './marks.js';
import type { Position } from './pages.js';
import { readPage, shiftMilliseconds, timeOf } from './pages.js';
import type { Session } from './session.js';
import type { MessageView } from './views.js';
import { viewMessage } from './views.js';

/**
 * Changes since a mark, without a change feed: Microsoft's delta query does not
 * exist for a signed-in user, so every watched chat is asked for messages
 * modified inside a closed time window.
 *
 * The window is fixed when a round starts and travels inside the mark. A round
 * may take several calls. Nothing is kept on this side: a caller that crashed
 * before it stored the new mark repeats the old one and gets the same window.
 */
export type Trigger = 'user' | 'schedule';

export interface ChangeView extends MessageView {
  readonly chat_id: string;
  readonly change: 'new' | 'edited' | 'deleted' | 'touched';
}

export interface Changes {
  readonly changes: readonly ChangeView[];
  readonly next_mark: string;
  /** False: call again with next_mark at once, the same period has more. */
  readonly complete: boolean;
  readonly period: { readonly after: string; readonly until: string };
  readonly chats_read: number;
  /** Chats without a message in the last `watch_days` days; an edit in one of them is not seen. */
  readonly idle_chats_left_out: number;
  readonly unreadable_chats: readonly { readonly chat_id: string; readonly reason: ErrorCode }[];
}

/** What one part of a round found, with the mark that continues or ends it. */
export type Sweep = Omit<Changes, 'next_mark'> & { readonly next: Mark };

/** Chats asked at the same time. */
const PARALLEL = 4;
/** Upper bound per call, so that one call ends in reasonable time. */
const MAX_CHATS_PER_CALL = 100;
/** The window ends this long before the server's clock: a message may show up a moment late. */
const SETTLE_MS = 5000;
const DAY_MS = 86_400_000;

interface Target {
  readonly chat: string;
  readonly position: Position | null;
}

interface ChatResult {
  readonly target: Target;
  readonly messages: readonly Message[];
  readonly position: Position | null;
  readonly failure?: ErrorCode;
}

export async function getChanges(
  session: Session,
  input: { trigger: Trigger; mark?: string | undefined; since?: string | undefined; limit: number },
): Promise<Changes> {
  if (input.mark !== undefined && input.since !== undefined) throw new InvalidInputError('Pass either mark or since, not both.');
  const mark = input.mark === undefined ? null : decodeMark(session, input.mark);
  // The rest of an unfinished round belongs to the run that started it.
  if (input.trigger === 'schedule' && !mark?.round) {
    await session.polls.begin(session.profile.name, input.mark ?? input.since, session.clock.now());
  }
  const { next, ...answer } = await sweep(session, { since: mark?.since ?? input.since, round: mark?.round }, input.limit);
  return { ...answer, next_mark: encodeMark(session, next) };
}

/** A round of reading, or the next part of one: asks every watched chat for the messages of a closed time window. */
export async function sweep(
  session: Session,
  start: { readonly since: string | undefined; readonly round: Round | undefined },
  limit: number,
): Promise<Sweep> {
  const listing = await listAllChats(session);
  const settled = new Date(listing.serverTime.getTime() - SETTLE_MS).toISOString();
  const round: Round = start.round ?? { until: settled, pending: [], after: '' };
  const { until } = round;
  const since = new Date(start.since ?? until).toISOString();
  const watched = selectWatched(session, listing.chats, until);
  // Without a mark or a start the call only sets the mark: "from now on".
  const isEmptyWindow = Date.parse(since) >= Date.parse(until);
  const targets = isEmptyWindow ? [] : remainingTargets(session, round, watched.ids);
  const { results, left } = await readTargets(session, targets, { since, until }, limit);
  return summarize(session, { since, round, results, left, idle: watched.idle });
}

async function listAllChats(session: Session): Promise<{ chats: readonly Chat[]; serverTime: Date }> {
  let page = await session.api.listChats();
  const { serverTime } = page;
  const chats = [...page.items];
  while (page.next !== null) {
    page = await session.api.listChats({ next: page.next });
    chats.push(...page.items);
  }
  return { chats, serverTime };
}

function selectWatched(session: Session, chats: readonly Chat[], until: string): { ids: string[]; idle: number } {
  const allowed = chats.filter((chat) => isAllowedChat(session.profile, chat.id));
  const oldest = Date.parse(until) - session.profile.watch_days * DAY_MS;
  const isWatched = (chat: Chat): boolean =>
    // Chats the user picked by hand are always watched.
    session.profile.allowed_chats !== undefined || Date.parse(chat.lastMessagePreview?.createdDateTime ?? '') >= oldest;
  const ids = [...new Set(allowed.filter(isWatched).map((chat) => chat.id))].sort();
  return { ids, idle: allowed.filter((chat) => !isWatched(chat)).length };
}

function remainingTargets(session: Session, round: Round, watched: readonly string[]): Target[] {
  return [
    // A mark may be older than the user's decision to leave a chat out.
    ...round.pending.filter(({ chat }) => isAllowedChat(session.profile, chat)).map(({ chat, position }) => ({ chat, position })),
    ...watched.filter((chat) => chat > round.after).map((chat) => ({ chat, position: null })),
  ];
}

async function readTargets(
  session: Session,
  targets: readonly Target[],
  period: { since: string; until: string },
  limit: number,
): Promise<{ results: ChatResult[]; left: readonly Target[] }> {
  const results: ChatResult[] = [];
  let taken = 0;
  let messages = 0;
  while (taken < targets.length && messages < limit && taken < MAX_CHATS_PER_CALL) {
    const batch = targets.slice(taken, taken + PARALLEL);
    const answers = await Promise.all(batch.map((target) => readTarget(session, target, period)));
    results.push(...answers);
    messages += answers.reduce((sum, answer) => sum + answer.messages.length, 0);
    taken += batch.length;
  }
  return { results, left: targets.slice(taken) };
}

async function readTarget(session: Session, target: Target, period: { since: string; until: string }): Promise<ChatResult> {
  const window = { field: 'lastModifiedDateTime', after: period.since, before: period.until } as const;
  try {
    const page = await readPage(session.api, target.chat, window, target.position);
    return { target, messages: page.messages, position: page.position };
  } catch (error) {
    // A chat the user may no longer read must not block the others. Anything
    // else ends the call: the caller repeats it with the same mark.
    const isGone = error instanceof GraphError && (error.code === 'ACCESS_DENIED' || error.code === 'NOT_FOUND');
    if (!isGone) throw error;
    return { target, messages: [], position: null, failure: error.code };
  }
}

function summarize(
  session: Session,
  state: { since: string; round: Round; results: readonly ChatResult[]; left: readonly Target[]; idle: number },
): Sweep {
  const { since, round, results, left } = state;
  const unfinished = results.flatMap(({ target, position }) => (position ? [{ chat: target.chat, position }] : []));
  const untouched = left.flatMap(({ chat, position }) => (position ? [{ chat, position }] : []));
  const complete = unfinished.length === 0 && left.length === 0;
  const lastRead = results.filter(({ target }) => target.position === null).at(-1)?.target.chat;
  const next: Mark = complete
    ? // The filter knows only "after" and "before", so the edge itself is covered by stepping back 1 ms.
      { since: shiftMilliseconds(laterOf(since, round.until), -1) }
    : { since, round: { until: round.until, pending: [...unfinished, ...untouched], after: lastRead ?? round.after } };
  return {
    changes: results
      .flatMap(({ target, messages }) => messages.map((message) => viewChange(session, target.chat, message, since)))
      .sort((a, b) => Date.parse(a.version) - Date.parse(b.version)),
    next,
    complete,
    period: { after: since, until: round.until },
    chats_read: results.length,
    idle_chats_left_out: state.idle,
    unreadable_chats: results.flatMap(({ target, failure }) =>
      failure ? [{ chat_id: toHandle(session.profile, 'chat', target.chat), reason: failure }] : [],
    ),
  };
}

function viewChange(session: Session, chat: string, message: Message, since: string): ChangeView {
  return {
    chat_id: toHandle(session.profile, 'chat', chat),
    change: classify(message, Date.parse(since)),
    ...viewMessage(session, message, chat),
    version: timeOf(message, 'lastModifiedDateTime'),
  };
}

/**
 * `touched` is a change without a new text, for example a reaction. It is
 * returned and not dropped: if the reaction came between two reads, this is
 * the first time the caller sees the message.
 */
function classify(message: Message, since: number): ChangeView['change'] {
  if (message.deletedDateTime) return 'deleted';
  if (Date.parse(message.createdDateTime) > since) return 'new';
  return Date.parse(message.lastEditedDateTime ?? '') > since ? 'edited' : 'touched';
}

function laterOf(a: string, b: string): string {
  return Date.parse(a) > Date.parse(b) ? a : b;
}
