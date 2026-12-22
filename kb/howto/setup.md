---
title: "Set Up teams-mcp"
category: howto
service: teams-mcp
tags: [setup, install, mcp-client, login, profiles]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-22"
description: "From nothing to a working MCP client: install, register, sign in, connect a client, work in several organizations."
---

# Set up teams-mcp

You need Node.js 20 or newer and a work or school account with Microsoft Teams. Personal Microsoft
accounts do not work: Microsoft offers no chat access for them.

## 1. Install

```bash
npm install -g @softspark/teams-mcp
teams-mcp --version
```

## 2. Register the application

Follow [Register teams-mcp in Microsoft Entra](register-in-entra.md). You get a Directory (tenant) ID and
an Application (client) ID.

## 3. Add a profile and sign in

```bash
teams-mcp profile add contoso --tenant <Directory (tenant) ID> --client <Application (client) ID> --language en
teams-mcp login --profile contoso
teams-mcp doctor
```

`login` opens the browser. On a machine without one use `teams-mcp login --profile contoso --device-code`;
many organizations block that.

## 4. Connect an MCP client

Claude Code:

```bash
claude mcp add teams -- teams-mcp
```

Any client with a JSON configuration:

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

There is nothing to put into `env`: the server reads `~/.softspark/teams-mcp/`.

Give the client the rules in [`rules/teams-mcp.md`](../../rules/teams-mcp.md). With ai-toolkit:

```bash
ai-toolkit add-rule rules/teams-mcp.md teams-mcp
ai-toolkit update
```

Let the client ask before it calls `send_message` and `send_channel_message`.

## 5. Try it

Ask the assistant: "List my latest Teams chats." Then: "What did I miss in Teams since this morning?"

## Several organizations

Add one profile per organization and sign in to each. With several profiles every call names one, unless
you set a default:

```bash
teams-mcp profile set-default contoso
```

## Limit what the assistant can do

```bash
teams-mcp profile disable contoso send                      # read only
teams-mcp profile allow-chat contoso contoso/chat/19:...    # only this chat, repeat for more
teams-mcp profile allow-all-chats contoso                   # lift the limit
```

## Live messages

Without more, a timer may look for changes once per day. For new messages within a minute
[run a relay](run-a-relay.md).

## Channels

Reading channels always needs an administrator's approval. Add the permissions to the registration first
([step 4](register-in-entra.md#4-add-the-permissions)), have them approved, then:

```bash
teams-mcp profile enable contoso channels
teams-mcp login --profile contoso
```

Problems: [Common issues](../troubleshooting/common-issues.md).
