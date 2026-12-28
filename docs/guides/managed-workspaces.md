# Coding workspaces and delivery

New coding sessions and other writers start in the current checkout by default.
Choose **Worktree** for an independent Git branch and execution directory, or
configure worktrees as the project default. The project remains the same project;
edits, terminals, checks and development servers use the execution directory.
Existing sessions retain their checkout until explicitly migrated.
Clearing a conversation preserves that execution identity, including after restart.
Upgrading also retains current-checkout identity for legacy sessions cleared by
an older app; it does not assign managed ownership to them.

Under the composer, the workspace chip offers two options: **Current checkout**
(work directly in the project on its branch) and **New worktree** (an isolated
copy from the base branch shown as "From <branch>", created on first send). The
branch chip lists **Existing worktrees** to continue in one that already exists.
The project chip shows the project name with "+N" for extra folders; its
**Project** section switches the project of a blank draft, and **Also work in**
adds other projects or folders to this session only.

With **New worktree**, each extra folder that is the root of a Git repository (and
not inside the project) also gets its own worktree on first send. It uses the same
branch name as the project's worktree and starts from that repository's current
branch, and the agent works in these worktrees instead of the live checkouts. The
chip still shows the original project names. Other folders are used as they are. If
any extra worktree cannot be created, the send fails with an error you can retry;
retrying reuses what was already created.

In a session on another machine, the project chip lists that machine's projects, and
**Add folder…** opens that machine's folder browser. Each send carries the chosen
folders; the Host checks that each one is an existing folder on that machine (not a
drive root or home) and refuses the send with an error otherwise. With **New worktree**,
extra folders that are Git repository roots on that machine get their own worktrees on
first send, exactly as above, and a failure is retryable. A folder deleted later is
dropped from what the agent receives. A Host that predates this (capability
`sessions.additionalDirs.v1`) hides the chip and keeps working without extra folders.

This guide describes the integrated managed-workspace workflow. Managed operations
require the connected Host's advertised capability; an older Host shows an update
explanation for those operations. Current-checkout creation remains available.
Failed worktree creation must never send work into main silently.

## Starting and continuing work

Select the intended project and machine. The model resolves an explicit creation
choice before project policy and then the execution Host's default, **Current
checkout**. Existing explicit project policies remain in effect. The same default
applies to tasks, epic tasks, writing automations and steward runs; they can opt
into worktrees through their creation choice or project policy.

The GitHub issue auto-fix template performs branch and publication work only in
a clean Host-assigned managed worktree owned by that automation run. In a current
or shared checkout, another writer's checkout, or unknown ownership, it stops with
`SKIPPED` before branch changes, fetch, edits, commits or push. Select Worktree for
that automation or configure the project policy; existing owner review and
publication permissions still apply. The shared checkout's branch, index and
dirty work remain intact.

## Choosing where a new session works

A new session's hero heading holds a project picker: choose a project, **Add project…**
or **No project** before the first send. The same picker works for drafts on another
machine. The composer's chips choose **Current checkout** or **Worktree**.

- **Previous worktree** appears next to those choices when this project has a recent
  session whose worktree still exists; selecting it reuses that directory.
- **Start from remote** (in the base picker) fetches the base branch's upstream and
  starts the worktree from it, labeled "From main (remote)". Without an upstream it
  starts from the local branch. The choice is remembered per project.
- **Repositories** lists the project's folders. In worktree mode each checked folder
  gets its own worktree on the session's branch ("N repositories"); in current mode
  the chip reads "Also work in". The choice is remembered per project.

While the workspace is created, a progress card shows fetching, creating the worktree
(with the repository count), submodules, setup and starting the agent. **Cancel**
stops creation and removes what it made, including every repository's worktree and the
branches it created. If the Host cannot tell whether Git finished (a timeout), nothing
is removed and Retry recovers the same workspace. Creation needs a Host that supports
it; otherwise you are asked to update. All of this works on remote machines too.

Session branches start as `by/<id>` and are renamed from the first message when
nothing blocks it (no upstream, no pending review); otherwise the first name stays.

In a shared checkout, agents preserve other sessions' changes and keep their own
work uncommitted unless you direct otherwise. An opted-in worktree starts from a
resolved committed SHA and does not copy another checkout's uncommitted work. To
depend on another session, use its committed result and record that dependency.

The composer offers workspace/base selection for a blank session. Settings →
Source Control → Worktrees includes managed workspace policy, retention, storage,
pinning and directory management. **Current checkout** is selected unless an
explicit choice or project policy selects **Worktree**. Current execution does
not require managed-workspace admission. For a worktree, review the selected
execution Host and committed base; missing Host support shows an update requirement.
The quick composer follows the same policy and preserves an explicit
**Current checkout** choice when the project default is Worktree.

