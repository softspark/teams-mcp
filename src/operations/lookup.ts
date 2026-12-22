// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { z } from 'zod';

import { CHAT_ID } from '../config/schema.js';
import { requireFeature } from '../config/store.js';
import { plainText } from '../content/html.js';
import { messageLink } from '../content/links.js';
import { cleanLabel } from '../content/sanitize.js';
import { InvalidInputError } from '../errors/index.js';
import type { SearchHit } from '../graph/schemas.js';
import { isAllowedChat, toHandle } from './ids.js';
import type { Session } from './session.js';
import { decodeToken, encodeToken } from './tokens.js';

export interface FoundMessage {
  readonly chat_id: string;
  readonly message_id: string;
  readonly sent_at: string | null;
  readonly from: { readonly name: string; readonly email?: string };
  readonly excerpt: string;
  readonly web_url?: string;
}

export interface SearchResult {
  readonly messages: readonly FoundMessage[];
  /** Hits outside chats, or in chats the profile may not use. */
  readonly left_out: number;
  readonly next_cursor: string | null;
}

const SearchCursor = z.strictObject({ query: z.string(), from: z.number().int().min(1).max(100_000) });

export async function searchMessages(
  session: Session,
  input: { query: string; limit: number; cursor?: string | undefined },
): Promise<SearchResult> {
  const schema = SearchCursor.refine((cursor) => cursor.query === input.query);
  const from = input.cursor === undefined ? 0 : decodeToken(session, 'cursor', input.cursor, schema).from;
  const { hits, more } = await session.api.search(input.query, from, input.limit);
  const messages = hits.flatMap((hit) => viewHit(session, hit));
  return {
    messages,
    left_out: hits.length - messages.length,
    next_cursor: more ? encodeToken(session, 'cursor', { query: input.query, from: from + input.limit }) : null,
  };
}

function viewHit(session: Session, hit: SearchHit): FoundMessage[] {
  const { id, chatId, createdDateTime, from } = hit.resource;
  if (!chatId || !CHAT_ID.test(chatId) || !isAllowedChat(session.profile, chatId)) return [];
  const sender = from?.emailAddress;
  const link = messageLink(null, chatId, id);
  return [
    {
      chat_id: toHandle(session.profile, 'chat', chatId),
      message_id: toHandle(session.profile, 'message', id),
      sent_at: createdDateTime ?? null,
      from: { name: cleanLabel(sender?.name) || 'unknown', ...(sender?.address ? { email: cleanLabel(sender.address) } : {}) },
      excerpt: cleanLabel(plainText(hit.summary ?? '')),
      ...(link ? { web_url: link } : {}),
    },
  ];
}

export interface FoundPerson {
  readonly person_id: string;
  readonly name: string;
  readonly email?: string;
}

export async function findPerson(session: Session, input: { query: string; limit: number }): Promise<readonly FoundPerson[]> {
  requireFeature(session.profile, 'people');
  const query = input.query.trim();
  if (query.length < 2) throw new InvalidInputError('Search with at least two characters.');
  const people = await session.api.findPeople(query, input.limit);
  return people.map((person) => {
    const email = cleanLabel(person.mail ?? person.userPrincipalName);
    return {
      person_id: toHandle(session.profile, 'person', person.id),
      name: cleanLabel(person.displayName) || 'unknown',
      ...(email ? { email } : {}),
    };
  });
}
