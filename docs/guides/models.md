# Models and provider settings

Open **Settings > Accounts and defaults** to manage model routing, chat defaults, subagents and providers
for this computer's Host. Its tabs, in order, are **Providers**, **Defaults** and
**Automatic models** (the models tasks, epics, automations, crews and helpers use).
Manage decision models in **Settings > Decision support**.

A provider turned off under **Providers** is never chosen automatically: model order,
groups, setup, automatic subagents, the advisor and helper text skip it, and its rows in
**Automatic models** show **Provider off**. A saved advisor or subagent on it shows as
unavailable until the provider is turned back on.

When you turn off a model or the provider drops it, whatever still names it moves to the current
one: conversations, the advisor and saved subagents use the newest enabled model of the same
family (Haiku to Haiku, Sol to Sol), or else one of the same strength from the same provider. An
older version that is still turned on is left alone, and **Automatic models** plays no part in the
choice. When you remove an account, conversations continue on the account their project or group
uses, or else on the default account of the same type, so work in a **Work** project never moves
to a **Personal** account by itself. Subagents and the advisor try the conversation's own account
first. The conversation says what changed before its next turn. When nothing fits, the saved
choice stays and the error names what is missing.

In a conversation, focus the model picker and press **Alt+Down** to open recent
models. Arrow keys skip unavailable models. While the menu shows only unavailable
models, it explains the state and keeps the current selection.

The message toolbar shows the selected model, account and reasoning level when
the provider offers them. The account number sits at the upper corner of the
provider icon. When the composer narrows, the account name moves out of the
toolbar and stays available in the picker's tooltip and accessible name.

Favorites show the model and the account that picking it will use. The provider
logo identifies the provider. When it has several accounts, the colored number
matches the account chooser. The home icon marks the project's default, and the
check marks the model selected for the current conversation.
The same tab lists the models you used recently.

Under a provider, each model shows its strength and its price per million input and
output tokens where they are known. **Older models** folds away earlier generations.
Search covers every provider at once, whichever tab is open.

When a connected Host offers named accounts, the chooser lists those accounts.
Conversations using the Host's built-in CLI profile keep using it until you select
an account.

When a conversation reaches its usage limit, **Switch account** lets you pick
another account and keep the model. **Switch model** opens the model picker.
After either change, click **Continue** to resume the stopped turn. Your draft
stays in the composer.

If the selected model requires usage credits, the conversation shows a warning
with **Switch model**. When the current computer offers an alternative in the
provider's catalog, the warning names a model to try. Selecting it leaves the
decision to continue with you.

Connected Codex model pickers can use the Host's last successful catalog while
it refreshes in the background. A temporary refresh failure leaves those models
selectable. A confirmed sign-out or an empty successful refresh clears the list.
The first discovery shows its loading state and offers a retry if it fails.

In the conversation picker's **Agents** tab, open **Custom** or **Add** under
**Subagents** to edit the list in one pass. Search for models or filter by account.
Use the checklist icon beside the account filter to select matching models
within the limit. When every match is selected, the same button clears those selections.
**Apply** saves the entire selection. **Cancel** discards changes made in the editor.

In **Advisor**, use **Add** to choose a model and the edit icon to change it.
Choose **Off** in the model picker to clear the advisor.
With a single Claude account, each advisor model appears once without an account
label. A saved advisor on a fixed account keeps that account when you pick its
current row again.
Separate sign-ins have their own rows. If two profiles match the same sign-in,
the picker offers one profile and keeps any profile already saved on the conversation.

Subagent rows show the provider icon, model name and any saved account name. An
unnamed Host profile appears under its provider name in the account filter.
Saved models stay listed and can be removed when they are no longer offered.

