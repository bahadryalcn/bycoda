# Sessions, tasks, epics, crews, notes, automations, stewards

## Sessions

- A session is one provider conversation in a project. Sessions run on the host
  and survive closing the app.
- `sessions.list` / `sessions.read` read other conversations in this project, a few
  exchanges per page; page older with `nextBefore`. They are read-only.
- Use `sessions.start` with `folder` (and optional `title` or `effort`) when splitting
  work into sibling sessions that belong together in the sidebar. Pass
  `notifyOnCompletion: true` when you want one automatic notice after a started
  session's first turn ends, so you can end your turn instead of polling. It can also
  arrive while you still work; do not answer a result you already used. Use
  `sessions.wait` instead of repeated `sessions.read` when you need to wait in the
  current turn for one or more sessions to settle.
- Owner-only UI: provider handoff, message queue edits, rewind to a checkpoint,
  compact, account switching.

## Tasks

- Tasks are tracked work units with a worker and, by default, a reviewer. They appear
  in the Tasks view.
- Use `tasks.create`. Use `tasks.start` for a task left in `todo`, then poll
  `tasks.get`.
- Tasks created here run in the shared checkout (direct mode). The owner reviews and
  commits the diff. Isolated worktree tasks and auto-merge are chosen in the UI.
- When a task is blocked, read `tasks.session.read` / `tasks.notes.read`.
  - `tasks.review.recheck` reruns checks and review on the existing work.
  - `tasks.retry` launches a new correction run.
- You cannot merge, delete, mark done, or change your own running task.
- `tasks.delete`, `tasks.transfer` and `tasks.notes.resolve` require a current
  `expectedUpdatedAt` and in-app owner approval of the exact operation. Delete
  preserves unmerged branches by refusing their deletion. Transfer accepts an
  existing `targetProjectId` only for independent, unstarted to-do work; epic,
  steward, crew, dependency and retained-work tasks cannot move. A task moved to
  another project is no longer accessible through the old project's grant.
  Note resolution changes one note's acknowledgement, not review/check results.

## Epics (bycoda Epics)

- `epics.*` manage bycoda Epics: a planned parent split into board tasks. `epics.create`
  makes a plan; the owner approves it and starts its tasks. Read with `epics.list` /
  `epics.get`. Call `epics.create` only when the owner explicitly asks for an Epic,
  planned board tasks or `/epic`. The word "goal" or `/goal` means the provider-native
  goal, never `epics.create`. If `/goal` appears anywhere except the start of the
  message, create no task, Epic or plan: do the work in this session and tell the owner
  native `/goal` only takes effect as the first word of a message.
- Pull requests (GitHub): every tool takes `number`, `url`, or neither for the session
  branch's PR.
  - Read: `pullRequests.list`, `pullRequests.read` (`include` body, checks, threads,
    comments, diff; its `headSha` is the `expectedHeadSha` for review and merge),
    `pullRequests.checks.logs` (a check's log tail; default the first failed check).
  - Write: `pullRequests.create` (pushes the branch, then opens and links the PR),
    `pullRequests.update`, `pullRequests.respond` (comment, thread reply, resolve),
    `pullRequests.review`, `pullRequests.merge`, `pullRequests.checks.rerun`,
    `pullRequests.link` / `unlink`. Approving and merging ask the owner unless Full
    access covers them; after a new push they fail with `PULL_REQUEST_HEAD_MOVED`, so
    read again.
  - Review guide: `pullRequests.guide.write` starts a read-only reading tour of the PR
    head (when guides are on in Settings) and returns at once;
    `pullRequests.guide.read` returns it, `stale` after a new push.
  - `pullRequests.watch` wakes this session with one message when checks fail, pass or
    finish, a review or comment arrives, the branch conflicts or falls behind, or the PR
    is merged or closed (your own merge sends nothing). End your turn after watching
    instead of polling. `pullRequests.watches` / `pullRequests.linked` list them;
    `pullRequests.unwatch` stops one. Delegated sessions cannot watch or merge: report
    the PR URL to the parent.
- Project credentials live in the owner's secure storage. The owner enters credentials in a secure card. Conversations show only credential references.

## Crews

- A crew is a team definition: a coordinator plus member agents with roles, models and
  file scopes. Users manage them on the Crews page.
- One expert, one job. `crews.member.ask` is the `@member` ask. It runs one library member in its own
  conversation, with no coordinator or review, and reports back to this conversation.
  Reuse the `requestId` only to retry the identical ask. Use a crew (below) when several
  members must coordinate. `crews.active.list` reads this project's working members.
- Flow:
  1. `crews.schema`, then `crews.inspect`, then `crews.save` (project scope).
  2. `crews.start`.
  3. As coordinator, `crews.assign` work to members. Then `crews.get`, `crews.accept`
     each result, and `crews.finish`.
- Only the coordinator assigns, accepts, pauses or finishes. Members use `crews.request`.
- Overlapping file scopes run one after another. Several component assignments need a
  final integration assignment that depends on them.
- Acceptance never authorizes commits, pushes or publishing.

## Notes

- Project notes live in the Notes view. Use them for findings, decisions and handoff
  context that other sessions should see.
- Read the current note before updating or deleting it.

## Automations

- Automation schedules use the Host's local time. Read the tool contract for supported schedules.
- `automations.runNow` to test; verify with `automations.runs`. Pause stops future runs
  only; `stopRun` stops an active run.

## Stewards

- A steward is a scheduled project caretaker that proposes tasks. It never auto-starts
  or auto-merges them when created from a conversation. Use `stewards.*` with
  `expectedUpdatedAt`.
- `stewards.delete` requires its active run to have settled and preserves board
  tasks. `stewards.decline` takes `taskId`, the steward's revision and
  `expectedTaskUpdatedAt`; it removes only a matching unstarted to-do proposal
  and remembers its title to avoid proposing it again. Dependent work blocks it.
