# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 1.x     | Yes       |

## Reporting a Vulnerability

**Do not open a public GitHub issue for security vulnerabilities.**

Report security issues by emailing: biuro@softspark.eu

Include in your report:
- Description of the vulnerability
- Steps to reproduce
- Potential impact
- Suggested fix (if you have one)

You will receive a response within 48 hours. We will:
1. Confirm receipt of your report
2. Investigate and validate the issue
3. Release a fix and disclose the vulnerability (with credit to you unless you prefer anonymity)

## Security Design

### Access

- teams-mcp acts as the signed-in user, with delegated permissions only. It cannot see more than that user.
- It asks only for the permissions of the features that are switched on.
- The application is registered by you, in your own organization. SoftSpark has no access to it.
- A profile accepts accounts of one organization only, and after the first sign-in only the same account.

### Tokens

- Tokens are stored in `~/.softspark/teams-mcp/tokens/`, one file per profile, readable by the owner only (mode 0600, directory 0700; Windows does not apply these modes).
- **The files are not encrypted.** Whoever can read your files can act as you in Teams until the sign-in expires or is revoked. Use disk encryption, and do not put the directory in a backup others can read.
- `teams-mcp logout` deletes the file. To end the session everywhere, revoke the sessions of the account in Microsoft Entra.
- Tokens are sent only to `login.microsoftonline.com` and `graph.microsoft.com`. Page links to any other host are refused, redirects are not followed, and no setting changes the address.

### Text written by others

- Everything from Teams is returned in the field `untrusted_teams_content`, next to a notice that it is data. JSON escaping keeps a message from leaving that field.
- Invisible characters, direction overrides and tag characters are removed. Images are not rendered; only `http`, `https` and `mailto` links are kept.
- This lowers the risk of prompt injection. It cannot remove it: a model may still follow a text it reads. Let the client ask before `send_message`, limit a profile to chosen chats (`profile allow-chat`), or switch sending off (`profile disable <name> send`).

### Sending

- An idempotency key is written to disk before a message leaves. A key never sends twice; when the outcome is unknown, the call says so and does not guess.
- The record keeps hashes of the key and the text, the chat id and the message id. It does not keep the text.

### Logs and errors

- Nothing is logged. Errors carry a code and a text written by this package: no token, message text or address, and no raw answer of Microsoft.

### Supply Chain

- No install scripts; `.npmrc` sets `ignore-scripts=true`.
- Two runtime dependencies: `@azure/msal-node`, Microsoft's sign-in library, and `commander`. Everything else is bundled at build time.
- Releases are published with npm provenance. Check them with `npm audit signatures`.

### No Telemetry

This server does not send usage data, analytics or crash reports anywhere.

## Scope

In scope:
- Tokens or message texts that leak through answers, errors or files
- Data or messages that cross from one profile to another
- Text from Teams that leaves its marked field
- A message that is sent twice, or to another chat than named
- Ways around the switched-off features or the list of allowed chats

Out of scope:
- A model that follows an instruction inside a correctly marked text
- Vulnerabilities of Microsoft Teams, Microsoft Graph or Microsoft Entra (report to Microsoft)
- Vulnerabilities of MCP clients or of the MCP protocol
- An attacker who already has access to your user account on the machine