Every explicit-save editor in Settings uses one save bar. Its count opens the list of
unsaved changes, grouped by provider, account or section, each with its own undo. Switching
provider or account keeps every edit; a provider with unsaved edits is marked.
Changing tabs in **Accounts and defaults**, switching save destinations, leaving Settings or changing category
with unsaved changes asks: **Save and leave**,
**Discard and leave** or **Keep editing**.
While a save is committing, wait for it to finish before leaving or discarding.

The setup actions follow the Jobs, Models & order, Groups and Limits tabs. **Set up with rules** uses the built-in rules. The planning model beside **Set up with AI** (**Automatic** until you pick one) opens
to change the model, account, effort or speed, and an optional instructions field lets you guide the AI plan. On this computer's Host, **Set up with AI** can also update the **Defaults** draft.
You can cancel a running setup. Both actions prepare a draft for review before **Save changes**.
With an empty model list, Automatic models opens on **Models & order**; **Jobs** can
still bind fixed models without building a model order.

- **Automatic models** has four tabs over one draft with one Save: **Jobs**, **Models &
  order**, **Groups** and **Limits**. A dot on a tab marks unsaved changes in
  it. When Save is refused for one model, the save bar's **Show** link opens **Models &
  order** and highlights that row.
  - **Jobs** binds task workers and reviewers, epic planners and final reviews, stewards,
    automations, crew members, assistant and voice roles and text helpers to any model in
    order, a group (including one you haven't saved yet) or a fixed model. **Now uses** shows
    the current model and account beside each saved job, or below its name on narrow screens.
    If Cursor rejects the selected model for a text helper, the helper reports the provider
    error before sending the request.
    **Message suggestions** is on by default. Turn it off in **Settings > Chat**.
    Use **Manage models** to choose its model under **Helper models** and save.
    Automatic looks for a lightweight model from the conversation provider, then the
    default provider. A custom choice
    uses the saved order, group or fixed model. If that choice is unavailable, the
    composer stays empty. This does not change the conversation model.

    When you open a local or remote conversation or a reply finishes, the helper on
    this computer can receive the latest loaded reply (up to 1,600 characters) and
    the matching user message (up to 800 characters) if available. Earlier pages
    do not need to load.
    This can use provider quota. **Tab** copies a suggestion into the draft,
    **Ctrl+Right** accepts the next word and **Esc** dismisses it. Nothing is sent
    to the conversation until you submit the draft.

  - **Models & order** is the model list, tried from the top: new work starts on the first
    model with quota left. A line above it counts the jobs that follow the order (plus chat
    fallback when Settings > Chat continues on the model order). Models on work accounts,
    personal accounts and shared accounts are separate lists; a work project uses only work
    and shared models, a personal project only personal and shared ones. **Priority** opens
    first. Drag a model's grip or focus it and press **Alt+Up** or **Alt+Down** to reorder it
    within its list. **By account** groups the same models under each account with its colour,
    provider and live quota. The account's **…** menu adds or removes all its models. Both
    views display the actual priority and offer bulk selection. The model picker shows the
    provider's accounts and lets you change the account and model together.
    Each model holds its options, how much quota to keep for your own use and what happens
    when a quota is unknown; the first model new work would start on carries a **Next**
    badge and skipped models show why. Tick rows to **Remove**, **Set effort...** or **Add
    to group...** in bulk; Escape clears the selection. **Sort** and **Add model** are
    actions here. Setup applies to the entire draft.
  - **Groups** are named, ordered subsets of the list; a group can include other groups
    (its own models first, then each included group, repeats dropped). Every group is shown
    open. Each model in a group uses the model picker: change the model or account there, and
    set its effort and speed for runs on that group without changing its row in the model
    order. **Add model** opens the picker; a model that is not in the order yet is added to
    the end of the order. Picking a model adds it once and closes the picker; change its
    effort and speed on its row. **Include group** adds another group. Drag the grips or use
    **Alt+Up** and **Alt+Down** to reorder models or included groups. Add models to a group in
    bulk from **Models & order**.
  - **Limits** holds concurrent tasks, daily agent minutes, the default maximum run time and
    token and cost caps. Choose **All providers** for a combined cap or pick a provider
    to edit its caps. When the Host can attribute usage, **Plan share by job** estimates how much of each account's 5-hour or
    weekly window the biggest jobs used, from the quota readings that Host recorded.
- **Defaults** manages what new conversations start with (provider, account, model,
  effort, permissions and provider extras), **Helpers and delegation** (subagents, subagent
  effort ceiling, advisor and image models) and **Agent behavior** (bykit instructions and
  Host readiness) at the bottom. **Agent behavior** changes save automatically for all
  projects, even when editing one project's chat defaults. With **All projects** selected,
  **Apply to** in the save bar picks **All providers**
  (one shared value for every provider) or the selected provider (its own values). Going
  back to **All providers** drops that provider's own values. An account's values come
  from the **Account** choice. These apply to chats and unattended work; provider,
  account and explicit item settings override **All providers** in that order. A provider
  or account value equal to what it inherits is removed on the next save, so a later
  **All providers** change reaches it. Project, group and workspace values apply to
  chats only.
  **Projects with their own helpers** appears when projects below the shown scope keep their own
  subagents, advisor or effort limit, so changes there do not reach them. **Reset** puts them
  back on the shown scope's helpers after you confirm, and the notice offers **Undo**.
- **Providers** holds the provider list and, for the selected provider, accounts,
  version and updates, runtime path and its model catalog. Select the star beside an
  enabled model to make it the default. A filled star marks the default provider,
  account or model in its list. The last enabled model stays on until you enable another.
  When several accounts share a usage error, their list shows the message once.

The first card on the Defaults tab, **New chats start with**, shows what new chats of the
chosen scope really use: provider, account (also when nobody picked one), model and effort.
Edit them there without choosing a provider first. In a group or project, the card says when
everything is inherited, and a reset button appears beside a value the group or project sets
itself. With **All projects**, **Default account** is the provider's default account, the same
one as in the Providers tab. The selector beside **Provider settings** chooses whose settings
to edit without changing which provider starts new chats. To change the default for this
scope, choose a provider under **New chats start with**. The **Provider settings** selector lists
only providers that are turned on
and have a sign-in; turn others on in the Providers tab. The default provider comes first.

Conversation defaults start with **All projects**. New conversations use them
unless their project or one of its groups has its own settings. Choose **Groups and
projects** in **Where these settings apply** when specific groups or projects need
different settings: the list shows groups and projects in their own sections, a project
on another computer names that computer, and you can tick several at once; Save writes
the same changes to each. A group keeps its own settings, so a project added to the group
later follows them. A project's own value wins over its group's, and a group inside a
workspace group wins over the outer one. Saving All projects does not overwrite group or
project exceptions or change existing conversations.
The old Work and Models settings destinations and search links open Settings > Accounts and defaults.

Each computer keeps its own conversation defaults: bycoda stores them on that computer's
Host as well, so the computer, your other computers and the phone all start its
conversations the same way. A new conversation on another computer (picked in the
session's machine selector, or a project that lives there) starts with that computer's
defaults: its project or group provider, model, account, effort and access mode, then
your last choice on this device where the computer leaves one open, then the first
provider the computer offers. A choice you make in the draft is kept. Saving the
defaults of a project on another computer writes them to that computer, and opening
them reads that computer's current values. Your last model choice, favorites and
picker layout stay on each device. A computer whose Host is older keeps the earlier
behavior: drafts aimed at it use this device's settings.

Choosing another provider in the composer loads the owning Host's run settings
for the selected model and account. A turn already in progress uses the settings
it started with. In a draft, explicitly chosen helpers carry over and inherited
helper settings follow the selected provider.

Effort is a capsule that fills from **Faster** to **Deeper** and changes color with the level.
Click a level, drag along the capsule, or use the arrow keys. The line above names the level,
says what it is for and marks the model's default; point at another level to read about it
first. A drag saves once, when you let go. Modes such as Persistent and Ultra are separate
buttons beside the capsule, because they change how the model works rather than how long it
thinks. Only the levels and modes that the selected model offers are shown. Provider effort
retains its Automatic or inherited choice. Settings, the quick message window and the phone
app use the same capsule.

**Speed** lists the tiers the selected model offers: up to three as buttons, more as a
menu. A model without tiers has no Speed row. Models that think but have no levels, such
as Claude Haiku 4.5, have a **Thinking** switch instead.

The conversation model picker keeps the reasoning heading and levels
together while other options scroll. Narrow panels scroll their model and settings
sections instead of shrinking either list away. Open Help for complete setting
descriptions with the keyboard or touch; hovering is optional. A locked setting, such as
its window while auto-compact is off or extras while the conversation is updating, names
its reason on hover.

The Defaults tab starts with **New chats start with**, followed by **Provider settings**, **Helpers and delegation** and **Agent behavior**.
These controls scroll together. Selected image and subagent models remain readable
alongside their removal actions. Auto-compact window uses a slider in 50K-token steps;
its first position restores Default. Codex starts at 50K, Claude Code at its native
100K minimum; the provider's supported window remains the limit.

Subagent max effort uses the same capsule and has a separate **Automatic** switch. Automatic removes the
ceiling and leaves the child's own reasoning setting unchanged. The picker shows
**No limit** while Automatic is on. Choosing a level sets a manual ceiling. Manual
ceilings run from Low through Ultra; None and Minimal are not ceiling choices. Old None/Minimal ceilings
are treated as Low. Switching Automatic off restores the last manual choice while
the control remains open (Low initially). Reset restores the inherited setting;
choosing Automatic explicitly overrides an inherited ceiling.

The Subagents count describes selected model choices, not running agents or a
concurrency limit. Selected models appear as aligned rows with removal actions.
Account percentages state how much quota is used. A dot beside the account's usage
indicates that the project's default model is on another account. In the expanded
account list, the Default model label identifies that account.

Tasks, epics, stewards, automations and crew members expose **Use settings**, **Any model**
and **Fixed** choices. Use settings follows the role binding; Any model offers a select
with **Any model, in order** or a group (shown as **Group: X** elsewhere); Fixed
keeps the item's chosen model. **Manage models** opens shared
management. Items without a routing choice use their fixed model. New tasks and automations
start on Use settings; the role follows the source (automation for an automation, the crew
member role for a crew member, task worker otherwise), so the board, chat, voice and Room give the
same result for the same work. The Host records the chosen model, its source, any skipped
entries and the helper policy on the task when it starts. The helper policy (subagents, advisor,
effort cap) resolves from the work's own choice, then the account, provider and global layers
here; it applies identically to workers, reviewers and crew sessions, and a work-specific
choice can narrow but never widen what these layers allow.

New runs use the first eligible model at admission. Running sessions retain their
model even if you edit the order or a quota is exhausted. If every candidate is
skipped, pending work waits for eligibility and the next known reset. An empty
order keeps the item's stored model. A failed read does not mean the order is empty.
Saved rows for models that become unavailable stay visible with their status.
You can save other routing edits while those rows remain in the order.

Routing saves require the Host owner. If another window changes the document,
your stale draft cannot overwrite it: load the latest settings and reconcile your
changes. Hosts without routing support keep their previous selection behavior.

**Settings > Accounts and defaults > Providers** shows the provider list and, for the selected
provider, its detail: sign-in and accounts, runtime or CLI path, hooks, ACP and
that provider's model catalog. Its version, update status and check, update and open-folder
actions sit in that provider's header; **Check all** and **Update all** sit above the list.
The page opens at once and checks which CLIs are installed in the background. Until a provider's
CLI has been checked its row reads **Checking CLI…**, and the provider list keeps the catalog order;
once the first checks end (each check has a ten-second limit), installed providers move to the top
and the ones that are not installed to **Available to install**. A provider whose check could not
be completed, for example because the Host did not answer, reads **Not checked** instead of
**Not installed**. The **Could not check: …** notice names it. Use **Check all** on
**Providers** or **Retry** on the other tabs. **Defaults** and
**Automatic models** wait for the first checks to end, and one slow provider never holds back the
rest. Claude Code, Codex, Grok Build and Antigravity accept several named
accounts. For Antigravity, **Add account** opens Google sign-in through `agy login`.
The existing CLI login stays in its original home. Each added account uses a
private profile with CLI file-based token storage. Choose the star to set the
default for new chats. Switching Grok Build or Antigravity accounts continues
from a summary. OpenCode keeps one shared sign-in per computer. The
catalog manages model availability. Decision models have their own page, **Settings > Decision support**. Shared model
order, limits and groups are managed in Settings > Accounts and defaults > Automatic models.

For a remote project, the conversation's model picker shows the models and
signed-in profiles supplied by the Host that runs the conversation. Add a
provider account on that computer to use it in a remote conversation. Selecting
an account in an existing conversation takes effect after the current turn.

For a provider with multiple profiles, choose **Add account** and enter an account
name. Choose **Personal** or **Work** before selecting **Sign in and add**. You
can also pick a color. An existing account without a saved type is **Work** when
its provider reports Claude Team or Codex Team/Business. It defaults to
**Personal** when no team plan is reported.
Finish signing in in your browser. The account's menu opens
**Edit account** to change these choices later.

Opening the OpenCode panel loads its model catalog. Models with zero token prices
show a **Free** badge. Select **Free** or search for `free` or its translated
label to show those models. **Enable all free** turns on every free model and
keeps the current settings for other models.

### Local models with Ollama

The OpenCode panel has a **Local models (Ollama)** group for running Ollama models on
this computer through OpenCode. Settings search finds it under `ollama`.

- If Ollama is not installed, **Download Ollama** opens its download page; install it
  and select **Check again**. If it is installed but stopped, **Start Ollama** starts it
  in the background. Bycoda never stops Ollama, because other apps may use it.
- **Download a model** pulls a model by its Ollama name, such as `qwen3:8b`, with
  progress and **Cancel**. Embedding models are hidden. Models without tool support are
  marked: they can chat but cannot edit files or run commands.
- Select models and choose **Save to OpenCode**. Bycoda writes them to the
  `provider.ollama` block of OpenCode's user config (`OPENCODE_CONFIG`, otherwise
  `~/.config/opencode/opencode.json`), keeps every other setting, and saves the previous
  file next to it with a `.bycoda.bak` suffix. The models then appear in OpenCode's model list
  as `ollama/<name>`. Clearing every model removes the block.
- **Ollama port** sets the port Bycoda uses to reach Ollama on this computer (always
  `127.0.0.1`). By default it comes from `OLLAMA_HOST`, otherwise 11434; **Use default**
  returns to it. **Start Ollama** listens on that port, and Ollama models already saved to
  OpenCode move to it at once. An address that points at another machine is left as is.
- A config file with comments is never rewritten, so the comments are not lost; add
  the models to it by hand. OpenCode itself is installed from the panel's header, not
  by this group.

**Settings > Usage & limits** is a separate page for provider usage, quotas and
local budgets. Existing usage links and Settings search open that page.
Switching between **Accounts and defaults** and **Usage & limits** keeps account drafts and pending
sign-in operations intact. Finish or cancel account changes before switching the
selected provider or its inner tabs. Account names show validation beside the field;
choose a distinct name before starting browser sign-in. Searching for Antigravity
account setup opens its setup steps.

Provider account rows separate identity from usage status. The check beside an account marks its provider default. Account management shows complete names and plan details, and terminal profiles wrap their full paths. Email masking stays in effect until you choose Reveal email. CLI updates show model-refresh errors only when discovery fails; an unchanged model list needs no warning.

Bycoda updates recognized npm and Homebrew Codex installs through their package manager. If a standalone Codex updater fails, update it with its original installer and check the version again. If Cursor CLI exits without an error message, run `agent update` (or `cursor-agent update`) in a terminal for that installation to see its output.
If Bycoda cannot verify the new version, update details include the updater's output when available. Some package-managed CLIs print a manual upgrade command and exit successfully without installing an update.

The launch update notice keeps its size while an update runs: a thin line moves along its bottom edge and **Cancel** takes the place of **Update** until the updater exits. After a CLI update succeeds, its confirmation appears once: as a check in its row while other updates are open, otherwise as its own message. The notice closes when the last CLI update finishes and no other update is left to show.

**Add account** signs in a new account. **Add existing account**, next to it, lists Claude, Codex and Grok accounts already signed in on this computer: the default CLI home, home folders such as `.claude2`, and accounts saved by the release or dev app. Each signed-in identity appears once, titled by its name or email with its folder below, and accounts you already added are left out. Choosing one asks for its account name, Personal or Work, and color, like a new account, and saves it when you select Add; it reuses that sign-in without copying credentials. Use the refresh button to search again, or **Choose profile folder** for a folder the search did not find. During setup, the same list lets you pick an account to use, including one already added.

**Settings > Accounts and defaults > Defaults** sets what new conversations start with. **Helpers and delegation** holds the subagent, advisor and effort limit controls. With **All projects** selected and a provider that has several accounts, **Account** picks whose own defaults the rows edit. With a project, group or workspace selected, **Account** picks which account that provider's new chats start on there. The rows then show that account's defaults as bycoda defaults, and changes apply to the selected scope. A row that follows a default shows the value it resolves to, such as the effort level it fills in.

In **Decision support > Models**, each row shows connection status. Choose **Show details** from the row menu for full connection paths. Open **Scan settings** to change discovery locations and choose **Save and scan**.

In **Settings > Accounts and defaults > Automatic models > Limits**, token and cost limits can be set for all providers and for each provider, per local calendar day, week (Monday to Sunday) or month. The table shows token limits; **Cost limits** applies across all providers and total caps and reveals the USD columns, which stay open while any cost is set (subscription plans have no real dollar cost, so USD is the API list-price equivalent). Turning **Cost limits** off asks for confirmation before clearing populated daily, weekly, and monthly USD caps for total and every provider in the draft; token limits and Keep free reserves stay intact, and nothing is written until you choose **Save changes** (discarding the draft restores them). Token cells accept shorthand such as 500K or 5M. Empty values and zero mean unlimited. Limits prevent new unattended turns after a threshold is reached; a turn already running can exceed it. For Claude, Codex and OpenCode, **Keep free (%)** is a provider default for automatic model selection (including background work and automatic failover), separate from calendar token and cost limits: models without their own reserve are skipped when the tightest applicable plan window has less than that share left. A model's own reserve overrides this default (including 0), and an account with an exhausted plan window is always skipped until its limit resets.

## Automatic compaction

In Claude Code chats, the context meter reads the active model's capacity from
the running Claude process when available. It combines that limit with the main
model's token usage while the turn is running and updates from the turn result.
The meter uses the model's context limit, independently of the auto-compact
threshold.

The model picker offers the compaction controls supported by the current provider.
Save them in **Settings > Accounts and defaults > Defaults**, as bycoda defaults or as
account or project overrides. Unsaved edits remain drafts. Existing conversations retain
their own values. Reset a row to inherit the scope above; choose **Default** to use
the provider's own configuration even when a higher scope specifies an override.

Claude Code offers on/off and a token threshold. Codex offers a token threshold,
bounded by the model's reported context window. Codex still compacts when the native
context limit is reached, so it has no Off control. OpenCode 1.x offers on/off through
its isolated conversation process. omp 18.2.1 and newer offer session-only on/off.
Changing these options takes effect on the next turn; resetting restores provider
configuration while resuming the same conversation. Manual compaction stays available.

Grok, OpenCode, Pi and omp cannot take a token threshold for one conversation, so the Host
applies **Auto-compact window** for them. Once the context reaches the chosen size, the Host runs
the provider's own compaction before your next message and then sends the message. It never
interrupts a running turn. If compaction fails, the conversation says so and the message is
still sent. **Default** leaves compaction to the provider.

Grok, Pi and OpenCode 2.x have no Off control, because they cannot turn their own compaction off
for one conversation. Cursor, Hermes and other ACP-based providers have no compact command, so
they use only controls advertised by their own catalog. Unsupported settings are not copied
across providers.

## Routing and decision model settings

Automatic models is edited on the selected Host with one Save bar. Changes remain drafts until Save; a version conflict requires loading the latest settings before saving again. Quota read failures show a retry action; an unknown quota is a separate valid state.

Decision models show the Host used for scanning, local installation and saved keys. The app prefers this computer’s Host, then the first connected Host. Adding a model and testing it are separate steps: a failed connection test leaves the added source available to edit or retry.

In **Settings > Accounts and defaults > Automatic models**, **Set up with rules** (above the tabs) fills the whole draft at once. It adds every active provider account and enabled model that is missing, orders them, fills the groups, binds every job in Jobs and sets subagents and the advisor. Strong models at a moderate price (such as Opus and Sol) come first, cheaper capable models (Sonnet, Terra) next, top-priced models (Fable, Astra) after them and light models last; reviews and planning use a group led by the strongest models, quick replies and helper text such as titles, commit messages and translation go to low-cost models, and Work and Personal groups are created when an account has a kind. The advisor is the strongest model; each provider's best standard and light model become subagents, capped at Medium effort, replacing provider and account overrides of those settings in the draft. Prices come from OpenRouter and capability scores from Artificial Analysis (through OpenRouter), fetched by the Host and cached for six hours; the built-in table keeps the owner-reviewed ordering of known families and is used when the feed is unavailable. **Set up with AI** uses the model selected in the picker. **Automatic** starts with the model bound to **Routing setup**, or the cheapest strong model you can use. Effort follows the job: the main order runs at Medium, groups used only by simple jobs at Low, and groups used by reviews or planning at High; a model without a level gets its closest one, so the same model can appear once per effort. The built-in setup never picks an effort above High: set higher levels on an entry yourself, and an entry you set above High is kept for the High groups. Automatic planning uses standard speed. The planner control can override effort and speed for a planning call. Model order entries in the generated draft use standard speed. Low reasoning effort is available for simple jobs. Groups with the same name are refilled. A setup draft clears rows pinned to removed accounts and cleans up affected group and job bindings. The result under the setup actions names the planner or explains why the built-in rules prepared the draft. Invalid parts of an answer are dropped instead of discarding the whole plan. Review the draft and press **Save changes** to apply through the existing Host-owner and version checks. If the model-order or group limit would be exceeded, nothing is added; reduce unused choices or groups and retry.

Accounts, projects and project groups can be tagged **Personal** or **Work**. An account without a tag, or whose name does not say work or personal, is shared. A run in a tagged project skips accounts tagged for the other kind and moves on to the next entry; if every entry is skipped, the work waits. Fixed models are never filtered, and runs without a project (such as the assistant) are unaffected. A group's tag applies to its projects, its workspaces and their projects. A workspace's own tag replaces the group's tag for the projects filed in that workspace, and a project's own tag replaces both. A workspace's root folder uses the tag of the group or workspace it is filed in. The **Tag** menu shows the tag in use; **Inherited** removes the item's own tag.
