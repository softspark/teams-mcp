// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { requireFeature } from '../config/store.js';
import type { PictureType } from '../content/pictures.js';
import { pictureType } from '../content/pictures.js';
import { TeamsMcpError } from '../errors/index.js';
import type { MessagePlace } from '../graph/teams-api.js';
import { fromHandle, requireAllowedChat, splitChannel } from './ids.js';
import type { Session } from './session.js';

/** Enough for a screenshot of a large display. Everything is held in memory and grows by a third on the way to the client. */
const MAX_PICTURE_BYTES = 10 * 1024 * 1024;

export interface FetchedPicture {
  readonly type: PictureType;
  readonly bytes: Buffer;
}

/** One picture that was pasted into a message of a chat. */
export async function readPicture(
  session: Session,
  input: { chat_id: string; message_id: string; picture_id: string },
): Promise<FetchedPicture> {
  const { profile } = session;
  const chatId = fromHandle(profile, 'chat', input.chat_id);
  requireAllowedChat(profile, chatId);
  return fetchPicture(session, { chatId, messageId: fromHandle(profile, 'message', input.message_id) }, input.picture_id);
}

export async function readChannelPicture(
  session: Session,
  input: { channel_id: string; message_id: string; thread_id?: string | undefined; picture_id: string },
): Promise<FetchedPicture> {
  const { profile } = session;
  requireFeature(profile, 'channels');
  const place = {
    ...splitChannel(fromHandle(profile, 'channel', input.channel_id)),
    messageId: fromHandle(profile, 'message', input.message_id),
    threadId: input.thread_id === undefined ? undefined : fromHandle(profile, 'message', input.thread_id),
  };
  return fetchPicture(session, place, input.picture_id);
}

async function fetchPicture(session: Session, place: MessagePlace, handle: string): Promise<FetchedPicture> {
  const bytes = await session.api.getPicture(place, fromHandle(session.profile, 'picture', handle), MAX_PICTURE_BYTES);
  const type = pictureType(bytes);
  if (type === null) {
    throw new TeamsMcpError('PICTURE_NOT_SUPPORTED', 'This is not a PNG, JPEG, GIF or WebP picture, so it is not passed on. Open it in Teams.');
  }
  return { type, bytes };
}
