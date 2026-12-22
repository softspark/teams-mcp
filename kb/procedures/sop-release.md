---
title: "SOP: Release Creation"
category: procedures
service: teams-mcp
tags: [sop, release, npm, tag, provenance, going-public]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-21"
description: "Release of @softspark/teams-mcp: local gates, one command that tags and watches the publish workflow, the extra steps of the first public version, and the rollback."
---

# SOP: Release Creation

Every test runs on the maintainer's machine. GitHub Actions only turns a version tag into an npm package
and a GitHub Release.

```
release commit on main  ->  npm run release -- X.Y.Z  ->  post-release test
                            gates, Linux, pack, smoke, tag, push, watch publish
```

`scripts/release.sh` is the only supported way to make a release tag. A tag made by hand skips the gates,
and nothing on GitHub will catch that.

## Before the first public version

Once, in this order. npm refuses provenance from a private repository, so the repository is public
**before** the tag exists.

| # | Step | Check |
|---|---|---|
| 1 | [Live check list](../howto/live-check-list.md) with a real account | Every row done, open questions answered in the fact list |
| 2 | Scan the **whole history** for secrets: going public shows every commit | `gitleaks git .` reports nothing |
| 3 | Read the history for names, addresses and internal notes, also in deleted files: `git log -p --all` | Nothing that a stranger should not read |
| 4 | Licences | `npm run build` ends with `Licences fine` |
| 5 | Latest pins | Each `uses:` line in `publish.yml` is the latest release of its action |
| 6 | `publish.yml` is on `main` before the tag. A tag pushed together with a new workflow does not start it | `gh workflow list` shows `Publish` |
| 7 | Repository public | `gh repo view softspark/teams-mcp --json visibility` |
| 8 | npm: a granular access token of an account that may publish in the `@softspark` scope, with **read and write** for the whole scope. The package does not exist yet, so a token cannot be limited to it | `npm access list packages @softspark` with that account |
| 9 | The token as the repository secret `NPM_TOKEN` | `gh secret list --repo softspark/teams-mcp` |
| 10 | Code owners resolve | `gh api repos/softspark/teams-mcp/codeowners/errors` shows no error |
| 11 | Private vulnerability reports and secret scanning with push protection are on | Repository settings, Security |
| 12 | A ruleset protects `main` and lets the maintainer push. It must not require status checks: there are none | Repository settings, Rules |

After the first release limit the token to this one package.

## Every release

### 1. Version

| Change | Bump |
|---|---|
| Fix, documentation | patch |
| New tool, feature or optional field | minor |
| Removed or renamed tool or field, new required permission, other configuration format | major |

Set `version` in `package.json`, then `npm install --package-lock-only`.

### 2. Notes

- `CHANGELOG.md`: a heading `## vX.Y.Z -- Title (YYYY-MM-DD)` on top, with the parts Added, Changed, Fixed
  and Removed that apply
- `README.md`: replace the one section `## What's New in vX.Y.Z`

### 3. Release commit on main

```bash
git add package.json package-lock.json CHANGELOG.md README.md
git commit -m "chore: release vX.Y.Z"
```

The subject must be exactly this.

### 4. Release

```bash
npm run release -- X.Y.Z --dry-run   # rehearsal: all gates, no tag
npm run release -- X.Y.Z
```

| Step | What the script does |
|---|---|
| 1 | On `main`, clean, not behind `origin`; tag and npm version unused; repository public |
| 2 | Version, lockfile, CHANGELOG, README and commit subject agree |
| 3 | Required files, `npm ci`, `npm audit`, typecheck, lint, tests with coverage, build, licences, publish workflow still asks for provenance |
| 4 | Tests in a `node:22` Linux container as an unprivileged user |
| 5 | Packs, installs the package into an empty prefix, asks for the version and lists the tools |
| 6 | Annotated tag on the release commit; pushes `main`, then the tag |
| 7 | Waits for the publish run, the version on npm with its provenance, and the GitHub Release |

It needs `git`, `node`, `npm`, `tar`, `shasum`, a running Docker and a signed-in `gh`. Logs are in
`${TMPDIR:-/tmp}/teams-mcp-release-X.Y.Z/`. `--gates-only` runs steps 3 to 5 on any working tree.

### 5. Afterwards

[Post-release test](sop-post-release-testing.md).

## When something fails

- **A gate fails:** fix the cause and start again. Do not skip a gate.
- **No publish run appears for the first tag:** the workflow was not on `main` yet. While nobody uses the
  tag, delete it on `origin` and push it again.
- **`npm whoami` fails in the workflow:** `NPM_TOKEN` is missing or expired. Replace it and run the job again.
- **npm answers 404 right after publishing:** wait some minutes before you suspect the release.

## Rollback

```bash
npm deprecate "@softspark/teams-mcp@X.Y.Z" "Known issue: <text>. Use vA.B.C instead."
```

Then fix, and release the next patch version. Unpublishing is for security emergencies only, and npm limits
it. Deleting a tag does not take a published package back.
