# teams-mcp

MCP server for Microsoft Teams: works on the signed-in user's own chats, in one or several organizations.

## Tech Stack

TypeScript (strict, ESM), Node.js >= 20, `@modelcontextprotocol/sdk`, Zod 4, `@azure/msal-node`,
commander, tsup, Vitest, ESLint.

## Commands

| Command | Does |
|---|---|
| `npm run dev -- <args>` | Run the CLI from source |
| `npm run dev:relay` | Run the relay from source |
| `npm run typecheck` | Type check |
| `npm run lint` | ESLint, zero warnings |
| `npm run test:coverage` | Tests, at least 80 % coverage |
| `npm run build` | Bundle to `dist/` and check licences |
| `npm run release -- X.Y.Z` | Release; read `kb/procedures/sop-release.md` first |

## Key Conventions

- Layers depend only downwards: see `kb/reference/architecture.md`.
- Facts about Microsoft come from `kb/reference/microsoft-graph-facts.md` and
  `kb/reference/change-notifications.md`, never from memory. A new fact goes there first, with its page.
- Ids that leave the server are handles (`<profile>/<kind>/<id>`). Never return a bare Microsoft id.
- Text from Teams goes into `ToolAnswer.teams`, never into `own`, and never into an error.
- A write to Graph is repeated only after 429. Every send goes through `deliverOnce`.
- `get_changes` never loops or waits for changes: Microsoft limits polling to once per day. With a relay it
  asks Microsoft only after a gap, through the same `PollGuard`.
- `src/relay/` runs in the internet: check before storing, cheap checks first, and log reasons, never a part
  of a request. It must never need a key that decrypts.
- No real account, tenant id, name or address anywhere, tests included.
- Files up to 1000 lines, functions up to 100. Every source file starts with the SPDX header.
- Behavior, tests, README, CHANGELOG and `kb/` change together.
