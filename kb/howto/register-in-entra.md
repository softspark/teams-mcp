---
title: "Register teams-mcp in Microsoft Entra"
category: howto
service: teams-mcp
tags: [entra, app-registration, permissions, consent, single-tenant]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-22"
description: "Click by click: register your own application for one organization, add the permissions, allow the sign-in and approve it."
---

# Register teams-mcp in Microsoft Entra

You do this once per organization and need about ten minutes. The result is two ids. There is no secret
to copy, and nobody outside your organization gets access.

**Who can do it:** a user who may register applications, at least the role *Application Developer*. For
step 5 an administrator is needed in most organizations. If that is not you, do steps 1 to 4 and
continue with [An administrator must approve](administrator-approval.md).

The labels below come from Microsoft's pages named at the end, read on 2026-12-21. Microsoft renames
parts of the portal now and then.

## 1. Register the application

1. Open <https://entra.microsoft.com> and sign in with your account of this organization.
2. If you belong to several organizations, use the **Settings** icon at the top and switch to the right one.
3. Go to **Entra ID** > **App registrations** and select **New registration**.
4. **Name**: `teams-mcp`. Users see it when they sign in.
5. **Supported account types**: **Single tenant only - \<your organization\>**.
6. Leave the redirect address empty and select **Register**.
7. On the **Overview** page copy two values:
   - **Application (client) ID**
   - **Directory (tenant) ID**

## 2. Allow the browser sign-in

1. Under **Manage** select **Authentication**.
2. Select **Add Redirect URI** (older view: **Add a platform**).
3. Select **Mobile and desktop applications**.
4. In the field for a custom address enter exactly `http://localhost`, without a port and without a slash at the end.
5. Select **Configure**.

## 3. Allow device code (optional)

A machine without a browser does not need this: `teams-mcp login --paste` works with step 2 alone
([how](setup.md#sign-in-without-a-browser-on-the-machine)). Microsoft advises organizations to block device
codes, so leave this off unless you want them.

1. Under **Manage** select **Authentication**, then find **Allow public client flows** (in the older view under **Advanced settings**).
2. Select **Yes** and **Save**.

## 4. Add the permissions

1. Under **Manage** select **API permissions** > **Add a permission** > **Microsoft Graph**.
2. Select **Delegated permissions**. Not *Application permissions*: those would open the chats of everybody.
3. Tick the permissions of the features you want, then select **Add permissions**.

| Feature | Permissions |
|---|---|
| Reading, always needed | `User.Read`, `Chat.Read` |
| `send` (on by default) | `ChatMessage.Send` |
| `people` (on by default) | `User.ReadBasic.All` |
| `channels` (off by default) | `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Read.All` |
| `channel_send` (off by default) | `ChannelMessage.Send` |

Add nothing else. In particular `Chat.ReadWrite` and `ChatMessage.Read.All` are not needed.

## 5. Approve

If you are an administrator (Cloud Application Administrator, Application Administrator, AI Administrator
or Privileged Role Administrator):

1. On the same page **API permissions** read the list once more.
2. Select **Grant admin consent for \<your organization\>** and confirm.

This approves the permissions for all users of the organization. To let only some people use the
application, go to **Entra ID** > **Enterprise apps** > `teams-mcp` > **Properties**, set **Assignment
required?** to **Yes**, and add the people under **Users and groups**. Not together with
[live messages](run-a-relay.md#3-check-one-switch-in-entra), which need **No**.

If you are not an administrator, try step 6 first. Some organizations let users approve for themselves.
Where Microsoft manages the consent settings, the default of new organizations, `Chat.Read` needs an
administrator: continue with [An administrator must approve](administrator-approval.md).

## 6. Sign in

```bash
teams-mcp profile add contoso --tenant <Directory (tenant) ID> --client <Application (client) ID>
teams-mcp login --profile contoso
teams-mcp doctor
```

`doctor` prints `OK` and lists what works.

## Several organizations

Repeat all steps in each organization. Do not make one application for several: with *Single tenant only*
an account of another organization cannot sign in by mistake.

## Sources

- [Register an application](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)
- [Add a redirect URI](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-redirect-uri)
- [Desktop app registration](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration)
- [Configure access to web APIs](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-configure-app-access-web-apis)
- [Grant tenant-wide admin consent](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/grant-admin-consent)
