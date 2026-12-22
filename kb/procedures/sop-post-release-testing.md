---
title: "SOP: Post-Release Testing"
category: procedures
service: teams-mcp
tags: [sop, post-release, smoke-test, provenance, npm]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-21"
description: "What to check after a version of teams-mcp is on npm: installation, provenance, server, and a short test with a real account."
---

# SOP: Post-Release Testing

After every release, on a machine or in a directory that does not hold the source.

## 1. Installation

```bash
VERSION=X.Y.Z
WORK="$(mktemp -d)" && cd "$WORK" && npm init -y >/dev/null
npm install "@softspark/teams-mcp@$VERSION"
npx teams-mcp --version          # X.Y.Z
npx teams-mcp --help
```

## 2. Provenance

```bash
npm audit signatures
npm view "@softspark/teams-mcp@$VERSION" dist.attestations.provenance.predicateType
```

- [ ] `npm audit signatures` reports verified attestations
- [ ] The second command prints `https://slsa.dev/provenance/v1`
- [ ] The npm page links to the tagged commit of `softspark/teams-mcp`

A release without provenance is a fault: deprecate it and release again.

## 3. Package

- [ ] `node_modules/@softspark/teams-mcp` holds `LICENSE`, `NOTICE`, `README.md`, `CHANGELOG.md`, `rules/`
      and `dist/THIRD-PARTY-LICENSES.txt`, and no `src/` or `tests/`

## 4. With a real account

- [ ] `npx teams-mcp doctor` reports `OK`
- [ ] A client lists chats and reads one
- [ ] `send_message` with `dry_run` shows the right chat

When Graph calls changed, do the whole [live check list](../howto/live-check-list.md).

## 5. GitHub

- [ ] The release `vX.Y.Z` exists and its notes are readable
- [ ] README renders, its links work
