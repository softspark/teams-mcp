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

## v1.0.0 -- First public version

### Added
- **Profiles** -- work in several Microsoft 365 organizations side by side, each with its own sign-in; an id, mark or cursor of one is refused in another
- **Reading** -- `list_chats`, `read_chat`, `search_messages` and `find_person`
- **Changes** -- `get_changes` returns new, edited and deleted messages since a mark; repeating a mark is safe, and scheduled runs keep to the once-a-day limit Microsoft sets for polling
- **Sending** -- `send_message` with mentions, quoted replies, `dry_run` and an idempotency key that never sends twice, also after a crash
- **Channels** -- optional `list_channels`, `read_channel` and `send_channel_message`
- **Sign-in** -- browser with PKCE, or device code; `teams-mcp doctor` says which permission is missing and who can approve it
- **Untrusted data** -- everything written by people in Teams comes back in one marked field, without hidden characters or images that load by themselves
