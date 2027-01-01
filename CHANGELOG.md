# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), the versions follow
[Semantic Versioning](https://semver.org/).

## Unreleased

### Security
- Sign-in and Graph errors omit `aadsts` and `graph_code`. Microsoft account and assignment failures now return
  `SIGN_IN_FAILED` with “The sign-in failed.” Unknown failures use the same message without a provider code.
- `list_profiles` rejects extra arguments. `get_changes` rejects malformed or overlong pending chat ids and
  positions ahead of the current relay head. Both tools return `INVALID_INPUT`.
- The relay returns HTTP 409 for acknowledgements beyond the queue head. It sends a one-year HSTS header
  for its host and blocks framing with `X-Frame-Options: DENY`.

## v1.0.0 -- First public version (2026-12-27)

The automatic tests run against a fake organization. The [check with a real account](kb/howto/live-check-list.md)
was not finished when this version was published.

### Added
- **Profiles** -- work in several Microsoft 365 organizations side by side, each with its own sign-in; an id, mark or cursor of one is refused in another
- **Reading** -- `list_chats`, `read_chat`, `search_messages` and `find_person`
- **Changes** -- `get_changes` returns new, edited and deleted messages since a mark; repeating a mark is safe, and scheduled runs keep to the once-a-day limit Microsoft sets for polling
- **Sending** -- `send_message` with mentions, quoted replies, `dry_run` and an idempotency key that never sends twice, also after a crash
- **Channels** -- optional `list_channels`, `read_channel` and `send_channel_message`
- **Sign-in** -- browser with PKCE, or device code; `teams-mcp doctor` says which permission is missing and who can approve it
- **Untrusted data** -- everything written by people in Teams comes back in one marked field, without hidden characters or images that load by themselves
- **Live messages** -- with a relay of your own, new, edited and deleted messages arrive through Microsoft's change notifications within about a minute, and `get_changes` may run on a timer.
- **`teams-mcp watch`** -- creates and renews the subscription, handles reauthorization and removal, and changes the encryption certificate
- **`teams-mcp relay set`, `show`, `remove`** -- mailbox, access key and certificate, made on your machine
- **`teams-mcp-relay`** -- the relay, also as a container image to build: it checks Microsoft's signature, keeps encrypted notifications for a limited time, and cannot read them
- **Gaps** -- `get_changes` notices what was missed and reads it once from Microsoft, for a timer within the daily limit
- `list_profiles` and `teams-mcp doctor` say whether messages arrive live, and what to do when not
- **Reactions, pictures and links** -- messages carry `reactions`, `pictures`, the link of each attached file and `web_url`, which opens the message in Teams; chats and search results carry `web_url`, too
- **`read_picture`, `read_channel_picture`** -- fetch one pasted picture: PNG, JPEG, GIF or WebP by its content, at most 10 MB
- **`teams-mcp login --paste`** -- sign in with a browser on any machine and paste the address it ends on, for a server or container. `--json` makes it a conversation of JSON lines for a program
- **Leaving out chats** -- `teams-mcp profile block-chat` and `unblock-chat` (`blocked_chats`): these chats are never listed, read, searched or written to, also when they are among the allowed ones
- **For programs** -- errors of the sending tools carry `delivery` (`not_sent` or `unknown`), `check_only` looks what became of a message without sending, `CONSENT_MISSING` names the permission and who approves it, and `POLLING_LIMIT` and a busy relay carry `retry_after_seconds`
