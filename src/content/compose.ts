// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { InvalidInputError, TeamsMcpError } from '../errors/index.js';
import type { OutgoingMention, OutgoingMessage } from '../graph/teams-api.js';
import { escapeHtml } from './html.js';

const MAX_MESSAGE = 4000;

/** `@{anna@example.com}` or `@{contoso/person/...}` */
const MENTION = /@\{([^{}\n]{1,300})\}/g;

export interface MentionTarget {
  readonly id: string;
  readonly name: string;
}

/** What the text mentions, each only once, in the order of the text. */
export function mentionReferences(text: string): string[] {
  return [...new Set([...text.matchAll(MENTION)].map((match) => (match[1] ?? '').trim()))];
}

export function requireSendableText(text: string): void {
  if (text.trim() === '') throw new InvalidInputError('The message is empty.');
  if (text.length > MAX_MESSAGE) {
    throw new InvalidInputError(`The message has ${text.length} characters; at most ${MAX_MESSAGE} are sent.`);
  }
  // Anything that looks like a mention but is not one would arrive as odd text.
  if (text.replace(MENTION, '').includes('@{')) {
    throw new InvalidInputError('A mention is written as @{e-mail address or person id}; one of them is not closed.');
  }
}

/** Plain text to a Teams message: everything is escaped, only line breaks and mentions become markup. */
export function composeMessage(text: string, targets: ReadonlyMap<string, MentionTarget>): OutgoingMessage {
  const mentions: OutgoingMention[] = [];
  let content = '';
  let position = 0;
  for (const match of text.matchAll(MENTION)) {
    const target = targets.get((match[1] ?? '').trim());
    if (!target) throw new TeamsMcpError('MENTION_UNRESOLVED', 'A mentioned person was not found. Nothing was sent.');
    content += plainToHtml(text.slice(position, match.index));
    content += `<at id="${mentions.length}">${escapeHtml(target.name)}</at>`;
    mentions.push({
      id: mentions.length,
      mentionText: target.name,
      mentioned: { user: { id: target.id, displayName: target.name, userIdentityType: 'aadUser' } },
    });
    position = match.index + match[0].length;
  }
  content += plainToHtml(text.slice(position));
  return { body: { contentType: 'html', content }, ...(mentions.length > 0 ? { mentions } : {}) };
}

function plainToHtml(text: string): string {
  return escapeHtml(text).replace(/\r\n?|\n/g, '<br>');
}
