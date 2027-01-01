---
title: "The Relay"
category: reference
service: teams-mcp
tags: [relay, http-api, settings, limits, storage]
version: "1.0.0"
created: "2026-12-22"
last_updated: "2027-01-01"
description: "What the relay of teams-mcp stores, its settings, HTTP interface, limits and log."
---

# The relay

A small HTTP service that takes Microsoft's encrypted notifications in and hands them to their owner. It has
no key to read them. Source: `src/relay/`, image: `relay/Dockerfile`, start without a container:
`teams-mcp-relay`. How to run it: [Run a relay](../howto/run-a-relay.md).

Relay responses include `Strict-Transport-Security: max-age=31536000` (one year for this host)
and `X-Frame-Options: DENY`, including on errors.

## Mailboxes

One mailbox per user and organization, listed in one JSON file
([example](../../relay/mailboxes.example.json)). `teams-mcp relay show` prints the entry. It holds SHA-256
hashes of two random 256-bit secrets, so the file opens nothing. Restart the relay after a change.

## Settings

| Variable | Meaning | Default |
|---|---|---|
| `RELAY_MAILBOXES_FILE` | List of mailboxes | `./mailboxes.json`, in the image `/config/mailboxes.json` |
| `RELAY_DATA_DIR` | The only thing the relay writes to | `./relay-data`, in the image `/data` |
| `RELAY_HOST`, `RELAY_PORT` | Where it listens | `127.0.0.1`, in the image `0.0.0.0`; `8080` |
| `RELAY_PROXY_HOPS` | Proxies in front that add to `X-Forwarded-For`. `0`: none, and calls without TLS are accepted; for tests only | `1` |
| `RELAY_MAX_AGE_HOURS` | A notification is deleted after this time | `72` |
| `RELAY_MAX_ITEMS`, `RELAY_MAX_MAILBOX_MB` | Per queue; the oldest leave first | `2000`, `32` |
| `RELAY_MAX_BODY_KB` | Largest POST | `2048` |

A wrong value keeps the relay from starting; the log names it.

## For Microsoft

`POST /v1/notify/{mailbox}/messages` and `.../lifecycle`.

| Answer | When |
|---|---|
| `200` with the token | Handshake (`?validationToken=`) |
| `202` | Every item is authentic and stored |
| `400`, `403` | Wrong form; wrong client state, organization or validation token. Nothing of the POST is stored |
| `503` | An authentic item of a subscription not registered yet, or Microsoft's keys cannot be read: try again |

## For the owner

`Authorization: Bearer <key>`, and `X-Forwarded-Proto: https` from the proxy.

| Call | Does |
|---|---|
| `GET /v1/mailboxes/{mailbox}/messages?epoch=&after=&limit=` | Items after a position. Does not delete. `floor`: everything up to it is gone; `head`: newest number; `more` |
| `DELETE .../messages?epoch=&through=` | Acknowledges: deletes up to that number |
| `GET`, `DELETE .../lifecycle` | The same for lifecycle notifications |
| `PUT .../subscriptions` `{"ids": []}` | The subscriptions to accept, at most 5 |
| `GET .../status` | Waiting items, and counts of refused requests by reason since the start |

A DELETE with a different epoch or a position beyond the queue head returns HTTP 409 and deletes nothing.

An acknowledged item is never handed out again. One that was fetched but not acknowledged is, because the
reader may have crashed. `epoch` changes when the storage was lost; positions of another epoch count for
nothing. `GET /healthz` answers `ok`.

## Limits

Per minute: 60 faults and handshakes per address and mailbox, 1200 notifications and 240 calls of the owner
per mailbox. 32 bodies at once, 256 connections, 10 seconds per request. An IPv6 /64 counts as one address.

## Storage

One file per waiting notification, written and flushed before Microsoft gets its `202`. Content stays
encrypted; client state and tokens are not stored. Not encrypted: ids of subscription, chat and message, the
kind of change, the time. One process per data directory; there is no shared storage for several.

## Log

One JSON line for start, stop and refusals, the latter once per reason and minute. No payload, id of a chat
or message, key or address.
