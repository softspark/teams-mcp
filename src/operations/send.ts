// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { requireFeature } from '../config/store.js';
import type { MentionTarget } from '../content/compose.js';
import { composeMessage, mentionReferences, requireSendableText } from '../content/compose.js';
import { plainText } from '../content/html.js';
import { cleanLabel } from '../content/sanitize.js';
import { TeamsMcpError } from '../errors/index.js';
import type { Member, Message } from '../graph/schemas.js';
import type { OutgoingMessage } from '../graph/teams-api.js';
import type { Attempt, DeliveryView } from './deliver.js';
import { deliverOnce, findDelivered, viewDelivery } from './deliver.js';
import { fromHandle, requireAllowedChat } from './ids.js';
import type { Session } from './session.js';
import type { ChatView } from './views.js';
import { viewChat } from './views.js';

export interface SendInput {
  readonly chat_id: string;
  readonly text: string;
  readonly reply_to?: string | undefined;
  readonly idempotency_key: string;
  readonly dry_run: boolean;
  readonly check_only: boolean;
}

export interface SendResult extends DeliveryView {
  /** Missing with `check_only`, which does not ask for the chat. */
  readonly recipients?: { readonly mentions: readonly string[]; readonly chat: ChatView };
}

/** The two clocks, ours and Microsoft's, may differ by this much. */
const CLOCK_TOLERANCE_MS = 5 * 60_000;

export async function sendMessage(session: Session, input: SendInput): Promise<SendResult> {
  const { profile, api } = session;
  const chatId = fromHandle(profile, 'chat', input.chat_id);
  const replyTo = input.reply_to === undefined ? undefined : fromHandle(profile, 'message', input.reply_to);
  const attempt = { key: input.idempotency_key, target: chatId, identity: [input.text, replyTo ?? ''] };
  if (input.check_only) return checkMessage(session, input.text, attempt);
  requireFeature(profile, 'send');
  requireAllowedChat(profile, chatId);
  requireSendableText(input.text);

  const [chat, members] = await Promise.all([api.getChat(chatId), api.listMembers(chatId)]);
  const targets = resolveMembers(session, mentionReferences(input.text), members);
  // Fails when the message is not in this chat, before anything is sent.
  if (replyTo !== undefined) await api.getMessage(chatId, replyTo);

  const message = composeMessage(input.text, targets);
  const recipients = { mentions: [...targets.values()].map((target) => target.name), chat: viewChat(session, chat, members) };
  if (input.dry_run) return { status: 'dry_run', recipients };

  const result = await deliverOnce(session, {
    ...attempt,
    send: () => api.sendToChat(chatId, message, replyTo),
    findSent: (startedAt, known) => findSent(session, chatId, message, { startedAt, known }),
  });
  return { ...viewDelivery(profile, result), recipients };
}

/**
 * The record comes first: a chat that is gone, or a member who left, must not
 * hide that the message was sent. Only an attempt that was cut off is looked
 * up in the chat, and only there the limits of the profile matter.
 */
async function checkMessage(session: Session, text: string, attempt: Attempt): Promise<SendResult> {
  const { profile, api } = session;
  const chatId = attempt.target;
  const result = await findDelivered(session, {
    ...attempt,
    findSent: async (startedAt, known) => {
      requireAllowedChat(profile, chatId);
      const targets = resolveMembers(session, mentionReferences(text), await api.listMembers(chatId));
      return findSent(session, chatId, composeMessage(text, targets), { startedAt, known });
    },
  });
  return viewDelivery(profile, result);
}

/** A mention must name exactly one member of the chat, by e-mail address or person id. */
function resolveMembers(session: Session, references: readonly string[], members: readonly Member[]): Map<string, MentionTarget> {
  const targets = new Map<string, MentionTarget>();
  for (const reference of references) {
    const isAddress = reference.includes('@') && !reference.includes('/');
    const personId = isAddress ? null : fromHandle(session.profile, 'person', reference);
    const matches = members.filter((member) =>
      isAddress ? member.email?.toLowerCase() === reference.toLowerCase() : member.userId === personId,
    );
    const [match] = matches;
    if (matches.length !== 1 || !match?.userId) {
      throw new TeamsMcpError(
        'MENTION_UNRESOLVED',
        'A mentioned person is not a member of this chat. Nothing was sent. The members are in the answer of a dry run without the mention.',
      );
    }
    targets.set(reference, { id: match.userId, name: cleanLabel(match.displayName) || 'unknown' });
  }
  return targets;
}

async function findSent(
  session: Session,
  chatId: string,
  sent: OutgoingMessage,
  attempt: { startedAt: Date; known: ReadonlySet<string> },
): Promise<Message | null> {
  const page = await session.api.listMessages(chatId, { field: 'createdDateTime' });
  const earliest = attempt.startedAt.getTime() - CLOCK_TOLERANCE_MS;
  const text = plainText(sent.body.content);
  const isMine = (message: Message): boolean =>
    message.from?.user?.id === session.identity.userId &&
    Date.parse(message.createdDateTime) >= earliest &&
    !attempt.known.has(message.id) &&
    plainText(message.body?.content ?? '') === text;
  return page.items.find(isMine) ?? null;
}
