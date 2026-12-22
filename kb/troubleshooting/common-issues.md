---
title: "Common Issues"
category: troubleshooting
service: teams-mcp
tags: [sign-in, consent, throttling, polling, errors]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-22"
description: "What to do when signing in, reading, sending or connecting a client does not work."
---

# Common issues

Start with `teams-mcp doctor`. It names what is missing and who can fix it.

## Sign-in

**The page says that an administrator must approve.** Your organization does not let users approve the
permission. Follow [An administrator must approve](../howto/administrator-approval.md).

**`SIGN_IN_FAILED`: the redirect address is missing.** Add `http://localhost` under *Mobile and desktop
applications*, not under *Web* or *Single-page application*
([step 2](../howto/register-in-entra.md#2-allow-the-browser-sign-in)).

**`SIGN_IN_FAILED`: not a public client.** Device code needs **Allow public client flows** = **Yes**
([step 3](../howto/register-in-entra.md#3-allow-device-code-optional)).

**`SIGN_IN_BLOCKED`.** A policy of the organization refused the sign-in. With `--device-code` try the
browser sign-in: many organizations block only device codes. Otherwise ask the administrator.

**`WRONG_ACCOUNT`.** The browser used an account of another organization, or not the one this profile
signed in with before. To change the account run `teams-mcp logout --profile <name>`, then `login`.

**`SIGN_IN_EXPIRED` again and again.** The organization limits how long a sign-in lasts, or the password
was changed. Run `teams-mcp login`. The running server notices it by itself.

**The browser is on another machine** (SSH, container). The sign-in page returns to `localhost` of the
machine where `teams-mcp login` runs. Sign in where the browser is, or use `--device-code`.

## Reading

**A chat is missing in `get_changes`.** Look at `idle_chats_left_out`: chats without a message in 30 days
are not watched. Raise `watch_days` in `config.json`, or name the chats with `profile allow-chat`.

**`POLLING_LIMIT`.** A timer asked more than once a day. Microsoft does not allow more
([Tools, Polling](../reference/api.md#get_changes)). Let a person ask, or wait until `next_run_at`.

**`THROTTLED`.** Microsoft asked to slow down for longer than 30 seconds. Repeat after
`retry_after_seconds`. Other programs with the same registration share the limit.

**`search_messages` finds nothing.** Guests cannot search messages. New messages can take a while to appear.

**`RELAY_...` errors, or no live messages.** `teams-mcp doctor` names the reason:
[Run a relay, When nothing arrives](../howto/run-a-relay.md#when-nothing-arrives).

## Sending

**`SEND_OUTCOME_UNKNOWN`.** The connection broke while a message was on its way. Repeat with the same key:
if the message is in the chat, the answer is `already_sent`. If it surely is not there, send it with a new
key.

**`MENTION_UNRESOLVED`.** Take the address from the members in the answer of a `dry_run`.

## Client

**The client shows no tools.** Run `teams-mcp serve` in a terminal: it must start and wait silently. If the
command is not found, use the `npx` form from [Set up teams-mcp](../howto/setup.md#4-connect-an-mcp-client).

**`CONFIG_INVALID`.** The message names the field. [Configuration](../reference/configuration.md) lists all.

**`STATE_CORRUPT`.** Delete `~/.softspark/teams-mcp/state/polls/<profile>.json`.
