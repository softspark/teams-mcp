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
- Tokens are sent only to `login.microsoftonline.com` and `graph.microsoft.com`, never to a relay. Page links to any other host are refused, redirects are not followed, and no setting changes the address.

### Sign-in by a pasted address

`teams-mcp login --paste` is the browser sign-in for a machine without a browser. The address you paste holds
a one-time code.

- The same checks as in the normal flow: PKCE with `S256`, and a random 256-bit `state` that is compared before anything is sent. The address must be the `http://localhost:<port>` of this attempt.
- The code alone opens nothing: it needs the PKCE verifier, which stays in the memory of the waiting process. Still, paste the address only there, not into a chat or a ticket.
- An attempt ends after 10 minutes, after three wrong addresses, or with the first code that is sent to Microsoft. No code is sent twice.
- The address is not shown while you paste it, and it is not in any output, error or file.
- Somebody could send you a sign-in page of their own attempt and ask for the address you end on. Then they would be signed in as you. **Open only an address that your own `teams-mcp login` printed, and give the result to nobody.**

### Text written by others

- Everything from Teams is returned in the field `untrusted_teams_content`, next to a notice that it is data. JSON escaping keeps a message from leaving that field.
- Invisible characters, direction overrides and tag characters are removed. Images are not rendered; only `http`, `https` and `mailto` links are kept.
- A pasted picture is fetched only on request, only from Microsoft Graph, and only from the message that was named; an address in the message text is never followed. PNG, JPEG, GIF and WebP pass, recognised by their first bytes, up to 10 MB. SVG is refused because it can hold scripts. A picture can also show an instruction, so it comes with the same notice as a text.
- `web_url` leads to `https://teams.microsoft.com/` only. The link of an attached file is given for `https` addresses without a user name, but its host is not checked: whoever wrote the message chose it.
- This lowers the risk of prompt injection. It cannot remove it: a model may still follow a text it reads. Let the client ask before `send_message`, limit a profile to chosen chats (`profile allow-chat`), leave chats out (`profile block-chat`), or switch sending off (`profile disable <name> send`).

### Sending

- An idempotency key is written to disk before a message leaves. A key never sends twice; when the outcome is unknown, the call says so and does not guess.
- The record keeps hashes of the key and the text, the chat id and the message id. It does not keep the text.

### Chats that are left out

- A chat in `blocked_chats` is never listed, read, searched or written to. teams-mcp enforces this, not Microsoft: the sign-in itself could still read the chat.
- To list chats and to search, teams-mcp asks Microsoft for all of them and drops the left-out ones from the answer.
- With a relay, Microsoft still delivers the encrypted messages of such a chat. teams-mcp drops them without decrypting them, and the relay deletes them with the next acknowledgement. A notification that does not name its chat in the documented form is not decrypted either; its period is read from Microsoft instead.
- The name stands in the open part of the notification, which Microsoft does not sign. Somebody who controls the relay could put the name of another chat there. Such a message is decrypted in memory, and then dropped because the signed part names the left-out chat. It is never returned or stored.

### Logs and errors

- The server logs nothing; for the relay see below. Errors carry a code and a text written by this package: no token, message text or address, and no raw answer of Microsoft.

### The Relay

Only for users who run one ([how](kb/howto/run-a-relay.md)). It stands in the internet and is treated as a
place that can be broken into.

**What protects what**

| Asset | Protection |
|---|---|
| Message texts | Microsoft encrypts them for a certificate made on your machine. The private key is in `~/.softspark/teams-mcp/relay/` (mode 0600) and never leaves it. Nothing decrypted is written to disk |
| The mailbox | A random 256-bit key, sent only over https; the relay stores its SHA-256 hash |
| Authenticity | Client state (random, 256 bits), subscription id, organization, and Microsoft's signed validation token for your application, all checked before anything is stored. teams-mcp then checks the signature of the content before it decrypts |
| Separation | One mailbox with its own key, client state, certificate, queue and limits per user and organization |

**Who could do what**

| Attacker | Can | Cannot |
|---|---|---|
| Stranger on the internet | Use bandwidth, use up the limit of their own address, get plain text echoed at a mailbox name they know | Store anything, read anything, find out whether a key is close |
| Stranger who makes Microsoft call the relay | The same, from Microsoft's addresses. Limits count per address and mailbox, so other mailboxes are not affected | Get a notification accepted: client state and application differ |
| User of the same relay | Fill their own mailbox | Open or fill another one |
| Reader of the relay's disk, backup or configuration | See ids of subscriptions, chats and messages, the kind of change, times and sizes | Read messages, open mailboxes, pretend to be Microsoft |
| **Somebody who controls the relay** | See the above plus the access key while it is used and the client state while it arrives; hold back, delay, reorder or repeat notifications; report false lifecycle events | Read messages, change them unnoticed, reach Teams or your token. False events only make teams-mcp renew, at most every 5 minutes, or read a period again within the polling rule |
| Reader of your own files | Everything you can, as without a relay | |

**What remains**

- Content is authenticated by a key that is encrypted for your certificate. Whoever knows the *public*
  certificate and controls the relay could make up messages. The certificate goes to Microsoft only and is
  never shown or given to the relay; do not publish it.
- A relay that holds messages back without a trace is not noticed. One that lost, dropped or expired
  something is: numbers and epoch show a gap, and teams-mcp reads the period from Microsoft.
- A flood can keep the relay busy. Microsoft repeats for 4 hours. Put rate limits into the proxy, too.
- The proxy sees the access key and everything the relay sees. It has to be yours.
- The relay logs reasons and counts, no payload, ids of chats or messages, keys or addresses. The log of the
  proxy is yours to configure.

**After a break-in at the relay:** `teams-mcp relay remove`, set up a new one, `teams-mcp relay set`. This
replaces mailbox, key, client state and certificate. Messages and sign-in were not exposed.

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
- Ways around the switched-off features or the lists of allowed and left-out chats
- A sign-in address or code that shows up in an output, an error or a file
- A relay that stores or hands out what it should refuse, crosses mailboxes, or logs payload

Out of scope:
- A model that follows an instruction inside a correctly marked text
- Vulnerabilities of Microsoft Teams, Microsoft Graph or Microsoft Entra (report to Microsoft)
- Vulnerabilities of MCP clients or of the MCP protocol
- An attacker who already has access to your user account on the machine