Quick composer is available on macOS with **Command+Shift+Space** and on Windows
with **Ctrl+Shift+Space** while bycoda is running. Change or disable its global
shortcut in Settings → Shortcuts → App → Quick Composer.
Enter starts in the background; Command+Enter on macOS or Ctrl+Enter on Windows
also brings the session forward. Project/model selection, attachments and draft,
plan and orchestration modes use the same delivery path. Screenshot capture lets
you select a region; Escape cancels without clearing the prompt or attachments.

In that page, refreshing keeps an unsaved policy draft. If the Host policy changed
meanwhile, choose **Reload** or **Keep my edits** before saving. Saving stores the
whole project override. A badge shows **Following Host defaults** or **Project override**;
Save appears only while there are unsaved changes, and **Reset to Host defaults**
(shown only while an override exists) removes the override. Inventory, policy and
storage each keep their last loaded data with their own Retry when a read fails.
For remote projects, creating and deleting managed directories is unavailable;
listing and reveal still work.

The Worktrees view keeps the selected project and create/refresh actions together.
Its project picker lists the projects of this computer and of every connected computer,
grouped by computer, and searches all of them by name, path or computer. Worktrees,
storage, **Create worktree** and the settings below always belong to the chosen project's
own computer. Projects of a computer that does not answer stay listed as unavailable.
For worktree rows on connected machines, **Delete worktree** opens a fresh review
from the owning Host when it supports remote removal. The Host checks the same
checkout again before deleting. Close active agents and terminals before retrying.
If the Host cannot verify usage, it stops the removal. When no desktop has
been connected to that Host for two minutes, a clean worktree (no changes, no
untracked or ignored files) is removed without that check, and Git still
refuses anything it would have to force. Older Hosts show the existing remote
removal notice.

On a dedicated Linux server, the system administrator can set
`BYCODA_HEADLESS_WORKSPACE_ROOT=/var/lib/bycoda/workspaces` in the execution
Host's systemd **system** service. Run the foreground Host directly under a
dedicated non-root `User=` with a `nologin` or `false` login shell. Create the
workspace root owned by that account with mode `0700`. Keep the main checkouts,
linked worktrees and their Git common directories inside it. Use local storage
exclusive to the service. A checkout mounted, exported or otherwise accessible
to another desktop is outside this deployment contract.

This setting declares that the account runs only the Host and its headless
children. Keep native desktop applications and other services on separate accounts.
The Host checks physical paths and Linux process ownership before a removal.
Use the machine's normal PID namespace and full procfs view. Nested mounts,
visible bind aliases, and shared network filesystems cannot establish private
workspace storage.
An unrelated process running as that user, a disconnected desktop previously
observed by the Host, or an unreadable ownership check blocks headless removal.
The existing review, dirty-file, terminal, agent and managed recovery checks
still apply. Ordinary desktop and user-service installations retain native
desktop confirmation.

Managed rows show the conversation title when available, otherwise the branch name.
Expand **Details** for the exact folder, branch, workspace ID and owner. Review and
directory actions keep their existing ownership checks. **Workspace policy** holds
creation defaults, pinning, retention and storage limits; expand only the settings
you need. The storage summary stays visible even when policy settings are closed.
Refreshing worktrees rereads storage usage without discarding unsaved policy changes.

New managed directories require known usage within the directory budget and enough
free disk space. **Unknown** is not zero: an unreadable folder or an unrecognized
filesystem entry can keep creation blocked even when the disk has plenty of free
space. Storage accounting skips recognized symbolic links and Windows junctions
without reading their targets; linked external content is not charged to directory
usage. Cleanup keeps its stricter link checks. If a refresh still shows unknown
usage, check access to the reported workspace root rather than raising the budget.

If the bundled local Host update is waiting for active sessions, the composer
explains that it will install automatically after those sessions finish. You can
wait for the update, install it at once with **Update host now** in Settings →
Devices & sharing (after confirming that running sessions and shells are interrupted), or
choose **Use current checkout** for this draft. An explicit
**Current checkout** choice works with older local and remote Hosts through the
existing creation path. A choice or project policy resolving to **Worktree** keeps
the update requirement and never silently switches to the project checkout. After
the Host reconnects or advertises updated capabilities, the workspace check refreshes
automatically without clearing the draft or requiring Retry.
The source includes these controls, but the installed app must still be compared
with its build stamp. The separate mobile repository is inventoried read-only in
`.agents/skills/feature-mobile/SKILL.md`; its source is not included in this branch.

