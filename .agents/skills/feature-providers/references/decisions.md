# Provider decisions

## Product conversation defaults

Date: 2026-11-06

Owner: "I mean for everyone, not for me; let it work that way once connected in bycoda, and you choose for the other providers too" (translated)

New conversations use product model, subagent and advisor defaults for every connected account. Claude uses Opus 5.5 / Sonnet 5.5 / Opus 5.5; Codex uses GPT-6.1 Sol / GPT-6.1 Terra / GPT-6.1 Sol; Grok uses Grok 4.7 for all three roles. Other providers use the catalog-aware policy documented in the agent tools guide.

Product choices are inherited, not saved user overrides. Explicit provider, account and project choices, including Off, take precedence. Generated delegation references use the conversation's account; independent advisors may use the main model. Existing conversations and explicit API/run configurations retain their settings.

## No routing between selected delegates

Date: 2026-11-07

Owner: "let us not do the routing ourselves; whatever is most effective and cost-efficient, whatever is useful, let it choose ... use what is needed when needed, even ahead of cost" (translated)

Runtime guidance and agents tool descriptions list the selected subagent and advisor models, how to call them and their safety limits, but never steer the main model toward a model, a tool (native subagents or agents.*) or delegation itself. The main model decides whether delegating helps and picks the selected model that fits the task, usefulness first and cost second. The selection still bounds which models and accounts may run.

Update 2026-11-12, owner: "I wanted it to do this without my saying so, that is the whole point ... it has to work the same way for everyone" (translated). Runtime guidance now tells the main model to delegate independent parts without being asked and to keep small, sequential or single-file work. It still never steers toward one selected model or tool. The preference lives in the product guidance, not in an owner's global rule files.

## Native subagents stay inside the selection

Date: 2026-11-08

Owner: "right now when it calls agents it seems it can call agents other than the ones I selected" (translated)

A saved subagent selection bounds every subagent path. Claude's native Agent tool is forced onto the one same-account Claude selection or removed; Codex's native multi-agent features are off while a selection is set. Host agents tools already reject unselected models.

Mechanism correction 2026-11-12: Codex 0.167.2 requires `agents.enabled=false`
in thread start/resume config; the two `features.multi_agent` / `features.multi_agent_v2`
flags alone leave native tools exposed. Keep both legacy flags for 0.166.x and
set all three to true for native fallback. Restart and resume the CLI when the
native-agent policy changes; warm turns do not apply thread config again.
On resume, Codex can retain historical tool declarations and send a namespace
removal update instead of deleting the old declarations from history.

Update 2026-11-17: Host-run turns (delegated children, tasks, remote and phone conversations)
apply the same derived adapter settings through `host/providers/subagent-selection.ts`; before,
only desktop turns did, so Host-run native subagents ignored the selection.

Update 2026-11-08, owner: "please fix these too" (translated). Grok starts with `--no-subagents`; OpenCode sessions deny the `task` (v1) and `subagent` (v2, verified on 2.2.5) permissions. Antigravity, Cursor, Fx, Hermes, Pi, OMP and generic ACP have no verified switch yet and remain unenforced.

## Defaults save explicitly to a chosen target

Date: 2026-11-09

Owner: "we can't tell whether it saved ... Apply defaults to should be on a save bar that appears after a change, where I pick X, even a group or a workspace" (translated)

Providers splits into Providers, Defaults, Models and Decision models tabs. Defaults edits are a pending change set; nothing is written until Save, and the save bar names the target (Global, a project, a group or a workspace) and reports saved or not saved. A group or workspace target copies the changed fields into each member project, including projects of nested workspaces; projects added later follow Global. Account overrides stay machine-wide. Provider list switches, model switches, CLI and account actions still save at once.

## New models need no app release

Date: 2026-11-10

Owner: "we should support every model that comes after this too; we can't cut a release for that, I think our structure has a problem" (translated)

The live CLI catalog is the source of truth for what a picker offers, and catalog probes run under the provider account new sessions use (a signed-out ambient profile lists only generic aliases). A version-gated fallback list is provisional: it never counts as a live catalog and never replaces one. Model-specific behaviour must generalize past its table: the Claude advisor table holds anchors only, and a release newer than every anchor of its family ranks just above that family's newest older anchor. Hand-maintained model tables are limited to legacy quirks and offline fallbacks.

## Delegation continuations, effort and waits

Date: 2026-11-12

