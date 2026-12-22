// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import type { Profile } from '../config/schema.js';
import { CHAT_ID } from '../config/schema.js';
import { PICTURE_ID } from '../content/pictures.js';
import { InvalidInputError, TeamsMcpError } from '../errors/index.js';

/**
 * Ids handed to a client carry their profile and kind: `contoso/chat/19:...`.
 * Microsoft's own ids do not say which organization they come from, so an id
 * of one organization could otherwise be used in another by mistake.
 */
const GUID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
const CONVERSATION = CHAT_ID.source.slice(1, -1);

const PATTERNS = {
  chat: CHAT_ID,
  message: /^[0-9]{1,20}$/,
  /** Unique only together with its message. */
  picture: PICTURE_ID,
  person: new RegExp(`^${GUID}$`),
  team: new RegExp(`^${GUID}$`),
  channel: new RegExp(`^${GUID}/${CONVERSATION}$`),
} as const;

export type IdKind = keyof typeof PATTERNS;
type Named = Pick<Profile, 'name'>;

export function toHandle(profile: Named, kind: IdKind, id: string): string {
  return `${profile.name}/${kind}/${id}`;
}

/** Returns Microsoft's id, or refuses a handle of another profile or kind. */
export function fromHandle(profile: Named, kind: IdKind, handle: string): string {
  const [owner, actualKind, ...rest] = handle.split('/');
  if (actualKind === undefined || !Object.hasOwn(PATTERNS, actualKind)) {
    throw new InvalidInputError(`Not an id of this server. Pass a ${kind} id exactly as a teams-mcp tool returned it.`);
  }
  if (owner !== profile.name) {
    throw new TeamsMcpError(
      'PROFILE_MISMATCH',
      `This id belongs to another profile, not to "${profile.name}". Nothing was done.`,
      { profile: profile.name },
    );
  }
  const id = rest.join('/');
  if (actualKind !== kind || !PATTERNS[kind].test(id)) throw new InvalidInputError(`A ${kind} id is expected here.`);
  return id;
}

export function splitChannel(id: string): { teamId: string; channelId: string } {
  const slash = id.indexOf('/');
  return { teamId: id.slice(0, slash), channelId: id.slice(slash + 1) };
}

export function isAllowedChat(profile: Profile, chatId: string): boolean {
  if (isBlockedChat(profile, chatId)) return false;
  return profile.allowed_chats === undefined || profile.allowed_chats.includes(chatId);
}

/** Left out by the user. Compared without regard to case: rather one chat too many closed than one open. */
function isBlockedChat(profile: Profile, chatId: string): boolean {
  return profile.blocked_chats?.some((blocked) => blocked.toLowerCase() === chatId.toLowerCase()) ?? false;
}

export function requireAllowedChat(profile: Profile, chatId: string): void {
  if (isAllowedChat(profile, chatId)) return;
  throw new TeamsMcpError(
    'CHAT_NOT_ALLOWED',
    isBlockedChat(profile, chatId)
      ? `The user has left this chat out of profile "${profile.name}". It is neither read nor written.`
      : `Profile "${profile.name}" is limited to chosen chats, and this is not one of them.`,
    { profile: profile.name },
  );
}