The authenticated Host also resolves policy for older and direct clients: an
omitted workspace choice uses the current checkout unless project policy selects
a worktree. Handoffs and second opinions follow the same policy, including in
plain folders. A Current contextual session from a managed source uses the project
checkout; other Current sources retain their selected checkout. If first-send
preparation fails temporarily, Retry reads the policy again and preserves the
original workspace choice and request. Interrupted legacy
tasks retain their recorded branch and directory outside automatic lifecycle
ownership until explicitly migrated.
Epic final reviews retain their authoritative execution identity across
interruptions. A changed registered workspace or later owner run blocks the
affected review instead of consuming another run's result.

Local lead-run workers pin the selected lead's committed SHA, branch and directory
at preparation. They retain that baseline on retry even when the lead advances.
Owner-approved delivery must enter the saved lead target before acceptance; a
delivery to the integration branch alone does not satisfy a different lead target.
An unresolved or detached lead is an error, with no integration fallback.

In an assigned managed worktree, the worker commits its own coherent changes on
its assigned branch. Review the branch and execution path before starting an
independent writer. Managed parallel writers use separate owned workspaces.
Feature cards describe affected surfaces; live feature claims coordinate ownership
across branches.

## Reviewing and delivering a result

Finished means implementation and its checks are ready for review. It does not
mean merged, installed or released. Review commits, paths, checks, screenshots and
blockers. Delivery review binds the source and target SHAs, workspace revision
and target working-state fingerprint. Changed source or target requires a fresh
review; stale approval cannot apply to a new result.

Only the authenticated owner UI authorizes integration merge, push or PR
publication. Persistent automatic-merge preferences need renewed approval. The
task UI separates completion, finalization, approval, delivery and artifact state.
Use **Review changes** on the managed directory or task result to inspect delivery.
In chat, workspace checks run in the background. Workspace actions and any
status error with **Retry workspace** appear below the message box.
Agent requests cannot provide owner approval. A successful push followed by PR failure retains its push
receipt; inspect/reconcile the same operation before retrying.

Unrelated dirty target files are preserved. Overlapping staged, unstaged,
untracked or renamed paths block delivery. Resolve them with the owner; never
auto-stash, reset, clean or commit somebody else's files.

## Keeping and retiring directories

Workspace lifecycle and directory presence are separate. Default retention is
Never while active, 14 days for idle unfinished work, 7 days after finishing or
explicit abandonment, and immediately after verified merge. Every configurable
period supports Never; pinning disables automatic removal. Inactivity alone does
not abandon work.

Directory removal preserves the conversation, branch and recovery refs. Resume
rematerializes the retained branch. Dirty, unknown, locked or in-use state blocks
automatic removal. Removing a directory is separate from deleting a conversation
or branch. Unknown directories and main are never automatic cleanup targets.
On Windows, dependency links must be detached without following their targets;
unsafe links and blocked handles leave a recoverable blocked operation.

Unsaved files open in a connected desktop block removal: save or close them
first. Uncertain prior process leases require explicit reconciliation, even after
their process appears old. Unsaved editor text is kept as a local draft copy, so
removing a worktree never discards it.

Finished sessions expose Delete directory directly. The same guarded removal
preview and activity checks apply; the conversation, unmerged branch and recovery
refs remain available.

Managed directories can live beneath system path aliases such as macOS `/var`
and `/tmp`, or an equivalent linked ancestor on Windows or Linux. Git identity,
rewind and cleanup use the canonical directory. A link at the removal boundary
or inside the workspace still blocks traversal; approved dependency links are
detached as entries and their targets remain untouched.

The default directory budget is 50 GiB, warning at 80%, with 20 GiB minimum free
space. Recovery archives are counted separately. Pressure can accelerate only
already eligible safe cleanup. If that is insufficient, new materialization
pauses; it does not discard dirty work or unmerged branches. If storage cannot be
measured, new worktrees also pause until a refresh succeeds.

A managed folder deleted outside bycoda counts as 0 bytes and is listed as
**Missing folder** in **Settings → Source Control → Worktrees**. Its **Remove record** action
retires the missing directory; the branch and conversation stay. A
record still marked active whose folder is gone is closed first, after you
confirm. The Host can retire that record without filesystem cleanup even when
old editor reports remain held. Editor drafts, recovery data and the Git
registration stay intact; running providers, shells and other execution still
block retirement. A workspace whose creation was paused before Git ran (no folder, branch
or registration) is retired the same way instead of retrying on every Host start.

Each worktree row shows its actions inline: Review changes, Reveal folder, Pin,
Delete and Details. After you confirm a deletion the dialog closes, the row shows
**Removing directory…** and a notification reports the result, so other work
continues meanwhile; large folders on Windows can take minutes.

**Pin workspaces** in the project policy protects every managed directory of that
project from automatic cleanup, not only ones created after the change.

## Rewind and Undo

