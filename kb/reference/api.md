---
title: "Tools"
category: reference
service: teams-mcp
tags: [api, tools, mcp, errors, get-changes, idempotency]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2027-01-01"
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
| `list_profiles` | None. Extra fields return `INVALID_INPUT` | Profiles, account, language, state of each feature with `missing_permissions` and `approved_by` or `problem_code`, `approval_url`, `limited_to_chats`, `left_out_chats`, `live_messages` (`off`, `not_started`, `live`, `interrupted`) |
| `list_chats` | `limit` (20, max 50), `unread_only`, `cursor` | Chats, latest first: name, type, members, `unread`, `last_message`, `web_url`. Up to 25 members per chat; `members_may_be_incomplete` says so |
| `read_chat` | `chat_id`, `limit` (20, max 50), `cursor` | Messages, newest first |
| `read_picture` | `chat_id`, `message_id`, `picture_id` | [One picture](#pictures) |
| `search_messages` | `query`, `limit` (15, max 25), `cursor` | Matches with an excerpt and `web_url`. `left_out` counts hits in chats the profile does not read. Not for guests |
| `find_person` | `query`, `limit` (10, max 25) | People by the beginning of the name, or by the exact address |
| `list_channels` | `team_id` | Teams, or the channels of one team. Feature `channels` |
| `read_channel` | `channel_id`, `limit` (20, max 50), `cursor` | Messages with replies. Feature `channels` |
| `read_channel_picture` | `channel_id`, `message_id`, `thread_id` for a reply, `picture_id` | [One picture](#pictures). Feature `channels` |

A message has `message_id`, `kind` (`message`, `system`, `deleted`), `sent_at`, `version`, `from`, `text`
as markdown, and when present:

| Field | |
|---|---|
| `edited_at`, `deleted_at`, `subject`, `importance`, `mentions`, `quotes` | |
| `reactions[]` | `reaction` (the character, an older name such as `heart`, or `custom`), `name`, `count`, `people[]` with `person_id`, `name` when Microsoft gives it, `is_me`. For a chat Microsoft's examples have ids without names: match them with the members |
| `pictures[]` | One for each picture shown as `[image]` in `text`, in the same order. `name`, and `picture_id` when the picture was pasted into Teams. In a text marked `text_shortened` the pictures of the missing part are not listed; `web_url` leads to them. A person can also type the word `[image]`, so do not count on it alone |
| `attachments[]` | `name`, `type`, and `link` when it is an `https` address. The file itself is not read |
| `web_url` | Opens the message in Teams |

A text over 8000 characters is cut and marked `text_shortened`.

A page can hold fewer items than `limit`. Only `next_cursor: null` means the end.

### Pictures

The answer has two parts: the JSON document with `mime_type`, `size_bytes` and a notice, and an MCP `image`
content with the bytes in base64. The type is read from the content: PNG, JPEG, GIF or WebP. Anything else is
`PICTURE_NOT_SUPPORTED`, more than 10 MB (10,485,760 bytes) is `PICTURE_TOO_LARGE` with `max_bytes`. Each call
fetches the picture from Microsoft again; nothing is stored.

## get_changes

| Parameter | |
|---|---|
| `trigger` | Required. `user`: a person asked just now. `schedule`: a timer, loop or background job |
| `mark` | `next_mark` of the last processed answer |
| `since` | Start of the first read, ISO 8601. Not together with `mark` |
| `limit` | Stop after about this many messages (100, max 200) |

Without `mark` and `since` the call returns only a mark for "from now on".
Pass the mark unchanged. A malformed or overlong pending chat id returns `INVALID_INPUT` before any chat is read.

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
`next_run_at` and `retry_after_seconds`. A run that broke off may be repeated from the same mark three times within an hour, and an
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
| `refused_notifications` | Notifications that do not name their chat in the documented form, were not encrypted for this profile or were changed on the way. The first ones are not even decrypted. None are shown; the period is read from Microsoft instead |

- `trigger: "schedule"` is accepted at any time. Only catching up after a gap keeps to once per day; until
  then the answer has the live messages and `waiting`.
- **Passing a mark acknowledges it**: the relay deletes what came before. Repeating the last mark is safe. An
  older one, or a second client with its own mark, counts as a gap. A mark ahead of the current relay head in the same
  epoch returns `INVALID_INPUT` without acknowledging any messages.
- Messages are in order within an answer. Over several answers a late one can come after a newer one; compare
  `version`. After a gap a message can come twice.
- A mark stays valid when a relay is added or removed.
- Messages of a left-out chat are dropped without being decrypted. The chat's name in the open part of the
  notification decides ([limit](../../SECURITY.md#chats-that-are-left-out)).

## Sending

| Tool | Parameters |
|---|---|
| `send_message` | `chat_id`, `text`, `reply_to`, `idempotency_key`, `dry_run`, `check_only`. Feature `send` |
| `send_channel_message` | `channel_id`, `text`, `reply_to`, `idempotency_key`, `dry_run`, `check_only`. Feature `channel_send` |

- `text` is plain, at most 4000 characters. `@{anna@contoso.example}` or `@{contoso/person/...}` mentions
  a person. In a chat it must be a member, otherwise nothing is sent. In a channel only an exact address
  works, and the feature `people` must be on.
- `reply_to` in a chat sends a quote, in a channel a reply in the thread.
- `dry_run` checks everything and shows the chat and its members without sending.
- `check_only`, with the arguments of an earlier call, says what became of it and never sends: `already_sent`,
  `not_sent` when the key was never used, or `SEND_OUTCOME_UNKNOWN`. Not together with `dry_run`. The record on
  disk answers first, so it works although the chat is gone or a mentioned person left. Only an attempt that
  was cut off is looked up in the chat. The answer has no `chat` and no `mentions`.
- `status` is `dry_run`, `sent`, `already_sent` or `not_sent`.

**One key, at most one message**, over restarts, processes and profiles. When an attempt was cut off, a
repeat with the same key looks for the message in the chat: found means `already_sent`, not found means
`SEND_OUTCOME_UNKNOWN`. It is never sent a second time. In channels there is no such look, because the
right to send there does not include the right to read. A key is free again only when Microsoft surely
refused the message.

**Every error of these two tools has `delivery`:**

| `delivery` | Means | Do |
|---|---|---|
| `not_sent` | Nothing left with this key | Solve the reason in `code`, then repeat with the same key. After `IDEMPOTENCY_CONFLICT` use a new one |
| `unknown` | An attempt with this key may have arrived, whatever `code` says about the last call | Call with `check_only`, or let a person look. Do not use a new key |

It comes from the record on disk. A repeat that fails because the network is gone therefore still says
`unknown` when the first attempt was cut off.

## For a program that is the client

**One process per profile, for as long as you like.** The server renews the sign-in by itself and keeps no
messages in memory. It ends when its standard input closes. One process can also serve all profiles; one each
keeps a failure apart. Processes share the limits of Microsoft but do not know of each other's requests, so do
not start two for the same profile.

**Four situations a program has to tell apart:**

| Situation | `code` | Details |
|---|---|---|
| Sign in again | `NOT_SIGNED_IN`, `SIGN_IN_EXPIRED` | |
| A permission is missing | `CONSENT_MISSING` | `missing_permissions`; `approved_by`: `administrator`, `usually_administrator` or `usually_user`. The page for the administrator is `approval_url` in `list_profiles` |
| No connection | `NO_CONNECTION`; `GRAPH_UNAVAILABLE` when Microsoft is reached but fails | Repeat with growing pauses |
| Limit reached | `THROTTLED`, `POLLING_LIMIT`, and `RELAY_UNAVAILABLE` of a busy relay | `retry_after_seconds` |

When a sign-in (`teams-mcp login`) ends with `CONSENT_MISSING`, `missing_permissions` lists all it asked for:
Microsoft does not say which of them is not approved. `list_profiles` names them one by one once somebody is
signed in.

"Usually", because each organization decides who may approve. Codes and fields are stable within a major
version, the text in `message` is not.

**No answer is an unknown answer.** When the client gives up waiting for a sending tool, or the process ends
during one, treat it like `delivery: "unknown"`: start again and call with `check_only`. Write the key down
before the first call.

### Signing in from a program

`teams-mcp login --profile <name> --paste --json` prints one JSON object per line and reads pasted addresses,
one per line, from standard input.

| `event` | Fields | |
|---|---|---|
| `open` | `profile`, `url`, `expires_at`, `permissions` | Show `url` to the user. The browser ends on an `http://localhost:` address; write it to standard input at once |
| `refused` | `code`, `message`, `attempts_left` | Not the right address; nothing was sent. Ask for it again |
| `signed_in` | `profile`, `account` | The end, exit code 0 |
| `failed` | `code`, `message`, details | The end, exit code 1. Start a new one for another attempt |

A running server uses the new sign-in with its next call. The pasted address holds a one-time code: do not log
it, store it or pass it as a command line argument. Close standard input to give up.

## Errors

An error is `{"error": {"code", "message", ...}}` with `isError`. It never contains a text, a name or an
address from Teams. Sign-in and Graph errors omit `aadsts` and `graph_code`. Use `code` to handle failures.

| Code | Meaning |
|---|---|
| `INVALID_INPUT` | Wrong arguments. No message was sent |
| `CONFIG_NOT_FOUND`, `CONFIG_INVALID` | No profile yet, or `config.json` is damaged |
| `PROFILE_REQUIRED`, `PROFILE_NOT_FOUND`, `PROFILE_MISMATCH` | No profile named, unknown one, or an id of another one |
| `FEATURE_DISABLED`, `CHAT_NOT_ALLOWED` | A limit set by the user |
| `NOT_SIGNED_IN`, `SIGN_IN_EXPIRED` | `teams-mcp login` is needed |
| `SIGN_IN_BLOCKED` | A policy of the organization |
| `SIGN_IN_FAILED` | Sign-in failed. Account and assignment errors from Microsoft get the same message as an unknown failure |
| `WRONG_ACCOUNT` | The completed sign-in does not match the local profile |
| `CONSENT_MISSING` | A permission is not approved: `missing_permissions`, `approved_by` |
| `ACCESS_DENIED`, `NOT_FOUND` | Microsoft refused this user, or there is no such thing |
| `THROTTLED` | Wait `retry_after_seconds` |
| `NO_CONNECTION` | Microsoft was not reached, or the connection broke |
| `GRAPH_UNAVAILABLE`, `GRAPH_REJECTED` | Microsoft failed to answer the request, or refused it |
| `PICTURE_TOO_LARGE`, `PICTURE_NOT_SUPPORTED` | Over 10 MB, or not PNG, JPEG, GIF or WebP |
| `POLLING_LIMIT` | A scheduled `get_changes` too early. Wait `retry_after_seconds` |
| `MENTION_UNRESOLVED` | A mentioned person was not found; nothing was sent |
| `IDEMPOTENCY_CONFLICT` | The key belongs to another message |
| `SEND_OUTCOME_UNKNOWN` | The message may have arrived; it is not sent again |
| `STATE_CORRUPT` | A record on disk cannot be read |
| `RELAY_NOT_CONFIGURED` | `watch` or `relay` without a relay |
| `RELAY_UNAVAILABLE` | The relay does not answer. Repeat with the same mark; it keeps what arrives |
| `RELAY_REJECTED` | Wrong address or key, or not a relay |
| `SUBSCRIPTION_CONFLICT`, `WATCH_BUSY` | Another computer, or another process, watches already |
| `INTERNAL_ERROR` | A bug in teams-mcp; please report it |
