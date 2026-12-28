# Sidebar footer decision provenance

## Session row density and provider history

Owner decision, 2026-12-02:

> daha compact olsun tek tooltip te gösterelim ayrıca buna tıklanmasın bence

Provider avatars are passive. Standard uses two lines and Detailed uses three
for local and remote sessions. Session details use one tooltip and show provider
names for history.

## Settle instead of close

Owner decision, 2026-11-08:

> I think we should fully move to the reference app's approach, settle (translated)

Sessions follow the reference app's settle model instead of the earlier close/reopen lock.
Settling is a list state owned by the Host lifecycle record: settled sessions move
to the Settled group, stay writable and become active on their next message. A
settle requested during a turn applies when it ends; a failed turn or queued
follow-up leaves the session active. Idle sessions auto-settle after a Host
setting (default three days) unless pinned, archived, running, queued, waiting
for input or un-settled since their last message. Settling never changes archive,
pin, folders, reminders or linked tasks.

## Delegated conversation visibility

Owner decision, 2026-11-06:

> you currently open advisors as a session in the session list too; you need to fix this as well. Look at how Claude does it and let us manage this in bycoda in a similar and better way. (translated)

Advisors and subagents belong to their verified parent's activity panel. Ordinary
conversation lists, search and workspace tabs exclude them. This is presentation
policy: child execution, approvals, questions, drafts and completed history remain
available through their original owners.

2026-10-27, interactive reference session `064a143a-3f73-4dc2-bad5-2ad397af3d41`,
as recorded in the previous sidebar card:

> in bycoda I want the update and this to appear at the same time; at the bottom left, after updating, if it was not dismissed it should stay. (translated)

The repository link and update notices can coexist. Preserve version-scoped
repository dismissal, the remaining available-update action and explicit dismissal
of installed-update notices. Reading release notes is not dismissal. This is
historical behavior provenance, not permission to install or publish an update.

## Transcript conversation layout

Owner decision, 2026-11-05, confirming the 2026-11-04 Emir chat direction. Recorded decision: agent and coding sessions use the transcript layout. It has a full-width reading column, user prompts as distinct blocks, and tool and command steps as single-line summaries with details on demand. Active work and approvals stay visible. It has no bubbles and no alternating alignment. The messaging layout is recorded in feature-assistant decisions.

Superseded in part by the shared UI standard, owner decision 2026-11-15. The user prompt
is a borderless, quiet, right-aligned bubble (`--ui-message-bubble`,
popup radius, max ~80%); agent text stays full width without a bubble. The "chat" layout stays the
default. Rule text: `src/features/sessions/ui/AgentTranscript.tsx` (user message block),
`src/shared/ui/MessageTimeline.tsx`.

### Calm transcript

Owner decision, 2026-12-24, after three previews, source: owner chat:

> sütun olsun, diğerleri de evet, uygulamaya geç

Recorded decision:

- The reading surface defaults to Column, the chat width to 52rem and reply text to 15/14 of the
  interface body. The settings stay; a saved choice wins. The first width was 45rem; the owner found
  it too narrow the same day ("comfortableda 720px çok az kalmış gibi duruyor").
- Short plain progress notes (`isProgressNote`) stay visible while a turn runs and fold into its
  work line once it settles. A question, a list, a table, code or a long message stays in the reply.
