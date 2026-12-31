# Getting started

The Account and Machines steps play a short illustration when opened. They use still
images when decorative animations are off or the app follows your system's reduced-motion setting.

Fresh desktop workspaces open a compact setup dialog with Workspace, Appearance, Agents
and Projects. Account and Privacy & data appear first when needed. Machines appears
after Agents if you have remote computers. Every step is directly accessible and
optional. Navigation and completion actions stay visible while the content scrolls.
The language selector applies immediately. Reopen the flow from Settings → Help and About
→ Setup and help → Getting started → **Open setup…**

- After about a week of use (at least five different days), a quiet notice asks whether
  you want to contribute to bycoda. **Clone and open** asks for a parent folder, clones the
  public repository (Git must be installed), opens it as a project and points to
  CONTRIBUTING.md; an existing checkout in that folder is opened as it is. **Later** asks
  again after 30 days, at most twice more; **No thanks** never asks again. The same action
  stays available in Settings → Help and About → About → Contribute to bycoda. The use counters
  stay on this computer.
- Account (first run only, and only in builds with accounts) offers "Sign in with
  browser" to sync your stats across devices, or "Continue as guest". Guest stays
  fully local and works exactly as before; the step is shown once and you can sign in
  later in Settings → Account. A cancelled or failed sign-in returns to the step with
  the reason and keeps the guest choice. Existing users are not asked.
- Privacy & data (builds with accounts, until both preferences are saved) offers
  **Do not send**, **Ask every time** and **Send every time** separately for anonymous
  statistics and diagnostic logs. The choices save immediately and appear in **Settings → Privacy and security**.
  The step explains what statistics contain and how diagnostic logs help improve the app.
  Installations that skip the statistics choice get one small notice asking whether to share them.
- Workspace selects Workflows, Inbox and Notes. Social Media appears when enabled
  in Settings → Experimental features → Messages.
  Coding, files, terminal and Git remain available. Choices save immediately and
  can be changed in Settings → Files and navigation → Workspace tools. Hiding navigation does not stop running
  work or change account permissions. Active Tasks, Automations, Inbox and Social
  Media shortcuts stay reachable until the user leaves the tool. Notes retains
  its existing enabled/disabled behavior.
