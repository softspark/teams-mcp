// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { createHash } from 'node:crypto';

import { CHAT_ID } from '../config/schema.js';
import type { ErrorCode } from '../errors/index.js';
import { GraphError, InvalidInputError, isTeamsMcpError } from '../errors/index.js';
import type { Message } from '../graph/schemas.js';
import type { EncryptionKey } from '../live/certificate.js';
import type { ChatMessage } from '../live/envelope.js';
import { openMessage } from '../live/envelope.js';
import type { MessagePage, RelayItem } from '../live/relay-client.js';
import type { WatchState } from '../live/watch-state.js';
import { isLive } from '../live/watch-state.js';
import type { ChangeView, Sweep, Trigger } from './changes.js';
import { sweep } from './changes.js';
import { isAllowedChat, toHandle } from './ids.js';
import type { LivePart, Mark } from './marks.js';
import { decodeMark, encodeMark } from './marks.js';
import { shiftMilliseconds } from './pages.js';
import type { LiveLink, Session } from './session.js';
import { viewMessage } from './views.js';

/**
 * Changes from the relay instead of from polling.
 *
 * The mark is the acknowledgement: a call reads what follows its mark and lets
 * the relay delete what came before it. A caller that crashed before it stored
 * the new mark repeats the old one and gets the same messages, because nobody
 * has acknowledged them. Whatever was missed (relay offline too long, watcher
 * not running, mark used by somebody else) shows as a gap, and a gap is read
 * once from Microsoft directly, inside the polling rule.
 */
export interface LiveChanges {
  readonly changes: readonly ChangeView[];
  readonly next_mark: string;
  readonly complete: boolean;
  readonly source: 'relay';
  /** False: Microsoft does not deliver at the moment; `teams-mcp watch` has to run. */
  readonly live: boolean;
  readonly catch_up?: CatchUp;
  /** Notifications that name no chat, were not encrypted for this profile or were changed on their way. Never shown. */
  readonly refused_notifications?: number;
}

export interface CatchUp {
  /** `waiting`: a scheduled run may read from Microsoft once per day; `next_run_at` says when. */
  readonly state: 'done' | 'unfinished' | 'waiting';
  readonly after: string;
  readonly next_run_at?: string;
  readonly idle_chats_left_out?: number;
  readonly unreadable_chats?: readonly { readonly chat_id: string; readonly reason: ErrorCode }[];
}

/** Microsoft names one minute as the longest delay of a message notification; clocks may differ, too. */
const MARGIN_MS = 120_000;
/** A new subscription needs this long until reading from Microsoft overlaps with it. */
const OVERLAP_MS = 10_000;
/** An edit moves both times of a message together, a reaction only one. */
const EDIT_TOLERANCE_MS = 5000;
const MAX_SEEN = 64;
const DAY_MS = 86_400_000;
const RESOURCE = /^\/?chats\('([^']+)'\)\/messages\('(\d{1,20})'\)$/i;

export interface LiveInput {
  readonly trigger: Trigger;
  readonly mark?: string | undefined;
  readonly since?: string | undefined;
  readonly limit: number;
}

export async function getLiveChanges(session: Session, live: LiveLink, input: LiveInput): Promise<LiveChanges> {
  if (input.mark !== undefined && input.since !== undefined) throw new InvalidInputError('Pass either mark or since, not both.');
  const mark = input.mark === undefined ? null : decodeMark(session, input.mark);
  const watch = await live.watch.load();
  const page = await live.relay.readMessages(mark?.live ?? null, input.limit);
  const isDelivering = isLive(watch, session.clock.now());
  const since = mark?.since ?? input.since;
  if (since === undefined) {
    // Reading from Microsoft knows only "after", so the edge itself is covered by stepping back 1 ms.
    const start: Mark = { since: shiftMilliseconds(page.now, -1), live: { epoch: page.epoch, seq: page.head, seen: [] } };
    return { changes: [], next_mark: encodeMark(session, start), complete: true, source: 'relay', live: isDelivering };
  }
  const known = mark?.live && mark.live.epoch === page.epoch && mark.live.seq >= page.floor ? mark.live : null;
  if (known && known.seq > page.head) throw new InvalidInputError('This mark is ahead of the relay. Pass the last mark returned.');
  if (known && known.seq > page.floor) await live.relay.acknowledge('messages', known);
  const isCovered = isDelivering && Date.parse(since) >= Date.parse(watch.covered_since ?? '');
  const isMissing = !known || known.gap === true;
  const hasGap = isMissing || !isCovered || mark?.round !== undefined;
  const { gap: _gap, ...place } = known ?? { ...mark?.live, epoch: page.epoch, seq: page.floor, seen: mark?.live?.seen ?? [] };
  // An unfinished round ends at a time in the past. What went missing since then needs another one.
  const part: LivePart = mark?.round && isMissing ? { ...place, gap: true } : place;
  const state: State = { session, live, input, page, watch, isDelivering, mark: { since, round: mark?.round, live: part } };
  return hasGap ? catchUp(state) : readRelay(state, []);
}