Owner: "OK, let's add these, and let us allow up to 16" (translated).

`agents.reply` continues the same finished child session with its context and recorded
model/account. Subagents use their model's default effort unless explicitly requested;
advisors continue matching the parent's effort. This replaces effort inheritance for
subagents. `agents.wait` accepts several runs and uses the existing provider-dependent
long-wait deadline. Up to 16 subagents may run at once; the advisor limit stays one.

Update 2026-11-12, owner: "effort can be high too, let the model decide, let us not
say it; maybe the work is high, we do not know" (translated from Turkish). Runtime
guidance asks the main model to set each subagent's effort by the difficulty of its
part, with no level named or capped by the product. A run with no effort named still
uses the model's default.

## Defaults save to several targets and portable provider scope

Date: 2026-11-12

Owner: "I have more than 100 projects; doing something different for each would take hours ... these choices are made per provider, so it becomes 100 times the provider count. Let us find a better way here." (translated from Turkish)

Defaults remain pending until explicit save. The apply bar separates provider scope
from a multi-select of Global, workspaces, groups and projects. Each destination is
attempted independently; partial failures retain the draft and retry only failed
destinations. Workspace and group saves still copy into current member projects;
later projects follow Global. Account overrides remain machine-wide. This extends
the earlier single-target save decision.

All providers copies only explicit portable edits supported by each destination
provider, including compatible effort, permission and speed choices. Unsupported
fields are skipped and reported. Model and account selections, including selected
delegate and image-model identities, never cross providers; automatic resets and
explicit delegation Off can remain portable.

## Account kind is an owner override

Date: 2026-11-12

Owner: "We cannot edit the accounts. Let us be able to mark them as a personal or work account." (translated from Turkish)

The account editor saves name, color and an optional Personal or Work kind together.
An explicit kind takes precedence over the kind derived from account information.
Automatic removes that override and restores derivation. It does not change account
credentials, entitlements or execution authority.

## Automatic subagents, tiers and max effort

Date: 2026-11-12

Update 2026-11-12, owner: "under Automatic, falling back to the provider's native subagents is allowed; under an explicit list or with a subagent effort ceiling set, do NOT enable unrestricted native subagents". A fresh, bounded session-scoped initialize check precedes provider input finalization. Failed or unavailable checks permit native fallback only for Automatic without a ceiling, with runtime guidance and a non-blocking conversation status. Explicit Off remains unchanged. Metadata is not readiness; a successful preflight does not acknowledge the provider's later MCP handshake.

Owner: "When nothing is selected and it is automatic, write Automatic instead of 0.
Subagents need not be the same model or just one: give all active models, ranked.
Best: Fable, good: Opus, medium: Sonnet, low: Haiku; it chooses itself. For its own
provider use its own account; it may choose all providers." (translated)

Automatic resolves the connected, enabled catalog when used. It retains unknown
families as Unranked and deterministically caps references while retaining providers
and tiers. The main agent chooses the lowest adequate tier, usefulness first, then
cost. Automatic and explicit Off are distinct from manual lists. This replaces the
single-model subagent product default of 2026-11-06; saved conversations and explicit
choices remain unchanged. Advisor defaults do not change.

Owner: "Also add a Subagent max effort setting, because I may want the main agent
on low and subagents on max. People must be able to set this easily and effectively."
(translated)

Subagent max effort is a portable, independently inherited ceiling. Automatic means
no ceiling; a saved level caps explicit effort and model-default effort, including
continuations. Provider Defaults use the existing draft/save and scope rules.

## Projects choose their account; Providers shows subagent rows

Date: 2026-11-16

Owner: "plan and arrange this screen so providers with several accounts can be managed more easily for each project, one project at a time ... I can't select subagents and advisors." (translated from Turkish)

A project, group or workspace target stores the account each provider's new chats start on (`accounts` in project provider settings); a picker pin of the same provider stays the latest choice and moves with it. New-conversation defaults resolve through that account unless an explicit account is given. Account defaults themselves stay machine-wide; per-project-per-account overrides are not built. Providers > Defaults lists subagent, advisor, subagent policy and ceiling rows after the conversation rows; Background work > Subagents keeps them too, with the same draft and save rules.

## Queued rows follow the conversation's current account

Date: 2026-11-17

Owner: "say I queued something and the running account hit its limit. I switched the account and pressed resume ... could the queue be going out with the old account?" (translated from Turkish)