- The work line names how long and what; the model lives in the reply's receipt, always visible.
- A group of steps stays folded while it runs too ("default kapalı gelsin bence açık gelmesi çok
  önemli değil", 2026-12-25). A step waiting for approval, a search match, or output the reader
  already opened keeps it open. Its line names the call in flight and settles to the totals
  ("aktif son işlemi belirtebilir ana yazıda").
- Cut text ends in an ellipsis (`markCutText`), never in a sentence that explains the limit.
- Steps have no rails. The lead mark is the outcome, and red is only on a failed step's mark and
  result.

Earlier messages in the same chat set the counted layouts:

> alt ajanlarda bazen kart bazen listeyi ben istedim sayısına göre gösteriyoruz. kart gösterimi kalsın

> küçük resim işini eklerin sayısına göre düzenliyebilirsin. [...] Alt ajan liste gösteriminde ikon model adı yok gibi bunada bakmak gerekiyor

Recorded decision: two, three, four and six subagents are cards and every other count is a list
(`subagentGroupLayout.ts`). A list row always shows the provider icon and the model name, under the
run's name when the pane is narrow. Sent images and files are laid out by their count
(`UserAttachmentItems`).

## Project session list order

Owner decision, 2026-11-07:

> okay, but if interrupted, failed or done, these are actions and need to go to the top. If there are drafts they can stay on top too. It may become hard to find things, so please think about that as well. (translated)

Unpinned rows outside folders always follow last activity; a saved `loose` order is
not applied, so an old drag cannot freeze the list. Pins and folders keep their
hand-made order. Inside every group, status leads: input or approval, then failed or
interrupted, then unseen finished, then working, then drafts. Failed, interrupted and
draft rows lift only within three days of their last activity. The open row keeps its
Done place until the user leaves it, and a row being typed in does not move.

## Settled shelf cleanup

Owner decision, 2026-11-09, asking for automatic cleanup and bulk actions on the
Settled shelf:

> let's do these missing operations too, I think they are all very important features (translated)

The Host may archive a session that stayed settled past the owner's opt-in
**Archive settled after** window (off by default). Pinned, running, queued, waiting
and since-woken sessions stay; archiving is reversible from Archive. The Settled
group's menu offers Archive all (confirmed) and Delete all for the sessions it
lists; Delete all keeps the existing delete owner and its confirmation. Permanent
deletion never runs automatically.

## Last sessions history and grouping

Owner decision, 2026-11-28, on the cross-project Last sessions list:

> pinned first, then projects, then no project, then settled; we can still show one week (translated)

Last sessions pages the native history instead of scanning it: project groups, the flat
list and the Settled shelf each load by keyset page as their end scrolls into view, headers
use native counts, and a revision counter that ignores transcript-only saves drives refresh.
Follow-up the same day:

> load while scrolling, settled and normal ones alike; I have many projects (translated)

The seven-day window is only the default time filter for the project groups; Today,
30 days and All time remain available. Pinned conversations and the Settled shelf list every age. Grouping
by project is the default; settling moves a row to the shelf instead of hiding it,
and a pinned row stays in Pinned. Pins and settle state are the ones each
project list shows.

Owner decision, 2026-11-28, on the combined list's header and project rows:

> 42 is the total session count and it gets mixed up with the number actively running; no
> need to show it (translated)

The pane is titled All sessions; the rail section that previews the last N rows keeps
Last sessions. Project headers show state marks only, never a total, taken from the
same row status as the session rows (failed outranks interrupted and needs input); Pinned and Settled
keep theirs. The header action reads New session and still asks for the owning project.

Owner decision, 2026-11-30, on a project that exists on two computers:

> The same project is on two PCs. The session list looks only half shared. When I click a
> session that was started on the other PC, the whole list changes. These lists should be
> shared. I may want to continue on one PC what I started on the other. (translated)

The list depends only on the set of unlocked copies, never on which session or copy is
selected; selecting a row sets the header, Explorer and Source Control. Continuing means
opening the session and sending to its owning computer; moving work between computers is not
part of this. "New session" starts on this computer's copy when the project has one and it is
unlocked, otherwise on the open copy; the Run on picker is unchanged. Archive all and Delete all
on the shared Settled shelf cover every computer's rows, each going to the Host that owns it,
with one confirmation that names the count per computer; running sessions and unreachable
computers are skipped, not counted.

Owner decision, 2026-12-28, replacing the desktop-only arrangement of 2026-11-30:

> Store session folders and manual order on the Host. (translated)

Each Host owns the arrangement for its conversations. Collapse stays per device.

Owner decision, 2026-12-03, on provider marks in session lists:

> Its own logo in color is enough. (translated)

Use the provider artwork itself for the active mark. Mute earlier marks and
leave the surfaces behind all marks transparent.

## All sessions inbox lifecycle and project scope

Owner decision, 2026-12-04, superseding the 2026-11-28 seven-day project-grouped default and per-project scroll loaders:

The owner asked for a flat All sessions view with optional project and status grouping, reviewed the plan, and approved it.

All sessions defaults to the flat Inbox (`groupBy: "none"`) across all time (`time: "all"`), ordering Pinned, Active (actionable status first), Working (background-running or waiting conversations; returns to Active on approval/failure/interruption), Snoozed (upcoming reminders) and Settled. Project (`groupBy: "project"`, where working conversations stay inside their own project and project headers offer `+` New session) and Status grouping remain available in View. Active conversations load without per-project scroll spinners; only the Settled shelf pages on demand with an initial 10-row tail and explicit Show more / Show less controls whose expansion persists across project scope changes. A compact project-scope filter narrows All sessions to one or more projects (single-project scope makes New session start directly in that project), middle-click toggles settle/un-settle on settleable rows, and holding Alt reveals `1`–`9` jump hints (`Alt+1`–`Alt+9`) without conflicting with `Cmd/Ctrl+1`–`9` tab switching.

## Pinned stays above custom folders

Owner decision, 2026-12-08:

> pinned en üstte olması gerekiyor ama klasörler üstte kalıyor

In project session lists (`buildSessionList`), the Pinned group (pinned folders and pinned sessions) sits above unpinned custom folders, followed by ungrouped active sessions and the Settled shelf; due reminders still lead when present.

## Status sections in All sessions

Order of the states: superseded on 2026-12-28 by "Live work leads every All sessions view".

Owner decision, 2026-12-26, from reviewed previews:

> Collapsed Working and the others, except pinned, settled and idle, should keep one visible, so warnings, active work and errors stay in sight. (translated)

By Status, every section has a header with an icon, a count and a trailing chevron. Collapsed sections keep their newest session as one line; Pinned, Snoozed, Settled, Idle, Done and Draft collapse completely. Rows do not repeat the state their header names, nor a second time, the computer mark or earlier providers; the session details keep them. The sidebar's Activity summary is hidden while All sessions is open.

Owner decision, 2026-12-27, from reviewed previews, replacing the section cards:

> I am talking about the space between the sections and their cards, for every status. (translated)

Status sections form one continuous list: no card frame, header fill or gap, only a hairline between sections, in every density. The header count replaces the "N more" line.

View > Section headers (`hideStateHeaders`, By Status only) turns the headers off at the owner's request: one list in the same status order that cannot collapse, where each row names its own state and pinned rows lead with their pin. Snoozed and Settled keep their shelves.

Grouping by Date was approved with it. Rows that need the owner, run or wait, and problems from the last three days, lead without a header; the rest follow by local calendar day (today, yesterday, older). An unseen finished row shows a green dot beside its time instead of the word Done, unless Status is on too.

Later the same day the owner asked to drop the day names and combine groupings:

> No need to say today either; make it a separate grouping option, so several groupings can be picked at once. (translated)

`groupBy` is a list in the fixed order Project, Status, Date; empty is the Inbox. The first one makes the sections and the others only order rows inside them, with a small space between blocks and no second header. Days never have a header, so they cannot collapse.

## Live work leads every All sessions view

Owner decision, 2026-12-28, from reviewed previews, replacing the 2026-12-04 Inbox order and the
earlier place of Failed and Interrupted in the Status order:

> In the All sessions menu the working ones show at the very bottom; it should have been the exact opposite. (translated)

> A or B, let them choose themselves. They can stay. (translated)

The Inbox lists Pinned, then rows that need the owner (approval, recent problems, unseen finished),
then Working, the rest, Snoozed and Settled. View > Working section (`inlineWorking`, Inbox only, on
by default) removes the header and keeps running rows in the same place. Oldest first orders only
the rows after live work. By Project, live work leads its project, projects with live work lead the
list, and the per-project cap never hides it. By Status, running states follow Needs approval and
problems come after them. Mobile builds the same order.