interface State {
  readonly session: Session;
  readonly live: LiveLink;
  readonly input: LiveInput;
  readonly page: MessagePage;
  readonly watch: WatchState;
  readonly isDelivering: boolean;
  readonly mark: { readonly since: string; readonly round: Mark['round'] | undefined; readonly live: LivePart };
}

/** Reads the missed period from Microsoft, or remembers that it still has to be read. */
async function catchUp(state: State): Promise<LiveChanges> {
  const { session, mark, input } = state;
  const refusedUntil = await askPollGuard(state);
  if (refusedUntil !== null) return readRelay(state, [], { state: 'waiting', after: mark.since, next_run_at: refusedUntil });
  const found = await sweep(session, mark, input.limit);
  const part = remember(session, mark.live, found);
  const changes = found.changes.filter((change) => !mark.live.seen.includes(stateKey(change)));
  const report: CatchUp = {
    state: found.complete ? 'done' : 'unfinished',
    after: found.period.after,
    idle_chats_left_out: found.idle_chats_left_out,
    unreadable_chats: found.unreadable_chats,
  };
  const next: State = { ...state, mark: { since: found.next.since, round: found.next.round, live: part } };
  if (found.complete && changes.length < input.limit) return readRelay(next, changes, report);
  return finish(next, { changes, complete: false, catch_up: report });
}

/** Null when reading is allowed now, otherwise the time from which it is. */
async function askPollGuard({ session, input, watch, mark }: State): Promise<string | null> {
  if (input.trigger === 'user' || mark.round) return null;
  const overlapsAt = Date.parse(watch.covered_since ?? '') + OVERLAP_MS;
  if (session.clock.now() < overlapsAt) return new Date(overlapsAt).toISOString();
  try {
    await session.polls.begin(session.profile.name, input.mark ?? input.since, session.clock.now());
    return null;
  } catch (error) {
    const next = isTeamsMcpError(error) && error.code === 'POLLING_LIMIT' ? error.details['next_run_at'] : undefined;
    if (typeof next !== 'string') throw error;
    return next;
  }
}

function remember(session: Session, part: LivePart, found: Sweep): LivePart {
  const { after, until } = found.period;
  const old = part.swept;
  const continues = old !== undefined && Date.parse(after) <= Date.parse(old.until);
  const partial = found.unreadable_chats.length > 0 || (continues && old.partial);
  const recent = found.changes.filter((change) => Date.parse(change.version) > Date.parse(until) - MARGIN_MS);
  return {
    ...part,
    swept: { from: continues && Date.parse(old.from) < Date.parse(after) ? old.from : after, until, partial },
    seen: addSeen(part.seen, recent),
  };
}

/** Everything the relay holds after the place of the mark, opened, in order, each state once. */
async function readRelay(state: State, before: readonly ChangeView[], report?: CatchUp): Promise<LiveChanges> {
  const { session, page, live, mark, watch, isDelivering } = state;
  const { keys } = page.items.length > 0 ? await live.secrets.load() : { keys: [] };
  const seen = new Set(mark.live.seen);
  const fresh: ChangeView[] = [];
  let refused = 0;
  for (const item of page.items) {
    // The open part names the chat, and it decides before anything is decrypted. Without a name the
    // message could be one of a left-out chat, so it stays closed and its period is read from Microsoft.
    const place = placeOf(item);
    if (place && !isAllowedChat(session.profile, place.chatId)) continue;
    const message = place && (await readItem(session, item, place, keys));
    if (message === null) refused += 1;
    if (!message || !isAllowedChat(session.profile, message.chatId) || wasSwept(session, mark.live.swept, message)) continue;
    const change = viewItem(session, item, message);
    const key = stateKey(change);
    if (!seen.has(key)) fresh.push(change);
    seen.add(key);
  }
  fresh.sort((a, b) => Date.parse(a.version) - Date.parse(b.version));
  const hasGap = refused > 0 || report?.state === 'waiting' || mark.live.gap === true;
  const deliveredUntil = isDelivering ? page.now : (watch.authorized_until ?? mark.since);
  const readUntil = page.more ? (page.items.at(-1)?.received_at ?? mark.since) : earlier(page.now, deliveredUntil);
  const since = hasGap ? mark.since : later(mark.since, shiftMilliseconds(readUntil, -MARGIN_MS));
  const part = {
    ...mark.live,
    seq: page.items.at(-1)?.seq ?? mark.live.seq,
    seen: addSeen(mark.live.seen, fresh),
    ...(hasGap ? { gap: true } : {}),
  };
  return finish(
    { ...state, mark: { ...mark, since, live: part } },
    {
      changes: [...before, ...fresh],
      complete: !page.more,
      ...(report ? { catch_up: report } : {}),
      ...(refused > 0 ? { refused_notifications: refused } : {}),
    },
  );
}