- Appearance starts in Dark mode on a pure black background with a dot grid that ripples
  softly, and more strongly while a reply arrives, and with the agent crew off. It
  applies Light, Dark or System mode immediately. Still previews show
  the original uncles and the Star Wars, Lord of the Rings and Matrix crews. Users
  can show or hide the crew or disable
  decorative animations independently; on displays refreshing at 120 Hz or more,
  decorative animations start off until the user turns them on. Spinners, progress
  bars and other pending indicators keep moving there, in small steps. Live backgrounds
  still play there, unless the user turned animations off or the system asks for
  reduced motion. Up to about 118 Hz, HTML scenes draw on every refresh. On
  faster displays they draw about 60 frames a second or more, in even steps. A
  scene's own frame limit works as before. Saving a look or preset stores the
  animation switch only if the user has set it. Decorative
  pulses, the crew and the pacing walker hold their last frame while the bycoda
  window is behind another application. Existing appearance settings are reused.
  Settings → Appearance is split into Theme, Background, Interface, Chat, Typography,
  Motion and Community tabs; search opens the tab that holds a setting. Theme holds the
  palette, mode, accent, tone (hue, saturation, dark lightness) and Interaction
  color, which tints hover, selection and pressed fills from the theme, the accent
  or a custom color with an adjustable strength. Preview in app turns Settings
  into a side panel without dimming, so live backgrounds, the crew and glass can
  be judged on the real workspace; Escape returns to the full dialog.
  Under Background, open Live to choose a scene. For a clear reading area,
  try Starmap, Meteor or Eclipse for night skies, Ripples, Bloom or Tide for
  natural motion, or Spectrum and Cubes for geometric patterns. Like Trace,
  Contour, Flux, Orbit, Hive and Helix, these scenes move at the edges during
  replies and settle into a still frame. Visibility controls
  their strength. With reduced motion the patterns stay still.
  Motion previews the working project effects Pulse, Sweep, Glow, Ripple and
  Beacon. Steady keeps the tint and Off shows only the working status. Working
  color and strength apply to the samples and the project rail. Reduced motion
  keeps the working status visible and any tint still.
  Open Generate with AI from the Appearance toolbar to make a theme, an image, a live
  scene or a motion preset. Generations run on bycoda Host, so you can close the
  screen or Settings, reload the app or lose the connection without stopping them. The
  toolbar button shows running work, new results and failures. While the screen is
  closed, one notice also follows the work until you dismiss it; click it to open the
  screen again. Describe what you want in the message field. The answer appears in the
  conversation, and the chosen result is shown large beside it with Use now, Change
  and Try something else. Themes answer with several look cards; choosing a card only
  shows it, and draws its background image when the look asks for one. Use now applies
  the whole look across every tab with its image, including Chat reading settings and
  motion (a generated theme may turn animations on even on a high refresh display); a
  look without its own gradient switches the previous gradient off, and one without an
  image clears the previous background image. Change image draws another candidate and
  keeps the previous one available while it runs. Every request keeps its own status
  with Cancel or Retry. Results are saved on bycoda Host and stay after a
  restart. Saving an image or live scene removes its result from the list. Theme and
  motion results stay until you dismiss them. If too many are waiting, bycoda asks you
  to dismiss some before it starts new work. If a result could not be saved, bycoda
  says so, tries again several times over about 17 hours, and tries again when you
  open the result. The warning ends once it is saved. This computer's results stay
  when you update bycoda, or when this app pairs with the same Host again, as long as
  the Host's data is kept. Replacing another device keeps its results only if the
  Host confirms the replacement. If you
  remove another device, its results are deleted 30 days after bycoda Host first
  notices. A restart ends running generations. They show as **Interrupted** and
  never start again by themselves. If a saved result is damaged, only that result
  fails. In both cases, a new try is a separate run and can cost money again. If
  bycoda Host does not answer, the status says that it is waiting. If a start
  still has no answer after about 30 seconds, it shows as failed with **Check again**.
  This only asks bycoda Host and never starts the work twice. Saved designs are on
  every tab. Opening a design or result also shows its description, unless you have
  typed text you have not used yet. Ctrl+Enter (Cmd+Enter on macOS) starts a generation.
  A saved look is
  a snapshot of the current appearance and includes the image in use.
  Gradient generation uses the theme generator model and applies when ready unless a
  newer look supersedes it. Selecting a suggested or saved
  theme pre-fills its editable name when saving the current look. Palette and
  saved-theme cards share one grid rhythm. Tone, interaction and scrollbar
  settings place previews beside their controls when space allows.
  AI suggestions keep code and terminal text sizes close, preserve readable
  borders and keep generated artwork visible. Manual controls retain their ranges.
- Appearance → Background lists the layers from front to back: Glass, Color, Chat background and
  Live. Each row shows a thumbnail and summary and opens its editor in place.
  Sidebar and main pane opacity are independent; light mode remains opaque.
  Windows and macOS also require Window glass, which takes effect after a restart:
  Restart now runs the normal quit (saving drafts and asking about running work)
  and relaunches. Linux uses Main pane glass. If the native window update fails,
  retry from the setting.
- The **Chat background** layer's **Chat background layer** switch is on by default. Turn it off
  to show chat images without the readability veil, opacity fade or gradient
  treatment. Text may be harder to read. Image scope and the separate Blur
  control still apply. Background reset and saved looks include this switch.
- The Color layer offers six presets, linear, radial and soft-blend styles, three
  colors, an angle dial and strength. Edits apply while you drag and save
  automatically; only a genuine edit from another window asks for resolution.
  Turning it off retains the design. The background is drawn inside the app in
  either theme, behind chat images and live scenes, and temporarily covers desktop
  translucency without changing the saved glass preferences. Accessibility may
  hide the artwork while keeping the design saved.
- Agents checks local Codex, Claude Code and Antigravity installations. Other
  supported providers can be added from a compact selector; ACP configuration
  opens the existing custom-agent editor. Checkboxes control model-picker visibility.
  Added providers remain listed when setup is reopened, even before installation.
  Missing
  agents link to the provider's installation guide. The CLI path control and
  provider login flow are reused. An installed CLI is not labeled authenticated;
  a successful login in setup displays Signed in. Existing CLI credentials remain
  available through the normal provider integration.
- Machines lists remote computers. **Manage connections…** opens **Devices & sharing**.
  The local sync host is excluded
  from the remote computer list. Remote presence is not presented as proof of a
  successful connection.
