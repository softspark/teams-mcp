// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

const MAX_LINK = 4000;
const TEAMS = 'https://teams.microsoft.com';

/** An https address, or nothing. */
export function httpsLink(address: string | null | undefined): string | null {
  if (!address || address.length > MAX_LINK || !URL.canParse(address)) return null;
  const url = new URL(address);
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
}

/** Opens a chat in Teams. Microsoft's own link is taken as it is; without one the documented form is built. */
export function chatLink(webUrl: string | null | undefined, chatId: string): string {
  return teamsLink(webUrl) ?? `${TEAMS}/l/chat/${encodeURIComponent(chatId)}/conversations`;
}

/** Opens a message in Teams. Graph gives a link for channels only, so for a chat the documented form is built. */
export function messageLink(webUrl: string | null | undefined, chatId: string | null, messageId: string): string | null {
  const given = teamsLink(webUrl);
  if (given !== null || chatId === null) return given;
  const context = encodeURIComponent(JSON.stringify({ contextType: 'chat' }));
  return `${TEAMS}/l/message/${encodeURIComponent(chatId)}/${encodeURIComponent(messageId)}?context=${context}`;
}

function teamsLink(address: string | null | undefined): string | null {
  const link = httpsLink(address);
  return link?.startsWith(`${TEAMS}/`) ? link : null;
}
