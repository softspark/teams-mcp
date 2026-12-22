---
title: "Change Notification Facts Behind Live Messages"
category: reference
service: teams-mcp
tags: [microsoft-graph, change-notifications, subscriptions, encryption, webhooks, lifecycle]
version: "1.0.0"
created: "2026-12-22"
last_updated: "2026-12-22"
description: "Every Microsoft fact the relay and teams-mcp watch rely on, each with its Microsoft page, where the pages disagree, and what they do not say."
---

# Change notification facts behind live messages

All pages were read on 2026-12-22, Graph version v1.0 unless noted. When a page and this file disagree,
the page wins: correct this file and the code that cites it.

Short names used below:

| Name | Page |
|---|---|
| Messages | [Notifications for messages](https://learn.microsoft.com/en-us/graph/teams-changenotifications-chatmessage) |
| Webhooks | [Receive change notifications through webhooks](https://learn.microsoft.com/en-us/graph/change-notifications-delivery-webhooks) |
| Resource data | [Change notifications with resource data](https://learn.microsoft.com/en-us/graph/change-notifications-with-resource-data) |
| Lifecycle | [Lifecycle notifications](https://learn.microsoft.com/en-us/graph/change-notifications-lifecycle-events) |
| Overview | [Change notifications overview](https://learn.microsoft.com/en-us/graph/change-notifications-overview) |
| Subscription | [subscription resource](https://learn.microsoft.com/en-us/graph/api/resources/subscription?view=graph-rest-1.0) |

## Subscription

- `/users/{id}/chats/getAllMessages` covers "all chats a particular user is part of" and works with
  delegated `Chat.Read`; personal accounts are not supported (Messages;
  [Create subscription](https://learn.microsoft.com/en-us/graph/api/subscription-post-subscriptions?view=graph-rest-1.0)).
  No permission beyond those of 1.0 is needed.
- Longest life for chat messages: 4320 minutes, three days. Less than 45 minutes becomes 45 (Subscription).
- More than one hour needs a `lifecycleNotificationUrl` (Messages). It cannot be added later (Lifecycle).
- `clientState` has at most 128 characters (Subscription), `encryptionCertificateId` too (Resource data).
- 10 subscriptions per user for all chats of a user, 10,000 per organization (Overview).
- The same `changeType` and `resource` again is refused with `409 Conflict` (Create subscription).
- Creating returns 201, [renewing](https://learn.microsoft.com/en-us/graph/api/subscription-update?view=graph-rest-1.0) 200,
  [deleting](https://learn.microsoft.com/en-us/graph/api/subscription-delete?view=graph-rest-1.0) 204.
  Renewing one that is gone returns 404: make a new one.
- [Listing](https://learn.microsoft.com/en-us/graph/api/subscription-list?view=graph-rest-1.0) with a delegated
  token shows the subscriptions of this application for the signed-in user, with `notificationUrl` and
  without the value of `clientState`.
- Limits per application and organization in 20 seconds: 500 writes, 25 lists
  ([Throttling limits](https://learn.microsoft.com/en-us/graph/throttling-limits)). teams-mcp stays far below.
  These two numbers were read through a summary of a very long page; look again before relying on them.

## Handshake

Microsoft sends `POST {url}?validationToken={token}` with `text/plain` to **both** addresses before it
creates the subscription. The answer is `200`, `text/plain`, with the URL-decoded token, within 10 seconds.
"Microsoft Graph never sends any value containing HTML or JavaScript code" (Webhooks). The relay therefore
refuses to echo `<`, `>` and control characters.

## Delivery

- Any 2xx within 3 seconds counts; `202` when the work is done later. Otherwise Microsoft repeats for up to
  4 hours with growing pauses. A 5xx asks for that (Webhooks).
- More than 10 % answers over 3 seconds in 10 minutes: an endpoint is "slow" and gets everything 10 minutes
  later. More than 15 % over 10 seconds: "drop", and what is dropped is lost (Webhooks). The state counts
  answer times, not refusals.
- One POST can carry notifications of several subscriptions (Webhooks).
- Delay of chat message notifications: under 10 seconds on average, at most 1 minute (Overview).
- **The authorization of a subscription "generally expires within 1 hour".** Afterwards nothing is delivered;
  renewing refreshes it (Webhooks). So `teams-mcp watch` renews every 30 minutes with a new access token,
  although the subscription itself lives longer.
- Senders: 20.20.32.0/19, 20.190.128.0/18, 20.231.128.0/19 and 40.126.0.0/18 on TCP 443 in the public cloud
  ([Additional endpoints](https://learn.microsoft.com/en-us/microsoft-365/enterprise/additional-office365-ip-addresses-and-urls)).

- `resource` of a notification is "the URI of the resource that emitted the change notification relative to
  `https://graph.microsoft.com`"
  ([changeNotification](https://learn.microsoft.com/en-us/graph/api/resources/changenotification?view=graph-rest-1.0),
  2026-12-22). The sample for a chat message has `chats('19:...@unq.gbl.spaces')/messages('1612289765949')`:
  no leading slash, nothing encoded (Messages, 2026-12-22). teams-mcp decrypts only what names its chat this way.

## Encryption

From Resource data:

1. Find the certificate by `encryptionCertificateId`.
2. Unwrap `dataKey` with RSA-OAEP. The C# and Java samples use SHA-1 for it.
3. HMAC-SHA256 over the **decoded** `data` with that key has to equal `dataSignature`. If not, "assume the
   payload is tampered with, and don't decrypt it".
4. Decrypt `data` with AES-256-CBC, PKCS7, IV = first 16 bytes of the key.

The certificate: RSA, 2048 to 4096 bits, Base64 of X.509 with the public key only. Self-signed is fine:
"Microsoft Graph doesn't verify the certificate issuer". After a change the old one may still be used for a
while, so the old private key has to stay.

## Validation tokens

From Resource data, checked by the relay for each notification with content:

- `validationTokens` stands next to `value`. RS256, keys from
  `https://login.microsoftonline.com/common/discovery/v2.0/keys`, not ended, `aud` = the application id.
- The caller is `0bf30f3b-4a52-48df-9a82-234910c4a086`, in `appid` (version 1.0) or `azp` (version 2.0).
- Issuer: `https://sts.windows.net/{tenant}/` in the samples,
  `https://login.microsoftonline.com/{tenant}/v2.0` in the version 2.0 example. The relay accepts each only
  with its version.
- **The enterprise application needs `appRoleAssignmentRequired` = `false`** ("Assignment required?" = No),
  or Microsoft's change tracking service principal needs an app role in it. Otherwise "the notification
  payload will contain a `null` validation token", and the relay refuses it.
- Keys: refresh about every hour and for an unknown `kid`, there at most every 5 minutes; keep the last good
  ones when Microsoft cannot be reached
  ([Signing key rollover](https://learn.microsoft.com/en-us/entra/identity-platform/signing-key-rollover)).
  A key names the organization it may sign for, or a placeholder
  ([Access tokens](https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens)).

## Lifecycle

- `reauthorizationRequired`: access token or subscription about to end, or approval withdrawn.
  `PATCH` with a new `expirationDateTime` reauthorizes and renews in one step. "Be ready to handle
  authorization challenges from once every few minutes"; never mix `/reauthorize` and `PATCH` within 10
  minutes. teams-mcp uses `PATCH` only.
- `subscriptionRemoved`: applies to Teams messages. Make a new subscription; what happened in between is lost.
- `missed`: listed for Outlook only. teams-mcp treats it as a gap all the same.
- The sample of a lifecycle notification has no `validationTokens` (all: Lifecycle).

## Where the pages disagree

| Question | One page | Another | What teams-mcp does |
|---|---|---|---|
| Can `PATCH` change the certificate? | Resource data: yes | Update subscription: only `expirationDateTime` and `notificationUrl` | Tries it, checks `encryptionCertificateId` in the answer, else makes a new subscription |
| Is something lost while the authorization has ended? | Webhooks: repeated for 4 hours, delivered after a refresh | Lifecycle: "are lost" | Counts it as a gap |
| Is `clientState` required? | Webhooks: yes | Subscription: optional | Always sends it |
| `dataSignature` in `encryptedContent` | Resource data: present | Missing in the sample of Messages | Refuses a notification without it |

## Open list: what no page says

1. Whether v1.0 delivers `/users/{id}/chats/getAllMessages` with content for a delegated subscription. The
   permission tables of v1.0 list it; the sample on Messages posts to `/beta`.
2. Whether messages the user sends are delivered too. The code accepts both.
3. What a deletion contains. Without content teams-mcp reads that one message from Microsoft; if it is gone,
   the deletion cannot be reported.
4. Order and repetition of notifications, and whether a repeated POST has the same bytes. The relay drops
   equal ones, teams-mcp compares message and version.
5. The largest notification. The relay takes 2 MB per POST (`RELAY_MAX_BODY_KB`); a larger one would be lost
   without a trace after 4 hours, but shows in the log as `too_large`.
6. How to verify a lifecycle notification beyond `clientState`. teams-mcp only takes it as a hint to ask
   Microsoft.
7. Whether Microsoft checks the dates of the certificate. It is valid for two years and replaced after half
   a year.
8. Whether `lastEditedDateTime` and `lastModifiedDateTime` are equal after an edit. Up to 5 seconds apart
   count as `edited`, more as `touched`.
9. What `resource` holds for a subscription to `/users/{id}/chats/getAllMessages`. The pages have no sample for
   it. With another form than `chats('...')/messages('...')` every notification would count as refused, and
   changes would come only from reading Microsoft directly.
