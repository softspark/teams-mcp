---
title: "Plan: teams-mcp 1.0"
category: planning
section: planning
service: teams-mcp
tags: ["plan", "teams", "microsoft-graph", "mcp", "oauth", "profiles"]
status: active
created: "2026-12-21"
last_updated: "2026-12-21"
version: "1.1.0"
description: "Scope, tools, login, safety rules and done criteria of the first version of teams-mcp, an MCP server that works on the signed-in user's own Microsoft Teams chats in one or several organizations."
---

# Plan: teams-mcp 1.0

A small MCP server over stdio, built like our jira-mcp: strict TypeScript, Zod, few layers, its
configuration in `~/.softspark/teams-mcp/`. It acts as the signed-in user (delegated permissions),
never as a bot.

## Profiles

One profile per organization: name, tenant, client id, account, language, the optional features
switched on, allowed chats when the user wants a list. A tool call names its profile; with several
profiles and no default a call without one is refused, never guessed. An id from one profile is
refused in another. Token caches are separate files, mode 0600.

## Tools

| Tool | Does |
|---|---|
| `list_profiles` | Profiles, who is signed in, which features work, what is missing |
| `list_chats` | Chats with members, last message and unread state |
| `read_chat` | Messages of a chat as markdown, paged, with replies, mentions and attachment names |
| `get_changes` | New and edited messages in all watched chats since a mark; returns the next mark. Safe to repeat |
| `search_messages` | Search in the user's chats |
| `find_person` | A person by name or e-mail |
| `send_message` | Sends to a chat, optionally as a reply, with mentions. Takes an idempotency key |
| `list_channels`, `read_channel`, `send_channel_message` | Optional feature: reading needs an administrator's consent |

Not in 1.0: files, calls, meetings, deleting, creating chats.

## Rules

- What others wrote is returned as marked, untrusted data.
- `send_message` can be switched off per profile, answers with the chat's name and members, and takes
  `dry_run`. It sends plain, short messages; a mention must resolve or nothing is sent.
- The same idempotency key never sends twice, also after a restart.
- Limits of Microsoft Graph are kept on our side, with back-off that honours `Retry-After`.
- No token, message text or address in logs or errors.
- Least permissions: only the scopes of the features switched on are asked for.

## Login

`teams-mcp login --profile <name>`: browser with PKCE on a loopback address, and device code for a
machine without a browser where the organization allows it. `teams-mcp doctor` says what is wrong in
plain words, including which consent an administrator has to give. The owner's steps for registering
the application are in `kb/howto/`.

## Done when

- Gates as in jira-mcp: typecheck, lint, tests with at least 80 % coverage, build, all against a fake
  Graph server; no real account in tests.
- Every fact about Graph (permissions, limits, paging, change feed, price) cites its Microsoft page,
  read during the work; what the pages do not say is listed as open.
- A live check list for the owner: sign in, list, read, changes, one message to a chat the owner names.

## Going public

The server becomes open source like jira-mcp: Apache-2.0, public repository `softspark/teams-mcp`,
`@softspark/teams-mcp` on npm with provenance, first public version 1.0.0.

- Until then the repository is private, and it is written as if it were public: no customer,
  organization, tenant, address or internal project name in code, tests, docs or commit messages.
- Before the switch: the live check list passed with a real account, a secret scan of the whole
  history, licence check of the dependencies, README for a stranger who starts from nothing,
  SECURITY.md, the release SOP and the publish workflow, all by the SoftSpark module template.
- Order: repository public, then the tag; npm provenance needs a public source.
