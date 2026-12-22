---
title: "Microsoft Graph Facts Behind teams-mcp"
category: reference
service: teams-mcp
tags: [microsoft-graph, permissions, consent, throttling, polling, delta, search, msal, oauth, pkce, device-code]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-22"
description: "Every Microsoft fact teams-mcp relies on (permissions, consent, paging, limits, polling, search, charges, sign-in, token cache), each with the Microsoft page it was read on, and the open list of what no page says."
---

# Microsoft Graph facts behind teams-mcp

All pages were read on 2026-12-21, Graph version v1.0 unless noted. When a page and this file
disagree, the page wins: correct this file and the code that cites it.

## Calls and permissions

All permissions are **delegated**: the server acts as the signed-in user and sees what that user sees.
Personal Microsoft accounts are not supported by any of the Teams calls.

| Used for | Call | Least privileged permission | Source |
|---|---|---|---|
| Who am I | `GET /me` | `User.Read` | [Get a user](https://learn.microsoft.com/en-us/graph/api/user-get?view=graph-rest-1.0) |
| `list_chats`, `get_changes` | `GET /me/chats` | `Chat.ReadBasic` | [List chats](https://learn.microsoft.com/en-us/graph/api/chat-list?view=graph-rest-1.0) |
| Chat name | `GET /chats/{id}` | `Chat.ReadBasic` | [Get chat](https://learn.microsoft.com/en-us/graph/api/chat-get?view=graph-rest-1.0) |
| Chat members | `GET /chats/{id}/members` | `Chat.ReadBasic` | [List members of a chat](https://learn.microsoft.com/en-us/graph/api/chat-list-members?view=graph-rest-1.0) |
| `read_chat`, `get_changes` | `GET /chats/{id}/messages` | `Chat.Read` | [List messages in a chat](https://learn.microsoft.com/en-us/graph/api/chat-list-messages?view=graph-rest-1.0) |
| Reply target exists | `GET /chats/{id}/messages/{id}` | `Chat.Read` | [Get chatMessage](https://learn.microsoft.com/en-us/graph/api/chatmessage-get?view=graph-rest-1.0) |
| `search_messages` | `POST /search/query` | `Chat.Read` for `chatMessage` | [Search API overview](https://learn.microsoft.com/en-us/graph/api/resources/search-api-overview?view=graph-rest-1.0) |
| `send_message` | `POST /chats/{id}/messages` | `ChatMessage.Send` | [Send message in a chat](https://learn.microsoft.com/en-us/graph/api/chat-post-messages?view=graph-rest-1.0) |
| `send_message` with `reply_to` | `POST /chats/{id}/messages/replyWithQuote` | `ChatMessage.Send` | [Reply with quote](https://learn.microsoft.com/en-us/graph/api/chatmessage-replywithquote?view=graph-rest-1.0) |
| `find_person` | `GET /users` | `User.ReadBasic.All` | [List users](https://learn.microsoft.com/en-us/graph/api/user-list?view=graph-rest-1.0) |
| `list_channels` | `GET /me/joinedTeams` | `Team.ReadBasic.All` | [List joinedTeams](https://learn.microsoft.com/en-us/graph/api/user-list-joinedteams?view=graph-rest-1.0) |
| `list_channels` | `GET /teams/{id}/channels` | `Channel.ReadBasic.All` | [List channels](https://learn.microsoft.com/en-us/graph/api/channel-list?view=graph-rest-1.0) |
| `read_channel` | `GET /teams/{id}/channels/{id}/messages` | `ChannelMessage.Read.All` | [List channel messages](https://learn.microsoft.com/en-us/graph/api/channel-list-messages?view=graph-rest-1.0) |
| `send_channel_message` | `POST /teams/{id}/channels/{id}/messages` | `ChannelMessage.Send` | [Send message in a channel](https://learn.microsoft.com/en-us/graph/api/channel-post-messages?view=graph-rest-1.0) |
| `send_channel_message` with `reply_to` | `POST .../messages/{id}/replies` | `ChannelMessage.Send` | [Reply to a message in a channel](https://learn.microsoft.com/en-us/graph/api/chatmessage-post-replies?view=graph-rest-1.0) |

`Chat.Read` covers everything `Chat.ReadBasic` allows, so only `Chat.Read` is requested.

## Who has to consent

- The [permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference) marks
  `ChannelMessage.Read.All` as "AdminConsentRequired: Yes". For `Chat.Read`, `ChatMessage.Send`,
  `ChannelMessage.Send`, `Channel.ReadBasic.All`, `Team.ReadBasic.All`, `User.Read` and
  `User.ReadBasic.All` it says "No".
- **That "No" is not the whole story.** Under the consent policy "Let Microsoft manage your consent
  settings", the default for a new tenant, end users may consent to user-consentable permissions
  *except* a list that contains `Chat.Read`, `Chat.ReadWrite` and `People.Read`
  ([Manage app consent policies](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/manage-app-consent-policies)).
  In such an organization an administrator has to approve teams-mcp even for reading chats.
- Tenant-wide consent for delegated permissions needs a Cloud Application Administrator, AI
  Administrator, Application Administrator or Privileged Role Administrator. The approval address is
  `https://login.microsoftonline.com/{organization}/adminconsent?client_id={client-id}`
  ([Grant tenant-wide admin consent](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/grant-admin-consent)).
- Consent for the whole organization lets every user use the application unless "Assignment required"
  is on (same page).
- When the admin consent workflow is on, a user can request approval on the sign-in page
  ([Configure the admin consent workflow](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-admin-consent-workflow)).

## Changes: no change feed for a signed-in user, and polling is restricted

- `GET /users/{id}/chats/getAllMessages/delta` is **not supported with delegated permissions**, only
  with application permissions
  ([chatMessage: delta](https://learn.microsoft.com/en-us/graph/api/chatmessage-delta?view=graph-rest-1.0)).
  The same holds for
  [getAllMessages](https://learn.microsoft.com/en-us/graph/api/chats-getallmessages?view=graph-rest-1.0).
- What is left is one request per chat: `GET /chats/{id}/messages` with
  `$orderby=lastModifiedDateTime desc` and `$filter=lastModifiedDateTime gt A and
  lastModifiedDateTime lt B`. `$filter` is ignored unless `$orderby` names the same property; only
  descending order exists; `$top` is at most 50
  ([List messages in a chat](https://learn.microsoft.com/en-us/graph/api/chat-list-messages?view=graph-rest-1.0)).
- `lastModifiedDateTime` also moves when a reaction is added or removed. `lastEditedDateTime` is set by
  edits only, `deletedDateTime` by deletion. Message ids are unique only within a chat. `from` can be
  null for a deleted or system message
  ([chatMessage](https://learn.microsoft.com/en-us/graph/api/resources/chatmessage?view=graph-rest-1.0),
  [chatMessageFromIdentitySet](https://learn.microsoft.com/en-us/graph/api/resources/chatmessagefromidentityset?view=graph-rest-1.0)).
- **Polling requirement.** "If your app polls to see whether a resource has changed, you can only do that
  once per day." More often means change notifications. Repeating a GET is allowed "as long as it's not
  polling", for example when the user opens or refreshes a page. Breaking the rule violates the Microsoft
  APIs Terms of Use and may lead to throttling or suspension
  ([Teams API overview, Polling requirements](https://learn.microsoft.com/en-us/graph/api/resources/teams-api-overview?view=graph-rest-1.0#polling-requirements)).
- Change notifications for all chats of one user (`/users/{id}/chats/getAllMessages`) work with delegated
  `Chat.Read`, but need a public HTTPS `notificationUrl`, and an encryption certificate when they carry
  the message. A subscription longer than one hour also needs a `lifecycleNotificationUrl`
  ([Notifications for messages](https://learn.microsoft.com/en-us/graph/teams-changenotifications-chatmessage)).
  A local stdio server has no such address; the relay is for that. Its facts:
  [Change notifications](change-notifications.md).

## Chats

- `$top` at most 50; `$expand` supports `members` and `lastMessagePreview`; `$orderby` supports only
  `lastMessagePreview/createdDateTime desc`; `$expand=members` returns at most **25 members**
  ([List chats](https://learn.microsoft.com/en-us/graph/api/chat-list?view=graph-rest-1.0)).
- `viewpoint.lastMessageReadDateTime` is the unread state and comes only from List chats
  ([chatViewpoint](https://learn.microsoft.com/en-us/graph/api/resources/chatviewpoint?view=graph-rest-1.0)).
- `replyToId` is for channels only, "not chats"
  ([chatMessage](https://learn.microsoft.com/en-us/graph/api/resources/chatmessage?view=graph-rest-1.0)).
  A reply in a chat is a quote, made by `replyWithQuote`.
- A message with mentions is HTML with `<at id="0">Name</at>` and a matching `mentions` entry
  ([chatMessageMention](https://learn.microsoft.com/en-us/graph/api/resources/chatmessagemention?view=graph-rest-1.0)).

## Paging

Follow `@odata.nextLink` until it is absent
([Paging](https://learn.microsoft.com/en-us/graph/paging)). Channel messages: 20 per page by default, at
most 50; `$expand=replies` returns up to 200 replies per message
([List channel messages](https://learn.microsoft.com/en-us/graph/api/channel-list-messages?view=graph-rest-1.0)).

## Limits

From [Graph throttling limits](https://learn.microsoft.com/en-us/graph/throttling-limits#microsoft-teams-service-limits),
in requests per second (rps):

| Request | App per tenant | Per chat or channel | Per user |
|---|---|---|---|
| `GET /me/chats` | 20 | - | 1 |
| `GET /chats/{id}` | 200 | 1 | 5 |
| `GET /chats/{id}/messages` | 20 | 1 | - |
| `POST /chats/{id}/messages` | 20 | 1 | 1 |
| `GET` channel messages | 20 | 1 | - |
| `POST` channel messages and replies | 50 | 1 | 1 |
| Any other Teams GET or POST | 30 | 1 | 1 |

- A sustained rate of about 83 % of these values is checked over a longer window (same page), so
  teams-mcp keeps 1.2 seconds between requests on a 1 rps limit.
- On `429` wait the seconds in `Retry-After`; without the header, back off exponentially
  ([Throttling guidance](https://learn.microsoft.com/en-us/graph/throttling)).

## Search

- `POST /search/query` with `entityTypes: ["chatMessage"]` finds messages the user can access, in v1.0.
  KQL terms include `from:`, `to:`, `sent>`, `mentions:`, `IsRead:`, `IsMentioned:` and `hasAttachment:`
  ([Search Teams messages](https://learn.microsoft.com/en-us/graph/search-concept-chat-messages)).
- `total` is the number of results **on the page**, sorting is not supported, and not all message
  properties are returned (same page, Known limitations).
- Guests cannot search `chatMessage`
  ([Search API overview, Known limitations](https://learn.microsoft.com/en-us/graph/api/resources/search-api-overview?view=graph-rest-1.0)).

## Charges

"Starting August 25, 2025, the Teams APIs are no longer metered, and no billing configuration is required
to use these APIs" ([Metered APIs](https://learn.microsoft.com/en-us/graph/metered-api-list)). No page read
names a charge for a call teams-mcp makes. The user needs a work or school account with Teams.

## Sign-in for a public client

- Registration: **Single tenant only**, platform **Mobile and desktop applications**, redirect URI exactly
  `http://localhost`; **Allow public client flows** = Yes, which device code needs
  ([Desktop app registration](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration),
  [Register an application](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)).
- Where to click for the redirect address and the permissions:
  [Add a redirect URI](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-redirect-uri),
  [Configure access to web APIs](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-configure-app-access-web-apis).
- The port of a localhost redirect URI is ignored when it is matched, so a random free port works. The
  page prefers `127.0.0.1` in general, but the portal's text box does not accept it with `http`
  ([Redirect URI restrictions](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url)).
- PKCE is recommended for all application types, with `S256`
  ([Authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)).
- Device code: 15 minutes to sign in
  ([Device code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code)).
  Microsoft recommends that organizations block it wherever possible
  ([Authentication flows](https://learn.microsoft.com/en-us/entra/identity/conditional-access/concept-authentication-flows)),
  so the browser is the default here.
- Refresh tokens last up to 90 days, are replaced on every use, and the old one is not revoked by that
  use. A password change, an administrator or the user can revoke them at any time; the application must
  then ask for a new sign-in
  ([Refresh tokens](https://learn.microsoft.com/en-us/entra/identity-platform/refresh-tokens)).
- Error numbers mapped by the code (`AADSTS65001` no consent, `AADSTS90094` administrator needed,
  `AADSTS700082` expired, `AADSTS50173` revoked, `AADSTS53003` blocked by Conditional Access and others)
  come from
  [Error codes](https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes).

## MSAL Node token cache

- MSAL Node keeps tokens in memory unless the application gives it an `ICachePlugin` with
  `beforeCacheAccess` and `afterCacheAccess`
  ([Token caching in MSAL Node](https://learn.microsoft.com/en-us/entra/msal/javascript/node/caching)).
- The same page strongly recommends encryption at rest. Microsoft's extension package does it with DPAPI,
  Keychain or libsecret
  ([MSAL Node extensions](https://learn.microsoft.com/en-us/entra/msal/javascript/node/extensions)).
  teams-mcp 1.0 does **not** use it: the cache is a plain file with mode 0600, one per profile. See
  [Security](../../SECURITY.md).
- MSAL Node adds what `deserialize` reads to what it remembers instead of replacing it, so teams-mcp
  empties the memory when the file changed elsewhere. This and the next point were read in the package
  source, not on a page.
- The interactive sign-in of the installed version (7.2.5) uses PKCE with `S256`, a listener on
  `127.0.0.1` and `form_post`.

## Open list: what no page says

1. Whether `GET /chats/{id}/messages` returns a deleted message to a signed-in user after deletion, or
   leaves it out. The code handles a returned one (`deletedDateTime` set); one that is left out cannot be
   reported.
2. Whether an edit or deletion moves `lastMessagePreview`. teams-mcp does not rely on it: it asks every
   watched chat, and says which chats it left out as idle.
3. How soon a new message shows up in List messages. teams-mcp closes its window 5 seconds before the
   server's own clock.
4. Whether `$expand=members,lastMessagePreview` may be combined with `$orderby`. The page lists each part,
   not the combination.
5. The fields inside the `messageReference` attachment of a quoted message. The reply-with-quote page
   shows them in an example only, so the code treats each one as optional.
6. A request id that would make sending idempotent on Microsoft's side. None is documented, so teams-mcp
   keeps its own record.
7. Whether one user-triggered `get_changes` over many chats could be seen as polling. The rule speaks of
   repeating a GET "over and over again".
8. The largest message size. teams-mcp sends at most 4000 characters.
9. The throttling limit of `/search/query` and `/users` for this use. Both honour `Retry-After`.
