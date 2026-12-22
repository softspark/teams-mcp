---
title: "Architecture"
category: reference
service: teams-mcp
tags: [architecture, layers, security, state]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-21"
description: "Layers, the way of a call, and the design decisions of teams-mcp with their reasons."
---

# Architecture

```
src/
  cli.ts, cli/        command line
  server.ts, tools/   MCP server, tool definitions, form of the answers
  operations/         what a tool does; profiles, ids, marks, views
  state/              what was sent, when a scheduled run took place
  content/            HTML to markdown, removal of hidden text, composing a message
  graph/              Microsoft Graph: calls, limits, repeats, answer schemas
  auth/               sign-in, permissions, token file
  config/, errors/    settings, error codes
```

A layer uses only layers below it. `operations/runtime.ts` puts the parts together, once per profile.

## The way of a call

1. `server.ts` finds the tool; its Zod schema refuses unknown fields.
2. `Runtime.open` picks the profile, or refuses to guess, and returns a `Session`. Everything in it
   belongs to one profile: account, connection, limits.
3. The operation turns handles into Microsoft ids, checks features and allowed chats, and calls `TeamsApi`.
4. `GraphClient` gets a token for exactly the permissions of this call, waits for a free slot, asks, and
   checks the answer against a schema.
5. `tools/results.ts` puts everything that came from Teams into `untrusted_teams_content`.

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
| Error texts are written here | Microsoft's texts can name people and addresses |
| Everything bundled except `@azure/msal-node` and `commander` | A fix in the sign-in library reaches users without a new release |

## Tests

`tests/fakes/` holds a sign-in service and a Graph server with the rules this package relies on: filters
work only with the matching order, pages, permissions per token, one set of data per organization. Tests
call the tools through the MCP protocol. Time is simulated, so nothing waits. A new `Runtime` on the same
directory stands for a restarted process.