A queued row keeps its provider and model, but on the conversation's own provider it runs on the account the conversation uses now: the Host drainer (`queueRowCommands`), the remote drain (`useQueuedSendDrain`) and the local submit path agree, and the queue row shows that account. Only a row that switches provider starts on the account it was queued with.

## Subagents may start subagents, one level deep

Date: 2026-11-17

Owner: "at most a grandchild; I don't want the grandchild to have a child" (translated from Turkish)

A subagent (depth 1) inherits the owner's subagent selection and effort ceiling and may run
`agents.delegate`, `wait`, `reply` and `cancel` for its own children; it never consults an advisor.
Grandchildren and advisors only message their group (`agents.list`, `agents.send`). A grandchild
gets an explicit Off selection, so its native subagents are off too. A subagent runs at most
`runningNestedSubagents` children at once. Grandchildren report to their own parent.

Owner, same day: "approvals must reach the parent and it shows them to us, or we show them
through the parent directly; inside a subagent I must see how many run in it, as a list"
(translated from Turkish). Discovery also reads each subagent's own children
(`discoverDelegatedRuns`); a waiting grandchild marks its parent's dock row (`needsInput`), and
the parent's sheet lists them (`NestedSubagentList`) and answers their requests in place.

## Claude's built-in advisor for Claude advisors

Date: 2026-11-17

Owner: "with Claude the advisor must work like Claude Code's own feature: main agent Opus, advisor Fable, and no separate session ... it must show meaningfully like subagents; if Codex has no advisor, keep how it works now" (translated from Turkish)

`nativeAdvisor` decides: a Claude conversation with a Claude advisor pick on its own account passes
`--advisor` and never runs `agents.consult` (the Host refuses it and the guidance names the
built-in tool).
Other providers keep Host advisor sessions; only Claude Code has a built-in advisor today (Codex
0.169 has none). The advisor's server-tool call renders as its own transcript row (`AdvisorRow`)
and never folds into the activity trail; see "Advisor display" below for how it reads and opens. A Host advisor needs the bridge, so an unready
bridge tells model and owner (`needsHostDelegation`); its notice is headed "Advisor completion".

Update 2026-12-01, owner: "In Claude Code, show the models of the Claude account selected above at
the top and add a small info note next to it. Using the same account's model may be more
advantageous, but keep the other options too. Let me also choose my other 2 Claude accounts."
(translated from Turkish) In a Claude chat the Advisor menu offers "Chat's account" first, then
the other Claude accounts (`advisorRows`). Claude Code's advisor tool cannot use another account,
so one the owner chose runs as a read-only Host advisor on exactly that account; a missing account
is refused before a run is recorded, never replaced. Older menus saved an account that had no
effect, so a saved account alone proves no choice: only a row that names a Claude account writes
`accountChosen`, and defaults, smart setup and the advisor's switch never do. Without it a Claude
chat's advisor is built in on whichever account the chat uses (`advisorFollowsChat`), so an
account switch rewrites nothing. Outside Claude a saved account still counts and none means
`default`. A "Chat's account" pick saves no account in any layer or form (`advisorPick`), so
another page's account is never used. A pick of a row that names a Claude account always saves
`accountChosen`, also when that row is already selected. Outside one account's own defaults its row shows no
account's sign-in state. The switch (`advisorStart`) keeps an inherited account the owner chose.
Otherwise it uses the chat's account in Claude chats and the Host's default account elsewhere; if
that account is unclear, the owner must pick. A chat that leaves Claude keeps the account its
advisor really ran on (`withAdvisorOnSwitch`). The note states the context difference only, no
cost or caching advantage.

Unsent drafts, 2026-12-01 (ours, from "an account the owner never deliberately chose must never be
used"): a draft target stores only the helper settings somebody chose (`helpersOpen`,
`helpersChosen`). Defaults fill in the rest again for each computer, project and account, so
seeding, a held send and launches never save them. A pick counts even when the value stays the
same (`repicked`), and so does Off. A choice of the shared advisor or subagents also decides
Claude's own setting for it. Editing a subagent list chooses the whole list. On the same computer,
chosen accounts stay. A move to another computer drops the account and `accountChosen` of every
advisor and subagent, and they don't come back (`helperAccountsOpen`). An open account takes that
computer's project account, or its one clear default (`clearDefaultAccountId`). It must be listed
and not signed out or disabled. Otherwise the draft is refused before anything is sent, until the
owner picks an account or turns the helper off. A filled-in account is never saved as chosen. A
draft's advisor that followed its Claude chat also stays open when the chat changes provider,
unless the chat's account was chosen or the Host keeps no defaults. Quick Composer lists this
computer's accounts, so its launch into another computer's project opens them like a move. An
agent's launch keeps them, because it stays in its own chat's project. A draft can't move while a
saved create may still start it (`hasUnfinishedCreate`, also after a restart).

