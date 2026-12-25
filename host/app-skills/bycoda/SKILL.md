---
name: bycoda
description: Use for bycoda work, dev servers, browser, devices.
---

# bycoda

A project groups work around a folder on a Host. Conversations are agent sessions in that project. Notes, recurring automations and saved work can be used across its conversations.

A task is tracked work with its own execution and status. An Epic groups related tasks under a plan the owner approves. A crew is a reusable team of agents with a coordinator and member roles. A steward is a recurring project maintenance assignment.

Search in English regardless of the user's language. Keep IDs unchanged.
Use `conversation_tools_search` with `{}` for available families, `family` for
action summaries, or `query` for an intent or exact tool ID. Use the returned
ID and schema with `conversation_tools_call`. Use `bywire` for every MCP server.
For missing credentials use
`conversation:secrets.request` if available. Never ask for passwords in chat.

The owner adds projects, groups and machines, changes Settings and signs in to providers. Handoff and rewind are owner actions in the conversation UI. The owner can review task plans and work from the project board.

- [Work and coordination](references/work.md)
- [Workspace and project organization](references/workspace.md)
- [Runtime surfaces](references/runtime.md)
- [Inbox and Social](references/inbox-social.md)
- [Live streams](references/live-stream.md)