- Projects discovers local interactive conversations from Claude Code, Codex,
  Cursor, Grok, OpenCode, Pi, omp, Hermes, Antigravity CLI and OpenClaw and groups
  them by provider, then by usable folder. Providers without a resumable session
  id import as read-only history. Already imported conversations and missing folders are excluded.
  Selected folders import through the existing bounded, cancellable import runner.
  Failures and shortened/history-only imports stay visible in the result screen.
  New folders can be added with the native folder picker. Remote folders use the
  existing remote project picker; remote CLI history is not scanned by this dialog.
  Selections and results remain intact when navigating back to another setup step.

The `bycoda.onboarding.v1` local preference records completion or skipping.
Remembered projects, stored history, restored workspaces and window transfers
suppress automatic setup. Existing workspaces are recorded so clearing their
projects later does not turn an upgrade into a first run. A skipped setup can be
reopened in Settings. Setup does not install providers or import history
automatically. Connection changes use the existing explicit connection controls.
Finishing setup opens the workspace directly. The usage guide is an explicit,
optional action and remains available in Settings.

## Manage providers after setup

**Settings > Accounts and defaults > Providers** shows the provider list and detail, with CLI version and
update actions in the detail header. Settings search opens the relevant part.

- Choose a provider to manage its accounts. The star marks the default provider.
  **Edit account** changes the
  name, color and Personal or Work kind; **Automatic** restores the derived kind.
  Changes save together when you save the editor. The Host stores kind alongside
  name and color. Mobile shows the effective kind; editing requires the Host's
  `providers.desktop.accountKind.v1` capability alongside metadata editing support.
  Claude Code hooks remain a
  provider option here.
- Under **CLI**, use **Check all** and **Update all** or choose a provider to
  check its version and update it individually. Open a
  provider's path control to configure its executable; missing providers offer
  **Set up**. Custom ACP providers use **Add provider**.
