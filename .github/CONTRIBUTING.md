# Contributing

Bug fixes, better error messages and corrections of Microsoft Graph facts are welcome.

## Workflow

1. **Fork** the repository and clone your fork
2. **Create a branch** from `main`: `git checkout -b feat/my-change`
3. **Make your changes**, following the conventions below
4. **Run all checks** locally (see Required Checks)
5. **Push** to your fork and open a **Pull Request** against `main`

Update README, CHANGELOG and `kb/` in the same pull request as a change of behavior.

## Branch Naming

| Prefix | Use |
|--------|-----|
| `feat/` | New tool or feature |
| `fix/` | Bug fix |
| `refactor/` | Code improvement without behavior change |
| `docs/` | Documentation only |
| `test/` | Tests only |

## Commit Conventions

[Conventional Commits](https://www.conventionalcommits.org/), one logical change per commit, subject
line under 72 characters:

```
feat: add a filter for unread chats
fix: honour Retry-After given as a date
```

## Required Checks

No GitHub workflow tests pull requests: CI only publishes release tags. Run these before you ask for a
review; all must pass without errors or warnings:

```bash
npm ci
npm run typecheck
npm run lint
npm run test:coverage   # at least 80 % coverage
npm run build           # also checks the licences of all dependencies
```

`npm run release -- X.Y.Z --gates-only` runs the whole release gate on your branch without tagging. It
needs Docker.

## Coding Standards

- **TypeScript strict mode**, no `any`. Files up to 1000 lines, functions up to 100.
- **Layers** depend only downwards; see [Architecture](../kb/reference/architecture.md).
- **Every fact about Microsoft Graph** (permission, limit, behavior) is in
  [the fact list](../kb/reference/microsoft-graph-facts.md) with the page it was read on. If no page says
  it, add it to the open list there.
- **Tests never use a real account.** They run against the fake organization in `tests/fakes/`.
- **Test data** uses `contoso`, `fabrikam` and `.example` addresses. No real name, tenant id or message.
- **Errors** carry a code and never a token, a message text or an address.
- **Runtime dependencies** need a good reason.

## Please Open an Issue First

- New tools or permissions
- Changes to tool schemas or to the configuration format
- Anything that makes Microsoft Graph be asked more often

## Bug Reports and Feature Requests

- **Bugs:** use the [Bug Report](../../issues/new?template=bug_report.md) template
- **Features:** use the [Feature Request](../../issues/new?template=feature_request.md) template
- **Security vulnerabilities:** email `biuro@softspark.eu`, see the [Security Policy](../SECURITY.md)
