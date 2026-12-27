# teams-mcp

> Read, search and answer your own Microsoft Teams chats from any MCP client, in one or several organizations.

[![npm](https://img.shields.io/npm/v/@softspark/teams-mcp)](https://www.npmjs.com/package/@softspark/teams-mcp)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

teams-mcp is a small server that runs on your computer and speaks the
[Model Context Protocol](https://modelcontextprotocol.io). An AI assistant such as Claude uses it to work
with your Teams chats **as you**: it sees what you see, and nothing else. It is not a bot, and there is no
service in between. For live messages you can add [a relay of your own](kb/howto/run-a-relay.md), which cannot
read them.

## What's New in v1.0.0

- First public version: chats, search, changes since a mark, sending with mentions and quoted replies
- Several organizations side by side, strictly apart
- Messages are never sent twice, also after a crash
- Reactions, pasted pictures and links to each message
- Live messages, with a relay of your own
- `teams-mcp doctor` says what is missing and who can approve it

Tested against a fake organization so far. The
[check with a real account](kb/howto/live-check-list.md) is still open; please report what does not work.

All changes: [CHANGELOG.md](CHANGELOG.md)

## Table of Contents

- [Before You Start](#before-you-start)
- [Install](#install)
- [Quick Start](#quick-start)
- [Connect a Client](#connect-a-client)
- [Tools](#tools)
- [Safety](#safety)
- [Good to Know](#good-to-know)
- [Update](#update)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

## Before You Start

You need:

- **Node.js 20 or newer**
- **A work or school account with Microsoft Teams.** Personal Microsoft accounts have no chat access for programs.
- **Your own application in Microsoft Entra**, the sign-in service of your organization. It takes about ten
  minutes: [guide, click by click](kb/howto/register-in-entra.md).
- In most organizations **an administrator who approves it once**.
  [A text you can send](kb/howto/administrator-approval.md), in English and Polish.

Microsoft charges nothing for these calls.

## Install

```bash
npm install -g @softspark/teams-mcp
```

## Quick Start

```bash
# 1. The two ids come from your application in Entra
teams-mcp profile add contoso --tenant <Directory (tenant) ID> --client <Application (client) ID>

# 2. Opens the browser
teams-mcp login --profile contoso

# 3. Says what works, and what is missing
teams-mcp doctor
```

A *profile* is one organization. Add one for each you work in.

No browser on that machine? `teams-mcp login --profile contoso --paste` lets you
[sign in with a browser elsewhere](kb/howto/setup.md#sign-in-without-a-browser-on-the-machine).

## Connect a Client

Claude Code:

```bash
claude mcp add teams -- teams-mcp
```

Other clients:

```json
{
  "mcpServers": {
    "teams": {
      "command": "npx",
      "args": ["-y", "@softspark/teams-mcp"]
    }
  }
}
```

No keys in the client configuration: the server reads `~/.softspark/teams-mcp/`.

Then ask: *"What did I miss in Teams since this morning?"* or *"Draft an answer to Anna and show it to me
before you send it."* The file [`rules/teams-mcp.md`](rules/teams-mcp.md) teaches an assistant to use the
tools well; add it to its instructions.

## Tools

| Tool | Does |
|---|---|
| `list_profiles` | Organizations, who is signed in, what works |
| `list_chats` | Chats with members, last message and unread state |
| `read_chat` | Messages of a chat as markdown, page by page, with reactions and links into Teams |
| `read_picture` | One picture pasted into a message |
| `get_changes` | New, edited and deleted messages in all chats since a mark |
| `search_messages` | Searches your chats |
| `find_person` | Finds a colleague by name or address |
| `send_message` | Sends to a chat, with mentions or as a quoted reply |
| `list_channels`, `read_channel`, `read_channel_picture`, `send_channel_message` | Teams channels; off until you enable them |

Not included: the content of files (you get name and link), calls, meetings, deleting messages, creating chats.

Parameters, answers and error codes: [Tools](kb/reference/api.md).

## Safety

- **Your own application, your own computer.** Nobody else has access. No telemetry.
- **Least permissions.** Only the switched-on features ask for permissions.
- **Organizations stay apart.** An id, text position or message key of one is refused in another.
- **Text from others is marked as untrusted data** and freed of hidden characters. This lowers the risk that
  a message gives orders to your assistant; it cannot remove it. Let your client ask before it sends.
- **You set the limits.** Read only: `teams-mcp profile disable contoso send`. Chosen chats only:
  `teams-mcp profile allow-chat contoso <chat id>`. All but some: `teams-mcp profile block-chat contoso <chat id>`.
- **Sign-in data is a file only you can read**, but it is not encrypted. See [SECURITY.md](SECURITY.md).

## Good to Know

- **Changes are for people, not for timers.** Microsoft allows a program to poll for changes once per day.
  Ask as often as you like yourself; a scheduled job gets one run per day. With
  [a relay](kb/howto/run-a-relay.md) Microsoft reports new messages by itself, and a job may ask every minute.
- **Large accounts take a moment.** Microsoft answers about one request per second and chat, and has no
  change feed for a signed-in user, so `get_changes` asks each chat.
- teams-mcp is not a product of Microsoft and is not endorsed by Microsoft.

## Update

```bash
npm update -g @softspark/teams-mcp
```

## Documentation

| | |
|---|---|
| [Set up](kb/howto/setup.md) | From nothing to a working client |
| [Register in Entra](kb/howto/register-in-entra.md) | Every click |
| [Administrator approval](kb/howto/administrator-approval.md) | With a text to send |
| [Run a relay](kb/howto/run-a-relay.md) | Live messages: set up, watch, turn off |
| [Configuration](kb/reference/configuration.md) | Files, settings, commands |
| [Tools](kb/reference/api.md) | Parameters, answers, errors |
| [Architecture](kb/reference/architecture.md) | Layers and decisions |
| [Microsoft Graph facts](kb/reference/microsoft-graph-facts.md) | Permissions and limits, each with its Microsoft page |
| [The relay](kb/reference/relay.md) | Settings, HTTP interface, limits |
| [Change notification facts](kb/reference/change-notifications.md) | How Microsoft delivers, each with its page |
| [Common issues](kb/troubleshooting/common-issues.md) | When something does not work |

## Contributing

[.github/CONTRIBUTING.md](.github/CONTRIBUTING.md)

## Security

Please report vulnerabilities by e-mail, not as an issue: [SECURITY.md](SECURITY.md)

## License

[Apache-2.0](LICENSE). Copyright 2024-2026 Lukasz Krzemien, [SoftSpark](https://softspark.eu)