function finish(
  { session, mark, isDelivering }: State,
  answer: Pick<LiveChanges, 'changes' | 'complete' | 'catch_up' | 'refused_notifications'>,
): LiveChanges {
  const { round, ...rest } = mark;
  return { ...answer, next_mark: encodeMark(session, round ? { ...rest, round } : rest), source: 'relay', live: isDelivering };
}

interface Place {
  readonly chatId: string;
  readonly messageId: string;
}

/** Null for everything but the documented form: another spelling of an id would slip past the list of left-out chats. */
function placeOf(item: RelayItem): Place | null {
  const [, chatId = '', messageId = ''] = RESOURCE.exec(item.notification.resource) ?? [];
  return CHAT_ID.test(chatId) ? { chatId, messageId } : null;
}

/**
 * A deletion may come without content. Then nothing in the notification is
 * signed, so Microsoft is asked for this one message. `undefined`: gone.
 */
async function readItem(
  session: Session,
  item: RelayItem,
  { chatId, messageId }: Place,
  keys: readonly EncryptionKey[],
): Promise<ChatMessage | null | undefined> {
  if (item.notification.encryptedContent) return openMessage(item.notification.encryptedContent, keys);
  try {
    return { ...(await session.api.getMessage(chatId, messageId)), chatId };
  } catch (error) {
    if (error instanceof GraphError && (error.code === 'NOT_FOUND' || error.code === 'ACCESS_DENIED')) return undefined;
    throw error;
  }
}

/**
 * True when catching up has certainly returned this state. It leaves out idle
 * chats and the last minutes before its end; there a repetition is possible
 * and `seen` decides, because repeating is better than losing.
 */
function wasSwept(session: Session, swept: LivePart['swept'], message: Message): boolean {
  if (!swept || swept.partial || message.deletedDateTime) return false;
  const version = Date.parse(message.lastModifiedDateTime ?? message.createdDateTime);
  const until = Date.parse(swept.until);
  const wasWatched =
    session.profile.allowed_chats !== undefined || Date.parse(message.createdDateTime) >= until - session.profile.watch_days * DAY_MS;
  return wasWatched && version > Date.parse(swept.from) && version <= until - MARGIN_MS;
}

function viewItem(session: Session, item: RelayItem, message: ChatMessage): ChangeView {
  return {
    chat_id: toHandle(session.profile, 'chat', message.chatId),
    change: classify(item.notification.changeType, message),
    ...viewMessage(session, message, message.chatId),
    version: message.lastModifiedDateTime ?? message.createdDateTime,
  };
}

function classify(changeType: string, message: Message): ChangeView['change'] {
  if (changeType === 'deleted' || message.deletedDateTime) return 'deleted';
  if (changeType === 'created') return 'new';
  const sinceEdit = Date.parse(message.lastModifiedDateTime ?? '') - Date.parse(message.lastEditedDateTime ?? '');
  return Math.abs(sinceEdit) <= EDIT_TOLERANCE_MS ? 'edited' : 'touched';
}

/** Names one state of one message, shorter than its ids. */
function stateKey(change: ChangeView): string {
  const state = [change.chat_id, change.message_id, Date.parse(change.version), change.change === 'deleted'].join('|');
  return createHash('sha256').update(state).digest('base64url').slice(0, 11);
}

function addSeen(seen: readonly string[], changes: readonly ChangeView[]): string[] {
  return [...new Set([...seen, ...changes.map(stateKey)])].slice(-MAX_SEEN);
}

function earlier(a: string, b: string): string {
  return Date.parse(a) < Date.parse(b) ? a : b;
}

function later(a: string, b: string): string {
  return Date.parse(a) > Date.parse(b) ? a : b;
}