Worktree sessions normally run directly in their own folder and branch, without
per-turn Git snapshots, managed-turn admission locks or exact-capture provider retirement.
**Settings → Source Control → General → Exact Git rewind** is off by default.
The setting applies to new turns on this computer's execution Host and is shared
by desktop-native and Host-owned sessions. It is persisted on that Host in
`managed-workspaces/exact-git-rewind.json`, outside project checkouts. Remote
Hosts retain their own policy. Unavailable policy disables the full Git capture
path so ordinary work can continue; Settings shows a retryable read error.
With the setting off, old unfinished exact-rewind turns do not block new turns,
and the Host does not advertise `sessions.git-rewind*` capabilities.
Lightweight worktree sessions keep their provider warm between turns and park it
after five idle minutes. Explicit stop or ownership transfer still releases it.
An updated Host confirms desktop provider retirement before continuing the
conversation on another device. An unreachable desktop or unconfirmed process
exit leaves the transfer blocked with a retryable reason. Older Hosts keep the
previous immediate-release behavior.

Every completed user message offers **Edit from here** in its message actions.
Confirm the dialog to rewind chat to before that exact message and return its
prompt and attachments to the composer without sending them. Files stay as they
are. An unsent draft is kept: it follows the returned prompt after an empty
line, with its files, quotes and results. Commands and skills in the returned
prompt then stay visible as text but do not run, so they cannot act on the
draft. The first character of each is shown as code, for example `` `/`epic ``.
To run one, remove the backticks.

Notes, Inbox items, second opinions, handoffs and CI context do not return to the
composer. The dialog names them before you confirm. **Edit last message** is not
offered for a message that has one of these.

Turn on **Also revert file changes** to also restore this session's recorded edits from
the selected message onward. Created files are removed. Files changed by another
writer are skipped and listed in a notice. Earlier Git commits and the index are
preserved; restored contents appear as working-copy changes. This bounded file
history works with Exact Git rewind off, in both Current checkout and Worktree
sessions. Older, pruned or incomplete provider history disables the file option with a reason while
keeping conversation-only editing available. Remote file restoration requires
an updated Host advertising `sessions.edit-from-here.v1`.

When Bycoda cannot record the files before a turn, for example because Git does not answer, the
turn still runs and a line in the conversation says that its file changes may not be possible to
undo, with the reason.

The exact-rewind workflow below applies only when Exact Git rewind is on.

Managed Git rewind restores the selected accepted user boundary's conversation,
branch HEAD, index and working copy together. Preview shows affected commits and
paths and capture blockers. Unsupported or incomplete capture cannot promise an
exact rewind. Settle provider execution and shells first.

Apply uses a short-lived reviewed plan, revalidates state, and preserves rescue
HEAD/index/worktree and transcript state before restoring anything. Changed
external state blocks the operation. Undo requires a fresh preview against that
rescue state; it does not overwrite later work blindly. Interrupted operations
block further writes until reconciled. Neither rewind nor Undo rewinds an already
merged integration branch or force-pushes published history.

Managed Host sessions use the bycoda-owned Git transaction when
`sessions.git-rewind.v1` is advertised; missing support leaves the operation
unavailable. Complete live execution and crash recovery remain separate
acceptance checks. Reload discovers authoritative
operation state before recovering Undo. A timeout retains the existing operation
and write fence; it does not authorize retrying Git restoration blindly.
Native intent is saved before Host preparation. Restart reconciliation looks up
that same idempotency key, including when the app exited before saving its local
rescue record. An interrupted restore can reclaim only its own journaled Git
index lock after proving the former process dead and validating the restore
state. Unrelated Git locks remain protected.
If preparation was rejected before creating any Host operation, authenticated
reconciliation records a durable cancellation for that key before releasing the
native intent. Request a fresh preview afterward. Delayed requests with the old
key cannot recreate it; uncertain outcomes continue to hold the fence.
An expired preview explains why applying is disabled. Close it and request a
fresh preview before continuing.
Per-file checkpoint review/Undo remains a separate operation with shared-work
and HEAD-change guards.

## Knowing which build is visible

Before reporting a screenshot as a new defect, compare requested source with the
displayed app and responsive Host identities. A semver match or completion before
capture time does not prove inclusion across worktrees. Unstamped builds report
source identity unknown. General settings shows a compact source stamp and
copyable build details. Different source fingerprints at the same commit are
different builds; a dirty HEAD alone cannot prove that committed source was
included. `pnpm build:status` provides bounded, read-only comparison
of source, manifest, native and responsive Host identities without starting or
updating services. Isolated development uses `pnpm dev:native` with leased ports,
separate Host/desktop data and a copied run executable; `pnpm dev:shot` captures
source-stamped native evidence. A browser fixture is labelled separately.
See [Local updates](../local-update.md) for owner-directed packaging/installation
and [Managed workspace contracts](../reference/managed-workspaces.md) for RPCs,
recovery and the integration acceptance inventory.
