---
name: bycoda
description: Use for bycoda work, dev servers, browser, devices.
---

# bycoda

A project groups work around a folder on a Host. Conversations are agent sessions in that project. Notes, recurring automations and saved work can be used across its conversations.

A task is tracked work with its own execution and status. An Epic groups related tasks under a plan the owner approves. A crew is a reusable team of agents with a coordinator and member roles. A steward is a recurring project maintenance assignment.

Find action contracts with `conversation_tools_search`. Use the returned Hub
ID and schema with `conversation_tools_call`.

The owner adds projects, groups and machines, changes Settings and signs in to providers. Handoff and rewind are owner actions in the conversation UI. The owner can review task plans and work from the project board.

- [Work and coordination](references/work.md)
- [Workspace and project organization](references/workspace.md)
- [Runtime surfaces](references/runtime.md)
- [Inbox and Social](references/inbox-social.md)
- [Live streams](references/live-stream.md)
