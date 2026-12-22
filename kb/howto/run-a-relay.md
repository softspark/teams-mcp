---
title: "Run a Relay"
category: howto
service: teams-mcp
tags: [relay, deployment, docker, tls, reverse-proxy, live-messages]
version: "1.0.0"
created: "2026-12-22"
last_updated: "2026-12-22"
description: "Run the teams-mcp relay behind a TLS proxy, connect a profile to it, watch it, and turn it off again."
---

# Run a relay

With a relay new messages arrive within about a minute, and a timer may ask for them. Microsoft calls it
over the internet; your computer only calls out. What it can and cannot see:
[SECURITY.md](../../SECURITY.md#the-relay).

You need a machine that is always on, a DNS name, and a proxy with a certificate that Microsoft trusts (from
a public authority). One relay serves many users and organizations. It needs little: 256 MB of memory and
1 GB of disk are plenty for some dozen mailboxes.

## 1. Make the mailbox

On your own computer:

```bash
teams-mcp relay set --profile contoso --url https://relay.example.com
```

This makes a mailbox name, an access key, a client state and an encryption certificate, and keeps them in
`~/.softspark/teams-mcp/relay/contoso.json`. It prints one entry with hashes. Only this entry goes to the
relay; it may be sent by mail.

## 2. Start the relay

Work in the directory `relay/` of a copy of this repository, or change `build` in the first file to an image
you built from it. Put there:

- `mailboxes.json`: `{"mailboxes": [ <entry>, ... ]}`, readable by the user with id 1000
- `compose.yml`, a copy of [`relay/compose.example.yml`](../../relay/compose.example.yml)
- `Caddyfile`, a copy of [`relay/Caddyfile.example`](../../relay/Caddyfile.example), with your name in it

```bash
docker compose up -d
curl https://relay.example.com/healthz     # ok
```

With another proxy take care of these points:

- It sets `X-Forwarded-Proto: https`. Without it the owner's calls get `https_required`.
- It **appends** the address of the caller to `X-Forwarded-For`. Otherwise all callers share one limit, and a
  stranger can use it up.
- It answers within 3 seconds and has no login page, bot check or geo filter in front of `/v1/notify/`.
- Port 8080 of the relay is not reachable from outside.
- Its access log, if you keep one, shows mailbox names and handshake tokens, no secrets.

nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    client_max_body_size 4m;
}
```

Optional: let only [Microsoft's addresses](../reference/change-notifications.md#delivery) reach
`/v1/notify/`. The list can change; when it does, notifications stop until you follow.

## 3. Check one switch in Entra

**Enterprise apps** > your application > **Properties** > **Assignment required?** has to be **No**.
Otherwise Microsoft sends no validation token, and the relay refuses the notifications. If the organization
insists on *Yes*, an administrator has to give Microsoft's change tracking service an app role
([facts](../reference/change-notifications.md#validation-tokens)).

## 4. Keep the watcher running

```bash
teams-mcp watch --profile contoso
teams-mcp doctor
```

`watch` creates the subscription and renews it every 30 minutes. It has to run all the time: an hour after
the last renewal Microsoft stops delivering. Run it as a service of your user, for example with systemd in
`~/.config/systemd/user/teams-mcp-watch.service`:

```ini
[Service]
ExecStart=/usr/bin/env teams-mcp watch --profile contoso
Restart=always
RestartSec=60

[Install]
WantedBy=default.target
```

```bash
systemctl --user enable --now teams-mcp-watch
```

Or start `teams-mcp watch --once` every 10 minutes. One watcher per profile; another computer takes over
only with `--replace`.

Was the computer asleep? Then `get_changes` reads what was missed from Microsoft directly, once: at any time
when you ask, once per day for a timer.

## 5. Use it

Nothing changes for the client. A timer may now call `get_changes` with `trigger: "schedule"` every minute.
Use **one** client per profile for that: a mark acknowledges what came before it, and a second client would
notice a gap and catch up.

## Turn it off

| What | How |
|---|---|
| One user | `teams-mcp relay remove --profile contoso`: deletes subscription, key and certificate. Then take the entry out of `mailboxes.json` and restart. The profile works as before, without live messages |
| The whole relay | `docker compose down`. Microsoft stops trying after 4 hours; messages stay in Teams. `docker compose down --volumes` also deletes what waits, encrypted |
| A lost computer | Take the entry out and restart: the key opens nothing any more. Revoke the sessions of the account in Entra |

## When nothing arrives

`teams-mcp doctor` asks the relay and names the reason.

| It says | Do |
|---|---|
| `relay: RELAY_UNAVAILABLE` | Relay or proxy is down |
| `RELAY_REJECTED`, does not know this mailbox | Compare with `teams-mcp relay show`; restart the relay |
| `GRAPH_REJECTED`, could not reach the relay | Microsoft gets no right answer: DNS, certificate, firewall, login page of the proxy |
| `Microsoft sends no validation token` | Step 3 |
| `SUBSCRIPTION_CONFLICT` | Another computer watches this account. Stop it, or `teams-mcp watch --replace` |
| `interrupted` | `teams-mcp watch` does not run |
