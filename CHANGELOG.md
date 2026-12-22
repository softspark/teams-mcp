# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), the versions follow
[Semantic Versioning](https://semver.org/).

## Unreleased

### Added
- **Live messages** -- with a relay of your own, new, edited and deleted messages arrive through Microsoft's change notifications within about a minute, and `get_changes` may run on a timer. Without a relay nothing changes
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

### Changed
- No connection to Microsoft is now `NO_CONNECTION`. It was `GRAPH_UNAVAILABLE`, which now means only that Microsoft failed to answer the request
- `list_profiles` adds `approved_by`, `problem_code`, `approval_url` and `left_out_chats`

### Fixed
- An outage or a limit of the sign-in service was reported as `SIGN_IN_FAILED`. It is now `NO_CONNECTION`, `GRAPH_UNAVAILABLE` or `THROTTLED`, and requests to it end after 30 seconds
- `get_changes` went on reading a chat after it was taken off the allowed ones, when a mark was in the middle of a period
- A message that was sent was reported as failed when the disk was full right after it
- An HTTP 408 to a send counts as an unknown outcome
- A changed setting made the server forget a pause Microsoft had asked for
- A failed write could leave an empty file that looked like a finished one

## v1.0.0 -- First public version

### Added
- **Profiles** -- work in several Microsoft 365 organizations side by side, each with its own sign-in; an id, mark or cursor of one is refused in another
- **Reading** -- `list_chats`, `read_chat`, `search_messages` and `find_person`
- **Changes** -- `get_changes` returns new, edited and deleted messages since a mark; repeating a mark is safe, and scheduled runs keep to the once-a-day limit Microsoft sets for polling
- **Sending** -- `send_message` with mentions, quoted replies, `dry_run` and an idempotency key that never sends twice, also after a crash
- **Channels** -- optional `list_channels`, `read_channel` and `send_channel_message`
- **Sign-in** -- browser with PKCE, or device code; `teams-mcp doctor` says which permission is missing and who can approve it
- **Untrusted data** -- everything written by people in Teams comes back in one marked field, without hidden characters or images that load by themselves
