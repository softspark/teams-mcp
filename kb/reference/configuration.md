---
title: "Configuration"
category: reference
service: teams-mcp
tags: [configuration, profiles, features, files]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-22"
description: "Every file and setting of teams-mcp under ~/.softspark/teams-mcp/."
---

# Configuration

Everything is under `~/.softspark/teams-mcp/`. There are no environment variables
(the [relay](relay.md#settings) has its own).

| Path | Holds | If you delete it |
|---|---|---|
| `config.json` | Profiles and settings | You add the profiles again |
| `tokens/<profile>.json` | Sign-in of one profile. **Treat it like a password** | You sign in again |
| `state/sent/<hash>.json` | One record per idempotency key | An old key could send again |
| `state/polls/<profile>.json` | Last scheduled run of `get_changes` | The daily limit starts anew |
| `relay/<profile>.json` | Key of the mailbox, client state, certificates with private keys. **Treat it like a password** | `teams-mcp relay remove`, then `relay set` |
| `state/watch/<profile>.json`, `.lock` | Subscription and time without a gap; the running watcher | `watch` makes a new subscription, one catch-up |

Files are created with mode 0600, directories with 0700. A running server reads changes at once.

## config.json

Written by the CLI. [`config.example.json`](../../config.example.json) shows the form. Unknown fields are
refused.

| Field | Meaning | Default |
|---|---|---|
| `default_profile` | Profile of calls that name none | none: with several profiles such a call is refused |
| `profiles.<name>` | 1 to 32 lower-case letters, digits, dashes | |
| `tenant_id` | Directory (tenant) ID. A GUID; `common` or a domain is refused | |
| `client_id` | Application (client) ID | |
| `account` | Account that signed in. Written by `login`, removed by `logout` | none |
| `language` | Language to write in, such as `en` or `pl`. Shown to the client | `en` |
| `features` | `send`, `people`, `channels`, `channel_send` | on, on, off, off |
| `allowed_chats` | When present, only these chats can be listed, read, searched, watched and written to. Channels are not covered | all chats |
| `blocked_chats` | These chats are never listed, read, searched, watched or written to. Wins over `allowed_chats`. Channels are not covered | none |
| `watch_days` | `get_changes` leaves out chats without a message in this many days (1 to 365). Has no effect with `allowed_chats` | 30 |
| `relay` | `url` and `mailbox` of the [relay](relay.md). Written by `relay set` | none: no live messages |

## Commands

| Command | Does |
|---|---|
| `teams-mcp`, `teams-mcp serve` | Start the MCP server on stdin and stdout |
| `teams-mcp login [-p <profile>]` | Sign in with the browser of this machine |
| `teams-mcp login [-p <profile>] --paste [--json]` | Sign in with a browser on any machine and paste the address it ends on. `--json`: [for a program](api.md#signing-in-from-a-program) |
| `teams-mcp login [-p <profile>] --device-code` | Sign in with a code on another device; many organizations block this |
| `teams-mcp logout [-p <profile>]` | Delete the sign-in on this machine |
| `teams-mcp doctor [-p <profile>]` | Check sign-in and permissions; exit code 1 when something is missing |
| `teams-mcp consent-url [-p <profile>]` | Print the approval page for an administrator |
| `teams-mcp profile add <name> --tenant <id> --client <id> [--language <code>]` | Add an organization |
| `teams-mcp profile list` | List profiles; `*` marks the default |
| `teams-mcp profile remove <name>` | Remove a profile and its sign-in |
| `teams-mcp profile set-default <name>` | Set the default |
| `teams-mcp profile enable\|disable <name> <feature>` | Switch a feature |
| `teams-mcp profile allow-chat <name> <chat-id>` | Limit the profile to chosen chats and add one |
| `teams-mcp profile allow-all-chats <name>` | Lift that limit. Left-out chats stay out |
| `teams-mcp profile block-chat <name> <chat-id...>` | Leave chats out |
| `teams-mcp profile unblock-chat <name> <chat-id...>` | Take chats off that list |
| `teams-mcp relay set [-p <profile>] --url <https address>` | Use a relay; prints the entry for its list |
| `teams-mcp relay show [-p <profile>]` | Print the entry again |
| `teams-mcp relay remove [-p <profile>]` | End live messages, delete key and certificate |
| `teams-mcp watch [-p <profile>] [--once] [--replace]` | Keep the subscription alive |