## History for Bycoda-managed delegates

Date: 2026-11-22

Owner: "If it is in Bycoda, it is in Bycoda. Being able to work on it from the other providers is not important to us." (translated from Turkish)

New Host-created subagents and advisors keep their user-facing history in Bycoda. Codex and
Claude Code use nonpersistent provider sessions and restore bounded Bycoda context when the
provider process is replaced. Pi and OMP keep resumable native history under Host state.
OpenCode archives the native session before prompting and can continue it by ID. Preserve
the selected provider account and the storage of existing conversations. Use a provider's
verified history control before extending this policy to another native adapter.

## Advisor display

Date: 2026-11-28

Owner: "Advisor questions get lost; I want advisors shown more clearly ... it should also appear in the subagents list, maybe as Advisor. When it finishes we can mark it like 'consulted Fable 5.2'." and "If there is text and we can open it as a sheet, we should be able to open it. But it must not say Open." (translated from Turkish)

Every advisor, built-in or on another provider, reads as one transcript step on the activity
rows' edge (`AdvisorLine`): "Consulting <model>…" while it works, "Consulted <model>" with the
Advisor badge after. The whole row opens the side panel only when there is something to read
(built-in advice text, or a delegated advisor's run); it carries a chevron and no "Open" label.
The built-in advisor's panel (`AdvisorSheet`) shows only its state and text. Delegated advisors
leave the subagent cards and keep Stop and Retry on their row. The activity dock lists built-in
advisor calls (`kind: "advisor"`) without counting them, changing the dock's state or offering Stop.

## Turned-off providers, group defaults and the Models tabs

Date: 2026-11-28

Owner: "I turned OpenCode off and it still picks OpenCode", "I need to see groups and projects separately and pick several at once", "the tab bar should be Providers, Defaults and then background work", bykit's setting "should have one place ... where it spreads to everything", and groups work as their own layer so projects added later follow them. (translated from Turkish)

A provider turned off under Providers is published to this computer's Host with the disabled
models (`disabledProviders`) and is never chosen automatically: model order, groups, jobs fixed
to it (they follow the order), delegation (automatic subagents; a saved advisor or subagent,
Claude aliases included, reads as unavailable), helper text and orchestration skip it. Explicit
item choices stay as given. Defaults targets are All projects, or any mix of groups and
projects; a group saves its own layer (`group:<id>` in project provider settings) that
resolves outermost group, nearer group, then the project. Settings edits read a target's own
values (`loadOwnProjectProviderSettings`). The Models tabs are Providers, Defaults and
Automatic models; "Tell agents to use bykit" sits on the Providers tab.

## Each machine owns its provider defaults

Date: 2026-11-28

Owner: "it seems the data of whichever machine's session I am working in should show", then: "Fix the phone too if there is anything to fix" (translated from Turkish)

Provider defaults (default models, provider and account defaults, project and group settings)
belong to the machine that runs the conversation. Each desktop keeps its own on its Host
(`providerDefaults.*`, versioned with conflict retry; a three-way merge keeps edits from other
devices). A draft aimed at another machine, on the desktop or the phone, resolves that
machine's document with the shared resolver: project/group provider and model, then the
device's last choice, then the machine's first provider; effort, extras and access mode come
from the machine's layers. A choice made in the draft wins. Device preferences (last choice,
favorites, picker layout) stay on the device. Settings saves a remote project's defaults to its
machine and reads them back. Hosts without the capability keep device-local behavior.

## Stop on a parent and child wake-ups

Owner decision, 2026-11-30, Stop on a parent and when a child's result wakes it, source: owner chat.

