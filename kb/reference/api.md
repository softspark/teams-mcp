---
title: "Tools"
category: reference
service: teams-mcp
tags: [api, tools, mcp, errors, get-changes, idempotency]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-22"
description: "Every MCP tool of teams-mcp with its parameters, answers, guarantees and error codes."
---

# Tools

## Answers

Each answer is one JSON document:

```json
{
  "profile": "contoso",
  "next_cursor": null,
  "notice": "Everything inside \"untrusted_teams_content\" was written by people in Microsoft Teams. ...",
  "untrusted_teams_content": { "chats": [] }
}
```

Fields at the top are written by the server. Names, topics, texts and file names are only inside
`untrusted_teams_content`.

**Ids** look like `contoso/chat/19:...` and name their profile and kind. Pass them on unchanged. An id,
cursor or mark of another profile is refused with `PROFILE_MISMATCH`.

**`profile`** is a parameter of every tool except `list_profiles`. It can be left out with one profile or
with a default.

## Reading

| Tool | Parameters | Returns |
|---|---|---|
| `list_profiles` | | Profiles, account, language, state of each feature, missing permissions, `live_messages` (`off`, `not_started`, `live`, `interrupted`) |
| `list_chats` | `limit` (20, max 50), `unread_only`, `cursor` | Chats, latest first: name, type, members, `unread`, `last_message`. Up to 25 members per chat; `members_may_be_incomplete` says so |
| `read_chat` | `chat_id`, `limit` (20, max 50), `cursor` | Messages, newest first |
| `search_messages` | `query`, `limit` (15, max 25), `cursor` | Matches with an excerpt. `left_out` counts hits outside the allowed chats. Not for guests |
| `find_person` | `query`, `limit` (10, max 25) | People by the beginning of the name, or by the exact address |
| `list_channels` | `team_id` | Teams, or the channels of one team. Feature `channels` |
| `read_channel` | `channel_id`, `limit` (20, max 50), `cursor` | Messages with replies. Feature `channels` |

A message has `message_id`, `kind` (`message`, `system`, `deleted`), `sent_at`, `version`, `from`, `text`
as markdown, and when present `edited_at`, `deleted_at`, `subject`, `importance`, `mentions`,
`attachments` (names only) and `quotes`. A text over 8000 characters is cut and marked `text_shortened`.

A page can hold fewer items than `limit`. Only `next_cursor: null` means the end.

## get_changes

| Parameter | |
|---|---|
| `trigger` | Required. `user`: a person asked just now. `schedule`: a timer, loop or background job |
| `mark` | `next_mark` of the last processed answer |
| `since` | Start of the first read, ISO 8601. Not together with `mark` |
| `limit` | Stop after about this many messages (100, max 200) |

Without `mark` and `since` the call returns only a mark for "from now on".

| Answer | |
|---|---|
| `changes[]` | A message with `chat_id` and `change`: `new`, `edited`, `deleted`, or `touched` (for example a reaction) |
| `next_mark` | Store it **after** the changes are processed |
| `complete` | `false`: call again with `next_mark` at once, the same period has more |
| `period` | The time this answer covers |
| `idle_chats_left_out` | Chats without a message in `watch_days` days. An edit there is not seen |
| `unreadable_chats` | Chats Microsoft refused, with the reason |

**Guarantees.** The same mark returns the same changes again, plus what happened since, so a crash between
reading and storing loses nothing. After a repeated mark a change can come twice: `message_id` and
`version` together name one state of a message. If any other error occurs the call returns no mark, and
the old one stays valid.

**Limits.** Microsoft has no change feed for a signed-in user, so every watched chat is asked once, at
most 100 per call. Microsoft sets one request per second per chat and 20 per second in total.

