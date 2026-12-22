# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), the versions follow
[Semantic Versioning](https://semver.org/).

## v1.0.0 -- First public version

### Added
- **Profiles** -- work in several Microsoft 365 organizations side by side, each with its own sign-in; an id, mark or cursor of one is refused in another
- **Reading** -- `list_chats`, `read_chat`, `search_messages` and `find_person`
- **Changes** -- `get_changes` returns new, edited and deleted messages since a mark; repeating a mark is safe, and scheduled runs keep to the once-a-day limit Microsoft sets for polling
- **Sending** -- `send_message` with mentions, quoted replies, `dry_run` and an idempotency key that never sends twice, also after a crash
- **Channels** -- optional `list_channels`, `read_channel` and `send_channel_message`
- **Sign-in** -- browser with PKCE, or device code; `teams-mcp doctor` says which permission is missing and who can approve it
- **Untrusted data** -- everything written by people in Teams comes back in one marked field, without hidden characters or images that load by themselves
