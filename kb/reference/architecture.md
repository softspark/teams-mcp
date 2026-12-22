---
title: "Architecture"
category: reference
service: teams-mcp
tags: [architecture, layers, security, state]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-22"
description: "Layers, the way of a call, and the design decisions of teams-mcp with their reasons."
---

# Architecture

```
src/
  cli.ts, cli/        command line
  server.ts, tools/   MCP server, tool definitions, form of the answers
  operations/         what a tool does; profiles, ids, marks, views
  state/              what was sent, when a scheduled run took place
  content/            HTML to markdown, removal of hidden text, links, picture types, composing a message
  live/               relay client, decryption, certificate, state of the watcher
  graph/              Microsoft Graph: calls, limits, repeats, answer schemas
  auth/               sign-in, permissions, token file
  config/, errors/    settings, error codes
  relay/              the relay, a service of its own; shares only config/files.ts
```

A layer uses only layers below it. `operations/runtime.ts` puts the parts together, once per profile.

## The way of a call

1. `server.ts` finds the tool; its Zod schema refuses unknown fields.
2. `Runtime.open` picks the profile, or refuses to guess, and returns a `Session`. Everything in it
   belongs to one profile: account, connection, limits.
3. The operation turns handles into Microsoft ids, checks features, allowed and left-out chats, and calls `TeamsApi`.
4. `GraphClient` gets a token for exactly the permissions of this call, waits for a free slot, asks, and
   checks the answer against a schema.
5. `tools/results.ts` puts everything that came from Teams into `untrusted_teams_content`.

## Live messages

```
Microsoft Graph --encrypted--> relay <--fetch, acknowledge-- get_changes --> client
      ^                          ^
      +-- create, renew -- teams-mcp watch -- lifecycle notifications
```

1. `teams-mcp watch` (`operations/watcher.ts`) keeps the subscription alive and writes down since when there
   was no gap (`covered_since`) and until when Microsoft delivers (`authorized_until`). Only it writes there.
2. The [relay](relay.md) checks and stores notifications. Numbers only grow; `floor` says what is gone.
3. `get_changes` (`operations/live-changes.ts`) reads after the number in its mark and acknowledges up to it.
4. A mark behind `floor`, of another `epoch`, or older than `covered_since` has a gap. The gap is read once
   with the same code as without a relay (`sweep`), for a timer under the same daily limit. Until then the
   mark keeps the gap.

## Decisions

| Decision | Reason |
|---|---|
| Ids carry their profile | Microsoft's ids do not name an organization, so a mix-up would go unnoticed |
| Marks and cursors carry their state | Nothing on this side can get lost, and an old mark stays usable |
| A closed time window per round of `get_changes` | Pages can take several calls and a crash while new messages arrive |
| `trigger` is required | Microsoft's polling rule depends on who asks, and only the client knows |
| One file per idempotency key, created exclusively and flushed before sending | Works between processes and survives a crash; an unclear end never sends again |
| A write is repeated only after 429 | Only then it is sure that nothing happened |
| The token is asked per permission | One missing approval stops one feature, not all |
| `delivery` of a failed send is read from the record on disk, not from the error | A repeat can fail for a reason of its own while the first attempt is still unclear |
| A left-out chat wins over an allowed one | Of two contradicting settings the one that reads less is the safe one |
| A left-out chat is dropped before its messages are decrypted, and so is a notification that names no chat | What is never opened cannot leak |
| A picture is fetched by the ids of its message, never by the address in its HTML | The HTML is written by others and could name any address |
| A picture is recognised by its first bytes | The type Microsoft reports comes from whoever sent it |
| The pasted sign-in uses a random port | Microsoft ignores the port, and the code does not reach a web server on the user's own port 80 |
| A pasted code is sent once, wrong addresses may be corrected | A code works once; a repeat would hide why it failed |
| An own network layer below the sign-in library | The library has no time limit for a request, and an outage looked like a failed sign-in |
| Error texts are written here | Microsoft's texts can name people and addresses |
| Everything bundled except `@azure/msal-node` and `commander` | A fix in the sign-in library reaches users without a new release |
| The mark is the acknowledgement | One store less: a caller that crashed repeats its mark, and the relay still has the messages |
| Gaps are derived from time and numbers, not reported by events | An event can get lost, too |
| No decrypted message is written to disk | The relay keeps the encrypted one until it is acknowledged |
| Renewing every 30 minutes with a new token | The authorization ends after about an hour, not the subscription |
| The relay knows hashes only | Its configuration and backups open nothing |
| The certificate is encoded here | Node.js cannot write one, and a library for 60 lines would be one more to trust |

## Tests

`tests/fakes/` holds a sign-in service and a Graph server with the rules this package relies on: filters
work only with the matching order, pages, permissions per token, one set of data per organization. Tests
call the tools through the MCP protocol. Time is simulated, so nothing waits. A new `Runtime` on the same
directory stands for a restarted process. `program-client.test.ts` keeps one server for 48 simulated hours with a
new token each hour, and compares the memory before and after 2000 calls. The relay runs as a process of its own there, is killed and
restarted; its hostile-input tests also run inside the test process, for the coverage. Notifications are
encrypted and signed as Microsoft describes it.
