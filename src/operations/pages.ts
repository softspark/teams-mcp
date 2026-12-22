// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { z } from 'zod';

import type { Message } from '../graph/schemas.js';
import type { MessageWindow, TeamsApi } from '../graph/teams-api.js';

/** Where reading stopped inside a chat: the oldest time returned, and what was returned at that time. */
export const PositionSchema = z.strictObject({
  before: z.iso.datetime({ offset: true }),
  seen: z.array(z.string()).max(1000),
});
export type Position = z.infer<typeof PositionSchema>;

export interface MessagePage {
  readonly messages: readonly Message[];
  /** Null when the window is read to its end. */
  readonly position: Position | null;
}

/**
 * Reads the next page of a chat, newest first, without keeping Graph's own
 * page link: a filter on time works from any process at any later moment.
 * Messages that share the boundary time are remembered by id, so none is
 * lost or returned twice.
 */
export async function readPage(
  api: TeamsApi,
  chatId: string,
  window: MessageWindow,
  position: Position | null,
): Promise<MessagePage> {
  const effective = position ? { ...window, before: shiftMilliseconds(position.before, 1) } : window;
  const seen = new Set(position?.seen);
  let next: string | undefined;
  for (;;) {
    const page = await api.listMessages(chatId, effective, next);
    const fresh = page.items.filter((message) => !seen.has(message.id));
    if (page.next === null) return { messages: fresh, position: null };
    if (fresh.length > 0) return { messages: fresh, position: stopAfter(fresh, window.field, position) };
    next = page.next;
  }
}

/** The position behind the last of these messages, which are newest first and not empty. */
export function stopAfter(
  messages: readonly Message[],
  field: MessageWindow['field'],
  previous: Position | null,
): Position | null {
  const last = messages.at(-1);
  if (!last) return previous;
  const before = timeOf(last, field);
  const isSameMoment = (time: string): boolean => Date.parse(time) === Date.parse(before);
  const seen = messages.filter((message) => isSameMoment(timeOf(message, field))).map((message) => message.id);
  return { before, seen: previous && isSameMoment(previous.before) ? [...previous.seen, ...seen] : seen };
}

export function timeOf(message: Message, field: MessageWindow['field']): string {
  if (field === 'createdDateTime') return message.createdDateTime;
  return message.lastModifiedDateTime ?? message.createdDateTime;
}

export function shiftMilliseconds(time: string, by: number): string {
  return new Date(Date.parse(time) + by).toISOString();
}