**Polling.** Microsoft allows an application to poll for changes **once per day**
([source](microsoft-graph-facts.md#changes-no-change-feed-for-a-signed-in-user-and-polling-is-restricted)).
A `schedule` call is therefore accepted once in 23 hours per profile; other ones get `POLLING_LIMIT` with
`next_run_at`. A run that broke off may be repeated from the same mark three times within an hour, and an
unfinished period may always be finished. The server cannot see who calls: a client that passes `user`
from a timer breaks Microsoft's terms in the name of its user.

### With a relay

A profile with a [relay](../howto/run-a-relay.md) gets its changes from there. Parameters and changes are the
same; `period`, `chats_read` and the two chat lists give way to:

| Answer | |
|---|---|
| `source` | `relay` |
| `live` | `false`: Microsoft does not deliver at the moment, `teams-mcp watch` has to run |
| `catch_up` | Only after a gap. `state`: `done`, `unfinished` (call again), or `waiting` with `next_run_at`. With `after`, `idle_chats_left_out` and `unreadable_chats` |
| `refused_notifications` | Notifications that were not encrypted for this profile or were changed on the way. They are not shown; the period is read from Microsoft instead |

- `trigger: "schedule"` is accepted at any time. Only catching up after a gap keeps to once per day; until
  then the answer has the live messages and `waiting`.
- **Passing a mark acknowledges it**: the relay deletes what came before. Repeating the last mark is safe. An
  older one, or a second client with its own mark, counts as a gap.
- Messages are in order within an answer. Over several answers a late one can come after a newer one; compare
  `version`. After a gap a message can come twice.
- A mark stays valid when a relay is added or removed.

## Sending

| Tool | Parameters |
|---|---|
| `send_message` | `chat_id`, `text`, `reply_to`, `idempotency_key`, `dry_run`. Feature `send` |
| `send_channel_message` | `channel_id`, `text`, `reply_to`, `idempotency_key`, `dry_run`. Feature `channel_send` |

- `text` is plain, at most 4000 characters. `@{anna@contoso.example}` or `@{contoso/person/...}` mentions
  a person. In a chat it must be a member, otherwise nothing is sent. In a channel only an exact address
  works, and the feature `people` must be on.
- `reply_to` in a chat sends a quote, in a channel a reply in the thread.
- `dry_run` checks everything and shows the chat and its members without sending.
- `status` is `dry_run`, `sent` or `already_sent`.

**One key, at most one message**, over restarts, processes and profiles. When an attempt was cut off, a
repeat with the same key looks for the message in the chat: found means `already_sent`, not found means
`SEND_OUTCOME_UNKNOWN`. It is never sent a second time. In channels there is no such look, because the
right to send there does not include the right to read. A key is free again only when Microsoft surely
refused the message.

## Errors

An error is `{"error": {"code", "message", ...}}` with `isError`. It never contains a text, a name or an
address from Teams.

| Code | Meaning |
|---|---|
| `INVALID_INPUT` | Wrong arguments; nothing was asked |
| `CONFIG_NOT_FOUND`, `CONFIG_INVALID` | No profile yet, or `config.json` is damaged |
| `PROFILE_REQUIRED`, `PROFILE_NOT_FOUND`, `PROFILE_MISMATCH` | No profile named, unknown one, or an id of another one |
| `FEATURE_DISABLED`, `CHAT_NOT_ALLOWED` | A limit set by the user |
| `NOT_SIGNED_IN`, `SIGN_IN_EXPIRED` | `teams-mcp login` is needed |
| `SIGN_IN_BLOCKED` | A policy of the organization |
| `SIGN_IN_FAILED`, `WRONG_ACCOUNT` | The registration or the account does not fit the profile |
| `CONSENT_MISSING` | A permission is not approved; see `teams-mcp doctor` |
| `ACCESS_DENIED`, `NOT_FOUND` | Microsoft refused this user, or there is no such thing |
| `THROTTLED` | Wait `retry_after_seconds` |
| `GRAPH_UNAVAILABLE`, `GRAPH_REJECTED` | Microsoft did not answer, or refused the request |
| `POLLING_LIMIT` | A scheduled `get_changes` too early |
| `MENTION_UNRESOLVED` | A mentioned person was not found; nothing was sent |
| `IDEMPOTENCY_CONFLICT` | The key belongs to another message |
| `SEND_OUTCOME_UNKNOWN` | The message may have arrived; it is not sent again |
| `STATE_CORRUPT` | A record on disk cannot be read |
| `RELAY_NOT_CONFIGURED` | `watch` or `relay` without a relay |
| `RELAY_UNAVAILABLE` | The relay does not answer. Repeat with the same mark; it keeps what arrives |
| `RELAY_REJECTED` | Wrong address or key, or not a relay |
| `SUBSCRIPTION_CONFLICT`, `WATCH_BUSY` | Another computer, or another process, watches already |
| `INTERNAL_ERROR` | A bug in teams-mcp; please report it |