Recorded decision: Stop on a parent stops all its children, background (`notifyOnCompletion`) ones included, closes their notices, discards the delegation notices still queued and holds the rest of its queue; a late result never starts the parent. A child the parent cancelled itself (`agents.cancel`) does not wake it. Stopping only a child still wakes a parent that was not stopped. A stopped conversation, or one a Host restart interrupted, takes no subagent report (a delegation notice or an `agent_message_` row) and starts no queued launch: they wait and go out after the owner's next message, also when the parent's queue was empty when the notice arrived. The queue waits only while every queued row is such a report: a deliberate message (an owner's, or a `session_control_` row from another conversation or the assistant) runs in queue order, reports ahead of it included. `agents.wait` sleeps only until the next allowed read after a known change.

## Only account sign-in creates a profile folder

Owner decision, 2026-12-01, account sign-in, source: owner's 0.7.41 request:

> Yeni hesap eklenip giriş yapılabilmeli.

Recorded decision: Add account and Settings sign-in set `createProfile`; a failed or cancelled sign-in removes the folder it created; a conversation with a missing account is refused.

## Waiting subagent results never stay stuck

Owner decision, 2026-12-01, subagent results, source: owner's 0.7.41 request:

> Eski "subagent results waiting" yazıları: Eski session'larda hâlâ görünüyor [02.png]. Artık gerekmediğini düşünüyorum, kaldır.

Recorded decision (ours, not the owner's words): a paused queue of only subagent results resumes after a good turn if the Host held it; the owner's pause or Stop ends only with their next accepted send, never an automatic or agent-marked one. A claim, edit, unconfirmed row or live lease blocks both. A new Stop and a committed rewind hold the results until that send. A queued row keeps its stored author, whoever sends it.

## Helpers name their account; the default choice comes first

Owner decision, 2026-12-01, Defaults tab, translated from Turkish: "things that don't exist come
here ... I have no such models; 2 are connected now", "choosing the default provider, account and
model should be easy and shown at the very top" and "I'm not sure there is any need to let people
set up the ones that are turned off".

Recorded decision: automatic setup and every pick save the exact account. A saved helper without
one means `default` while the owner lists that account, else the only account
(`implicitHelperAccountId`, the Host's list in `hostImplicitAccount`). Otherwise, and for a removed
account, the Host refuses the run and every helper list shows one **Choose an account** row per
provider (`accountFix`). That choice never sets `accountChosen`, so Claude chats keep their
built-in advisor. The first card on Defaults shows the effective provider, account, model and
effort of the chosen scope; the per-provider list offers only usable providers.

## Antigravity runs over `agy acp` and steers there

Owner decision, 2026-12-02, translated from Turkish: "make agy work with its new system like the
other providers".

Recorded decision: when the resolved `agy` CLI lists the `acp` subcommand in `agy --help`
(checked once per path and modification time, `host/providers/antigravity-transport.ts`), the Host
reports transport `acp` with args `["acp"]`; an older CLI keeps headless stream-json. Steer is an
ACP-only capability: a second `session/prompt` joins the running turn, the first request answers
`end_turn` at once and the last one answers at the real end, so the turn ends only when every
outstanding prompt has settled. `canSteer` follows the probed transport; stream-json runs a second
stdin line as a later turn, so it never offers Steer. `agy acp` offers the modes `default`,
`accept-edits`, `auto` and `plan` instead of the standalone server's `auto_edit` and `yolo`, so the
mode is picked from the session's `availableModes`. Its yolo is the launch flag
`--dangerously-skip-permissions`, so a full-access turn (never a plan turn, whose edits the client
refuses) runs on a process started with it, and a turn that changes this resumes on a new process.

## The Host applies the compaction window a provider lacks

Owner decision, 2026-12-27, translated from Turkish: "if there is one, the provider's default
feature should be used, otherwise we should manage it through bycoda" and "the account choice
should be on the left, above the models".

Recorded decision: Codex, Antigravity and Claude keep their native window. For providers with a
compact command but no window per session (`HOST_WINDOW_HARNESSES` in
`src/features/sessions/model/autoCompact.ts`), the Host compacts before the next message
(`host/sessions/host-compaction.ts`), never mid-turn, and still sends the message when compaction
fails. Off is offered only where the adapter can turn the provider's own compaction off for one
session. A provider without a compact command gets no control. In the model picker the account
control belongs to the model list, not to the settings column.

## The model picker is one ground, compact

Owner decision, 2026-12-27, translated from Turkish: "this part shows in a different color and
background, fix it ... it seems a bit too big, fix the design problems and inconsistencies".

Recorded decision: the settings column paints no fill of its own. Settings and Agents rows sit on
the panel's frosted ground, and only a hairline parts the Agents sections. The column is the only
scroller on the right side: a picked list longer than six folds to five rows behind **Show all**.
Add sits in the heading of its section.
