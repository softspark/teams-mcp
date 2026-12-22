// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { z } from 'zod';

/** The parts of Graph's answers this package reads. Unknown fields are dropped. */

const optionalText = z.string().nullish();

const IdentitySchema = z.object({ id: optionalText, displayName: optionalText });

const FromSchema = z
  .object({ user: IdentitySchema.nullish(), application: IdentitySchema.nullish() })
  .nullish();

const BodySchema = z.object({ contentType: optionalText, content: optionalText });

const TimeSchema = z.iso.datetime({ offset: true });

const ReactionSchema = z.object({
  /** A character such as 👍, `custom`, or an older name such as `like`. */
  reactionType: optionalText,
  displayName: optionalText,
  user: z.object({ user: IdentitySchema.nullish() }).nullish(),
});

export const MessageSchema = z.object({
  id: z.string(),
  messageType: optionalText,
  createdDateTime: TimeSchema,
  lastModifiedDateTime: TimeSchema.nullish(),
  lastEditedDateTime: TimeSchema.nullish(),
  deletedDateTime: TimeSchema.nullish(),
  importance: optionalText,
  /** Set for channel messages; Microsoft's examples show null for chats. */
  webUrl: optionalText,
  subject: optionalText,
  from: FromSchema,
  body: BodySchema.nullish(),
  attachments: z
    .array(
      z.object({
        id: optionalText,
        contentType: optionalText,
        contentUrl: optionalText,
        name: optionalText,
        content: optionalText,
      }),
    )
    .nullish(),
  mentions: z
    .array(z.object({ mentionText: optionalText, mentioned: z.object({ user: IdentitySchema.nullish() }).nullish() }))
    .nullish(),
  reactions: z.array(ReactionSchema).nullish(),
});

export const ChannelMessageSchema = MessageSchema.extend({
  replies: z.array(MessageSchema).nullish(),
  'replies@odata.nextLink': optionalText,
});

export const MemberSchema = z.object({ userId: optionalText, displayName: optionalText, email: optionalText });

export const ChatSchema = z.object({
  id: z.string(),
  topic: optionalText,
  chatType: optionalText,
  webUrl: optionalText,
  viewpoint: z.object({ lastMessageReadDateTime: optionalText }).nullish(),
  lastMessagePreview: z
    .object({
      id: z.string(),
      createdDateTime: TimeSchema,
      isDeleted: z.boolean().nullish(),
      from: FromSchema,
      body: BodySchema.nullish(),
    })
    .nullish(),
  members: z.array(MemberSchema).nullish(),
});

export const PersonSchema = z.object({
  id: z.string(),
  displayName: optionalText,
  mail: optionalText,
  userPrincipalName: optionalText,
});

export const NamedSchema = z.object({ id: z.string(), displayName: optionalText, description: optionalText });

const SearchHitSchema = z.object({
  summary: optionalText,
  resource: z.object({
    id: z.string(),
    createdDateTime: optionalText,
    chatId: optionalText,
    from: z.object({ emailAddress: z.object({ name: optionalText, address: optionalText }).nullish() }).nullish(),
  }),
});

const HitsContainerSchema = z.object({
  moreResultsAvailable: z.boolean().nullish(),
  hits: z.array(SearchHitSchema).nullish(),
});

export const SearchSchema = z.object({
  value: z.array(z.object({ hitsContainers: z.array(HitsContainerSchema).nullish() })),
});

export type Message = z.infer<typeof MessageSchema>;
export type ChannelMessage = z.infer<typeof ChannelMessageSchema>;
export type Member = z.infer<typeof MemberSchema>;
export type Chat = z.infer<typeof ChatSchema>;
export type Person = z.infer<typeof PersonSchema>;
export type Named = z.infer<typeof NamedSchema>;
export type SearchHit = z.infer<typeof SearchHitSchema>;
