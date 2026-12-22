---
title: "Live Check List"
category: howto
service: teams-mcp
tags: [live-test, checklist, sign-in, acceptance]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-22"
description: "What a person checks with a real account before a release: sign-in, list, read, changes, search, one message to a chat that person chooses, and the questions Microsoft's pages leave open."
---

# Live check list

All automatic tests run against a fake organization. This list is done by a person, with a real account,
before the first public version and after every change of the Graph calls. It takes about 20 minutes.

Pick one chat where a test message disturbs nobody. A second person, or a second account, helps with step 5.

| # | Do | Expected | Done |
|---|---|---|---|
| 1 | [Register the application](register-in-entra.md), add the profile, `teams-mcp login --profile <name>` | The browser opens, the terminal says `Signed in as ...` | |
| 2 | `teams-mcp doctor` | `OK`, and `works` for `read`, `send` and `people` | |
| 3 | Ask the assistant: "List my latest 10 Teams chats" | The same chats in the same order as in Teams; unread ones marked | |
| 4 | "Read the last 20 messages of \<chat\>" | Text, names, quotes and file names match Teams | |
| 5a | "Set a mark for Teams changes" (`get_changes` without a mark) | `next_mark`, no messages | |
| 5b | In Teams: write a message, edit an older one, delete another. Wait 10 seconds. "What changed since the mark?" | One `new`, one `edited`, one `deleted` | |
| 5c | The same question with the **old** mark | The same three changes | |
| 5d | Add a reaction to an old message, ask again | One change of kind `touched` | |
| 6 | "Search my chats for \<a word from step 4\>" | The message is found | |
| 7 | "Find \<a colleague\>" | Name and address are right | |
| 8a | "Dry run: send 'teams-mcp test' to \<the chosen chat\>" | Chat name and members are right, nothing arrives | |
| 8b | "Send it" | The message arrives once, in your name | |
| 8c | "Repeat the call with the same key" | `already_sent`, no second message | |
| 9 | "Reply to it with a quote, and mention \<a member\>" | The quote is visible, the person is notified | |
| 10 | Restart the client, repeat step 3 | Works without a new sign-in | |
| 11 | `teams-mcp logout --profile <name>`, then ask for the chats | `NOT_SIGNED_IN`. Sign in again afterwards | |
| 12 | Only with several organizations: sign in to a second one, ask for its chats | No chat of the first one appears | |

With a [relay](run-a-relay.md), also:

| # | Do | Expected | Done |
|---|---|---|---|
| 13 | `teams-mcp watch --profile <name>` | `Live since ...` within 20 seconds; `teams-mcp doctor` says `live` | |
| 14 | Set a mark, then repeat 5b; wait a minute, `get_changes` with `trigger: "schedule"` | One `new`, one `edited`, one `deleted`; `source: "relay"` | |
| 15 | Write a message yourself, ask again | Note whether it comes | |
| 16 | Leave `watch` running for three hours | Still `live`, the same `since` | |
| 17 | Stop `watch` for two hours, write a message meanwhile, start it, ask | The message comes with `catch_up: done` | |
| 18 | `teams-mcp relay remove --profile <name>` | `live messages: off`; step 5 works as without a relay | |

## Questions this list answers

Microsoft's pages leave these open ([list](../reference/microsoft-graph-facts.md#open-list-what-no-page-says)).
Write the result into that file:

- Step 3: are members and last messages both there? (open point 4)
- Step 5b: is the deleted message reported? (open point 1)
- Step 9: does `quotes` in `read_chat` show the sender and the text? (open point 5)

For live messages ([list](../reference/change-notifications.md#open-list-what-no-page-says)): step 13 answers
open point 1, step 14 points 3 and 8, step 15 point 2.

When a step fails, note the error `code`, the step and the output of `teams-mcp doctor`. Remove names,
addresses and ids before you share them.
