---
title: "SOP: Pre-Commit Quality Checklist"
category: procedures
service: teams-mcp
tags: [sop, pre-commit, quality, lint, typecheck, test, build, security]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-31"
description: "What to run and check before every commit to teams-mcp."
---

# SOP: Pre-Commit Quality Checklist

No GitHub workflow tests a push or a pull request, so this list keeps `main` green. It is a part of the
release gate in `scripts/release.sh`.

## Run

```bash
npm run typecheck && npm run lint && npm run test:coverage && npm run build
```

All four must end with exit code 0. Never commit on red, and never use `--no-verify`.

| Command | Checks |
|---|---|
| `npm run typecheck` | `tsc --noEmit`, strict |
| `npm run lint` | ESLint without warnings; files up to 1000 lines, functions up to 100 |
| `npm run test:coverage` | All tests, at least 80 % coverage |
| `npm run build` | Bundles, and the licence of every package a user receives |

## Look at the change

- [ ] `git diff --cached` holds only what belongs to this commit
- [ ] No token, tenant id, real name, address, chat id or message text, also not in tests
- [ ] README, CHANGELOG, `rules/` and `kb/` match the behavior
- [ ] A new fact about Microsoft Graph names its page in
      [the fact list](../reference/microsoft-graph-facts.md)
- [ ] Unused code is gone
- [ ] `package.json` and `package-lock.json` carry the same version

## Commit

[Conventional Commits](https://www.conventionalcommits.org/): `feat`, `fix`, `refactor`, `docs`, `test`,
`chore`. Subject up to 72 characters, imperative, one logical change per commit.
