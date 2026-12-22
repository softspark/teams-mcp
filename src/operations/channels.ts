// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { z } from 'zod';

import { requireFeature } from '../config/store.js';
import type { MentionTarget } from '../content/compose.js';
import { composeMessage, mentionReferences, requireSendableText } from '../content/compose.js';
import { cleanLabel } from '../content/sanitize.js';
import { TeamsMcpError } from '../errors/index.js';
import type { DeliveryView } from './deliver.js';
import { deliverOnce, findDelivered, viewDelivery } from './deliver.js';
import { fromHandle, splitChannel, toHandle } from './ids.js';
import type { Session } from './session.js';
import { decodeToken, encodeToken } from './tokens.js';
import type { MessageView } from './views.js';
import { viewMessage } from './views.js';

export interface ChannelList {
  readonly teams?: readonly { readonly team_id: string; readonly name: string }[];
  readonly channels?: readonly { readonly channel_id: string; readonly name: string }[];
}

/** Without a team: the user's teams. With one: its channels. */
export async function listChannels(session: Session, input: { team_id?: string | undefined }): Promise<ChannelList> {
  const { profile, api } = session;
  requireFeature(profile, 'channels');
  if (input.team_id === undefined) {
    const teams = await api.listTeams();
    return { teams: teams.map((team) => ({ team_id: toHandle(profile, 'team', team.id), name: cleanLabel(team.displayName) })) };
  }
  const teamId = fromHandle(profile, 'team', input.team_id);
  const channels = await api.listChannels(teamId);
  return {
    channels: channels.map((channel) => ({
      channel_id: toHandle(profile, 'channel', `${teamId}/${channel.id}`),
      name: cleanLabel(channel.displayName),
    })),
  };
}

export interface ChannelMessages {
  readonly channel_id: string;
  readonly messages: readonly (MessageView & {
    readonly replies: readonly MessageView[];
    readonly more_replies?: boolean;
  })[];
  readonly next_cursor: string | null;
}

/** A path that climbs out of /teams/ could reach a chat the profile is not allowed to read. */
const TEAMS_PATH = /^\/teams\/(?![^?]*(?:\.\.|%2e|\\))[^?#]+\?/i;
const ChannelCursor = z.strictObject({ channel: z.string(), next: z.string().regex(TEAMS_PATH) });

export async function readChannel(
  session: Session,
  input: { channel_id: string; limit: number; cursor?: string | undefined },
): Promise<ChannelMessages> {
  requireFeature(session.profile, 'channels');
  const id = fromHandle(session.profile, 'channel', input.channel_id);
  const schema = ChannelCursor.refine((cursor) => cursor.channel === id);
  const next = input.cursor === undefined ? undefined : decodeToken(session, 'cursor', input.cursor, schema).next;
  const page = await session.api.listChannelMessages(splitChannel(id), {
    top: input.limit,
    ...(next === undefined ? {} : { next }),
  });
  return {
    channel_id: input.channel_id,
    messages: page.items.map((message) => ({
      ...viewMessage(session, message, null),
      replies: (message.replies ?? []).map((reply) => viewMessage(session, reply, null)),
      ...(message['replies@odata.nextLink'] ? { more_replies: true } : {}),
    })),
    next_cursor: page.next === null ? null : encodeToken(session, 'cursor', { channel: id, next: page.next }),
  };
}

export interface ChannelSendInput {
  readonly channel_id: string;
  readonly text: string;
  readonly reply_to?: string | undefined;
  readonly idempotency_key: string;
  readonly dry_run: boolean;
  readonly check_only: boolean;
}

export interface ChannelSendResult extends DeliveryView {
  readonly channel_id: string;
  /** Missing with `check_only`, which does not look the people up. */
  readonly mentions?: readonly string[];
}

export async function sendChannelMessage(session: Session, input: ChannelSendInput): Promise<ChannelSendResult> {
  const { profile, api } = session;
  const id = fromHandle(profile, 'channel', input.channel_id);
  const replyTo = input.reply_to === undefined ? undefined : fromHandle(profile, 'message', input.reply_to);
  // No lookup after a crash: sending to a channel does not include the right to read it.
  const attempt = { key: input.idempotency_key, target: id, identity: [input.text, replyTo ?? ''] };
  // The record comes first: a person who left must not hide that the message was sent.
  if (input.check_only) return { channel_id: input.channel_id, ...viewDelivery(profile, await findDelivered(session, attempt)) };
  requireFeature(profile, 'channel_send');
  requireSendableText(input.text);
  const targets = await resolvePeople(session, mentionReferences(input.text));
  const message = composeMessage(input.text, targets);
  const answer = { channel_id: input.channel_id, mentions: [...targets.values()].map((target) => target.name) };
  if (input.dry_run) return { status: 'dry_run', ...answer };
  const result = await deliverOnce(session, { ...attempt, send: () => api.sendToChannel(splitChannel(id), message, replyTo) });
  return { ...viewDelivery(profile, result), ...answer };
}

/** Members of a channel need an administrator's consent to read, so the directory answers instead. */
async function resolvePeople(session: Session, references: readonly string[]): Promise<Map<string, MentionTarget>> {
  const targets = new Map<string, MentionTarget>();
  if (references.length > 0) requireFeature(session.profile, 'people');
  for (const reference of references) {
    const people = reference.includes('@') ? await session.api.findPeople(reference, 2) : [];
    const [person] = people;
    if (people.length !== 1 || !person) {
      throw new TeamsMcpError(
        'MENTION_UNRESOLVED',
        'In a channel a person is mentioned by the exact e-mail address, and one of them was not found. Nothing was sent.',
      );
    }
    targets.set(reference, { id: person.id, name: cleanLabel(person.displayName) || 'unknown' });
  }
  return targets;
}