- **Settings > Accounts and defaults > Defaults** sets the provider, model, effort and permissions
  for new conversations. **Helpers and delegation** on the same tab holds advisor, image model and subagent defaults. Click or drag the effort capsule to choose a level.
  Choose destinations under **Where these settings apply**. With **All projects**
  selected, use **Apply to** in the save bar to choose the provider scope.
  See [provider defaults](agent-tools.md#cross-provider-advisor-and-subagents)
  for inheritance, skipped fields and retrying failed destinations.
- The provider's **model catalog** controls which models appear in pickers. The header and search stay
  in place while the list scrolls; search appears for longer lists. Changes save
  immediately, and at least one model must remain enabled per provider. The header
  refresh button checks the catalog. Successful checks stay quiet, including when
  nothing changed; failures show a notice. Built-in lists and unavailable CLIs
  retain their provenance or setup guidance.
- **Settings > Decision support** manages connected sources, local discovery, privacy and
  task routing. See [Manage decision models](decision-models.md).

## Guide

In a new session without a project, **Open a project** opens the folder picker and
**Guide** opens the usage guide. You can also open the Guide from View → Usage guide
or Settings → Help and About → Setup and help → Usage guide → **Open guide…**. **Steps** contains
the interactive walkthrough. **Wiki** contains the searchable product reference,
including remote access, permissions, background work and troubleshooting.
Open Wiki from a topic to read its matching article. The bundled reference works
offline. Each article links to its browser edition at [bycoda.codes/guide](https://bycoda.codes/guide).

Maintain the wiki in `src/features/onboarding/model/wiki.json`. Publish that same
file with the website and the account portal: `node scripts/build/sync-guide.mjs`
copies it to both checkouts, and `--check` reports a copy that is out of date. Keep article IDs stable because they
are used as permanent URLs and as links from the interactive Guide.

- **Steps.** Every topic lists a few short steps (Chat with agents has four, including
  choosing the access mode). In the chat composer, hover over or focus the access mode
  icon to see its name. Open the picker to see the available modes and their descriptions.
  A step shows ✓ when it is finished:
  automatically when the app already shows it (a project is open, several projects
  exist, a project is pinned, a session already has a message, you opened a diff, a
  commit or all changes for review, you opened a terminal), when you use the topic's
  primary button, when you finish a quick tour or a "Show me", or when you tick the step
  yourself. Opening a diff or a terminal is remembered in a small local record
  (`bycoda.guide.activity.v1`), so those two steps finish by themselves; the manual tick
  still works for every step.
  The Guide's progress counts finished steps, and a short "First steps" row
  (open a project, start a session, review a change, use the terminal) names what to
  do next.
- **Show me.** A step with a control to point at has a "Show me" button (for example the
  message box, model and access-mode controls, the pin on a project row, Changes,
  Explorer, the terminal and the sidebar tools). The Guide
  steps aside, the control is spotlighted, and Done returns to the same topic. If the
  control is not on screen (no project, the sidebar or a tool is hidden) the spotlight
  says why and offers the action that opens it, plus "Check again". For the pin, the
  help also explains how to make a group (a project's … menu → Move to group → New group…).
- **Quick tours.** Projects, Chat with agents, Changes & Git, Files & search, Terminal
  and Tasks & epics have a Quick tour of three to five steps. Continue / Back, the
  arrow keys, Skip tour and Esc all work. Esc or Skip leaves without ticking steps off.
- **Try it.** Each topic has one primary button that opens the surface (open a
  project, start a session, open Changes, Explorer, the terminal, Tasks…).
- **Tips and shortcuts.** Extra detail is behind a quiet "Tips" disclosure. Shortcuts
  use plain names and show your current keys, including custom or disabled bindings.
  Previous and Next sit side by side at the bottom of each topic.

Progress is stored locally (`bycoda.guide.seen.v1` for viewed topics,
`bycoda.guide.done.v1` for finished steps).

## Guided tour

A one-minute spotlight tour walks a new user through the main controls: the project rail,
starting a session, the message box (`@` files, `/` commands), model and reasoning, access
mode, the Sessions / Explorer / Changes tabs, Changes, the terminal, the background-work tools
(Tasks, Automations, Inbox, Notes) and Settings with the Guide. Every card has a short title,
one sentence and, where it helps, a **Try it** button that does the real thing (open a folder,
start a session, open Explorer, Changes or the terminal, open the Guide) and then moves on.

- **Who sees the offer.** Everyone who has never finished, skipped or declined the tour,
  existing users included. A small notice offers "Take a 1-minute tour" or "Later" once. It
  waits for Quick setup, the Guide and other dialogs to close. If a dialog opens while
  the notice is visible, the notice hides until the dialog closes. "Later" ends the
  offer for good, and so does finishing or skipping the tour.
- **Start it again.** Use Guide → "Take the tour" or Settings → Help and About → Setup and help →
  Getting started → Take the tour. A tour left part-way shows "Resume tour" and continues from
  the card where it stopped.
- **Using it.** The spotlight dims the rest of the window and the keyboard focus moves into the
  card (Tab stays inside it). Next / Back, the left and right arrow keys and the Try it button
  move through the cards, Skip tour or the close button ends it, and Esc closes it and
  remembers the card. The card shows the progress ("3 / 9") and announces it to screen
  readers. It follows the control when the window is resized or scrolled, and the entry
  animation is off with reduced motion.
- **Missing controls.** If a card's control is not on screen, the tour first tries a safe
  navigation (for example showing Explorer or Changes); if that is not possible (no project,
  hidden sidebar, a tool turned off) the card is skipped and the progress count shrinks
  ("3 / 8"). Nothing is created or changed to make a card appear.
- **Stored state.** `bycoda.tour.v1` keeps `completed`, `skipped`, `later` or `paused` plus the
  card to resume from.

### What's new highlights

After an update, features added since the user last looked can be pointed out in the app.

- **Markers.** A small "New" dot sits on the control of each highlight. It disappears when the
  control is clicked or focused, or when the "What's new" tour has shown it.
- **Tour.** The What's new dialog shows "Show me" when highlights are pending, and the Guide
  shows a "What's new" button; both start a short tour of only the new cards (same card,
  spotlight and keyboard behavior as above).
- **Who sees what.** Only highlights whose `sinceVersion` is newer than the version the user
  last handled. A fresh install starts from its own version, so it never gets older highlights
  (the first tour already covers them), and so does an existing user the first time this
  feature runs. Stored state: `bycoda.highlights.v1` (last handled version and the ids seen).

**For developers: adding a highlight.** In `src/features/onboarding/model/featureHighlights.ts`
add an entry to `featureHighlights()` in the release that ships the feature:
`{ id, sinceVersion, target, title, body, reveal? }`. `sinceVersion` is that release (for
example `0.8.0`, not the current one: the current version is treated as already seen),
`target` is the control's `data-usage-guide` name (add the attribute to the control and the
name to `model/usageGuideTargets.ts` if it has none), `title` and `body` use literal `t()`
calls (add the strings to the eight locale catalogs), and `reveal` is an optional safe
navigation action from `model/guide.ts` that brings a hidden control on screen. Remove old
entries once a few releases have passed.
