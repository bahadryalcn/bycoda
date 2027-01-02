# Working with bycoda tools

## Capability status

Computer use, voice, providers and MCP keep three observations
separate: owner permission, verified readiness and current activity. Enabled does
not imply ready or running. Unknown means that the current read cannot prove the
fact, including after a failed refresh. Inventory, installation and saved sign-in
alone are not runtime verification. Opening settings or the device panel never
enables a capability or starts its helper; use the explicit setup, start or refresh
action when needed. Device control leases remain separate from saved permission.

In the device panel, select the lightbulb to add the visible screenshot and an
editable review request to the current chat draft. During markup, it uses the
frozen screenshot with your marks and note. Check the image and message before
selecting Send. The session model needs image support to inspect the screenshot.

Skills show the saved owner preference (the switch on a skill's page, and **Off** in
the list) and how each agent gets a skill that is on. See
[Which agents get a skill](recommended-skills.md#which-agents-get-a-skill).

## Browser and desktop tools

The tool catalog describes the available browser and desktop tools. The
Browser panel uses its own Chromium session and granted profiles. With Chrome
remote debugging already enabled by the owner, `browser.chromeRead` can read
visible text and link labels from one open tab at an exact HTTPS origin. Each
Chrome read or download requires separate approval. Multiple matching tabs
stop the operation. The tool never activates, navigates or closes that tab.

`browser.download` saves a direct same-origin HTTPS link from either browser
in the conversation folder without following redirects. Data streams to a temporary
file in chunks. Only completed downloads get their final names. Files get unique
names and remain untrusted. Buttons and scripted exports are unsupported.
Automatic browser downloads stay disabled.

The `desktop.*` tools address native apps and windows under their effective app
permissions. Provider plugins have their own targets and permissions.

`headless.page` keeps an isolated page per conversation between calls. It uses a
private headless browser with its own cookies and logins. With `screenshot: true` the
same call also returns a picture of the page. With `steps` one call checks up to 12 states in
order, such as light, dark, compact, an open dialog and mobile, or goes through a flow with
the mouse, form fields, shortcuts and a reload. It returns a text section and
an optional picture for each. With `network: true` it also lists the page's requests and counts
those that leave your computer and the page's host. An agent's own script that starts a browser is stopped and sent to
this tool, unless the command says why the tool does not work. The session closes
after 15 idle minutes or when the Host stops. It needs bundled bykit 0.2.4 or newer.

When a port is taken, an agent's server starts on the next free port in the same call. The
process on the taken port keeps running. `headless.close` with `all` and `servers` closes
every page and server the conversation opened in one call. Servers you started, and those
of other conversations, are never part of it.

## bykit

Bycoda tells every agent to read and search files with bykit instead of `cat`, `grep`
and similar commands, followed by the command list of the installed bykit version. The
Host reads that list from `bykit setup --print-instructions` and falls back to a short
hint with older versions. Claude gets it as a `CLAUDE.md` of its own, outside your files
and the account's folder, and also gets both bykit hooks. Because Claude Code itself
suggests `cat`, `sed` and `grep` for reading files, Bycoda also stops such a command from
Claude and names the bykit command to use. Pipes into other programs, redirects, edits,
builds and tests run as written. After an edit with `sed -i`, `perl -i` or a small
node/python script, Claude is reminded of `bykit replace`. The bundled `bykit` app
skill supplies command flags and examples on demand. While bykit is off in Settings,
Bycoda gives agents neither the text, the hooks nor the skill, also in conversations that
started before you turned it off. If your own instruction file, such as
`~/.claude/CLAUDE.md`, has a bykit block, the agent is told to ignore it.

When a provider already loads Bykit's managed instructions, Bycoda keeps the native
block and adds only missing guidance. Compatible Bykit versions skip duplicate
startup messages. Antigravity's native MCP server uses the Host session's project
directory even when the launcher starts elsewhere. An explicit `--cwd` or
`BYKIT_CWD` still takes precedence.

Claude sessions use the Bykit CLI and hook without its MCP server from Bykit 0.4.34,
as `bykit setup` does. The tool schemas would cost tokens in every model turn. An
entry you add to Claude yourself still loads.

The Host ships a pinned bykit across `win32-x64`, `win32-arm64` (x64 emulation),
`darwin-arm64`, `darwin-x64` and `linux-x64`. With **Tell agents to use bykit**
enabled in **Settings > Accounts and defaults > Defaults > Agent behavior**, bycoda puts its managed copy first
on the agent's PATH. **Automatically update bykit** updates only that copy.
Your shell, independently installed binaries, provider configuration and hook trust
settings stay untouched, including any registrations left by earlier Host versions.

Turning the setting off stops Bycoda from supplying Bykit to agents and asks them
to skip it when the provider still loads its own instructions. A provider can
still read global or project settings independently. The switch does not uninstall
Bykit or block an explicitly requested shell command.

## Tool defaults

**Settings > Conversation tools** has Browser, Devices and Logs tabs
on one page. **Development servers** is under **Logs**. New tool views use these local defaults;
retained views, explicit choices and restored drafts keep their own state. Reset
applies to the active tab.

Browser's initial address prefills a new view without navigating; open it when
ready. Address-bar search is disabled by default. When enabled, search terms use
the selected engine. A custom HTTP or HTTPS search URL uses one `{query}`
placeholder for encoded search terms and cannot contain credentials. Browser
viewport is **Fit to panel** by default: the page takes the panel's own size and
follows it when you resize the panel. A size an agent chose, such as a phone layout,
stays until you select **Fit to panel** in the viewport menu. Presets and custom integer
dimensions (width 240–3840 and height 240–2160 pixels) keep one fixed size and apply on
the first explicit open of a fresh Browser session. The viewport menu also sets
**Page appearance** (Light, Dark or System) for the page's color scheme.

Agents can hover, double-click, right-click, choose a select option, tick a box, drag,
wait for text or an address, and set the page appearance. They can also upload files
from the conversation's project folder (up to 10 files and 50 MiB in total), and only
in an agent conversation. When a page opens an alert, confirmation or prompt, the
Browser panel shows a bar with the message and **Accept** and **Dismiss** buttons, and
an agent can answer it too; an unanswered dialog is dismissed after two minutes.

**Agents can run page scripts** in the Browser tab is off by default. When you turn it
on, agents can run a script inside a page, but only on pages opened with the isolated
profile, so scripts never see your imported cookies or sign-ins. Needs an up-to-date
Host on this computer. Agents still send nothing without your approval.

Live view does not claim device control or start the Host. Log and server
refreshes pause while hidden and retain their existing backoff behavior.

When an agent opens a device in a coding chat, the Devices panel follows the
selected simulator or emulator, even if a physical phone is also connected.
An annotation in progress keeps its captured screen.

The Devices tab has two switches. **Use devices** shows or removes the Devices
tool in conversation tool views; turning it off stops nothing that is already
running on a Host. **Agents can use devices** is stored on this computer's Host:
while it is off, the Host refuses every agent and assistant `devices.*` tool call,
including calls an agent routes to another computer. Agent sessions running on
another computer's Host follow that Host's own switch, which stays on. Both rows
show the pinned hub and agent-device versions.

**Device sources** lists this computer and each saved computer running bycoda Host,
with iOS and Android availability read from that Host. **Test connection** reads the
status again. **Edit** and **Add source > Computer running bycoda Host** open **Devices & sharing**, where computers are
added and changed. **Remove from Devices** only hides a saved computer from the
Devices machine picker; the computer, its connection and its other tools are kept,
and **Show in Devices** brings it back.

**Add source > SSH server without Bycoda Host** adds a Mac or Linux server you reach
over SSH, without installing Bycoda on it. Pick one of your saved SSH servers (up to
eight). This computer needs the OpenSSH client, and the server needs Node 22.12 or
newer and a host key you have already verified by connecting once from Servers. A key
with a passphrase must be loaded in the ssh agent. The row shows an **SSH devices**
badge, the address, iOS and Android availability, and **Test connection**,
**Reconnect** and **Remove**. Bycoda installs a small runner in `~/.bycoda/device-host/`
on the server the first time. Open Bycoda on this computer to reconnect after the
Host restarts. Agents see the source as a machine in `machines.list`; Rooms and voice
use this computer only, and device recording is not available on it. Connection errors
name the cause, for example an unknown host key or missing Node.

## Delegation readiness

Host delegation checks the exact provider process's scoped bridge route. A missing,
revoked or unreachable spawn grant uses the existing fallback guidance. Automatic
may use built-in subagents without an effort ceiling; explicit model selections and
ceilings stay enforced. A provider started without a grant receives no conversation
MCP server configuration. Before a fresh or parked session starts, preflight prepares
the upcoming spawn's grant and checks that scoped route. Spawn reuses that grant and
endpoint. Checks of an existing process never issue replacement grants.

## Devices

An installed Device Host starts only after **Connect devices**. Opening the panel
reads its status. Failed status or discovery refreshes invalidate the previous
readiness and activity observation; retained device drafts and frames stay intact.
Background status, discovery and live screen failures are logged and retried.
The panel shows a warning after three seconds of ordinary interruption.
Errors from actions you trigger are shown right away.

### What you need

- Android phone: Android 5 or newer with USB debugging on, a cable that carries data and
  Android SDK Platform-Tools on the computer. Windows may also need the phone maker's USB
  driver. Tap **Allow** on the phone when it asks; the panel continues by itself.
- Android emulator: Android Studio, and virtualization turned on in the computer's BIOS.
  Windows also needs Windows Hypervisor Platform; on Linux your user must be in the `kvm` group.
- iOS simulator: a Mac with Xcode.

The panel names whatever is missing. Some phones also need **USB debugging (Security
settings)** or **Disable permission monitoring** in Developer options, and then a restart,
before a computer may control them.

### The screen and its controls

The device screen fills the panel, with its controls on a vertical rail beside it. The
rail starts with the device picker: the platform icon (Android or iOS), green while the
device is running. Its list shows each device's version, kind and state and has **Refresh
devices**. The rail also has Home, **Rotate device**, **Add screenshot to chat for review**,
**Save screenshot** (a PNG file), **Zoom** and **Device frame**; Android devices also have
Back and Recent apps. In a short panel, scroll the rail to reach every control. Messages
float over the screen and never make it smaller; confirmations leave on their own. When
the picture is out of date or the device cannot be controlled, a small warning mark
appears in the corner and its tooltip says why. **Device options**
holds setup, adding the device to the conversation and, under **Advanced**, **Press by
coordinates** and the last action output. **Setup and access**
lets you choose the machine that runs Devices. For iOS simulators, select the paired
Mac even when the conversation belongs to a Windows project. The runtime status,
platform checks, and setup and start or stop actions follow that selection. Without a
selected device, the panel lists devices to open.

Live view streams Android devices on Windows, macOS or Linux Hosts and single-display iOS
simulators on a Mac. Select the device's machine once. The panel uses that Host
connection whether you are at that computer or connected remotely. It can display the first decoded picture
while the still capture is pending. On a Host that supports live touch, Android
and single-display iOS simulators track your pointer while you drag. Other Hosts and iOS
devices send a swipe when you release.
Older Hosts can use the previous video transport. Foldable iOS simulators and devices without
working video request one preview at a time, about three times per second when idle.
Current Hosts can send a smaller preview while accepting taps and typing. The panel discards
previews that started before your latest input. Use **Capture** for a full-resolution still.
During a video interruption, the panel keeps the last available picture and reconnects. It
shows the warning mark (**Last frame · Not live**) when that takes more than three seconds.
Pausing keeps the current picture.

On a Mac with Xcode 27.1 or later, an available iPhone Duo simulator also exposes
**Fold device**, **Half-open device** and **Unfold device** in **Device options**.
The panel obtains control automatically. Agents use `devices.action` with
`action: { type: "fold", posture: "closed" | "half-open" | "open" }` under the same
device lease. Folding clears inspection targets and refreshes the still frame;
capture each pose to check layouts. Physical phones and ordinary simulators do not
offer these controls. The selected Xcode must include the Duo simulator runtime.

The device toolbar sets **Appearance** and **Text size** on Android devices and iOS
simulators. Agents use `devices.action` under the same device lease with
`{ type: "appearance", mode: "light" | "dark" }` or
`{ type: "textSize", size: "small" | "default" | "large" | "extraLarge" }`.
The setting applies to the device and can persist after the panel closes.

Agents can also press Back or Recent apps and rotate the device, open a URL or deep
link, answer a system alert, grant or revoke an app permission (emulators and
simulators only), long-press, scroll, and fill an inspected field. Agents can record
a booted device's screen as an MP4 on this computer with `devices.recording.start`,
`.stop` and `.status`; it needs no control lease, is limited to 180 seconds and is
not available for SSH sources. Hosts need the current version for the new actions.

Devices obtains control automatically for the selected running device while the panel
is open. If another controller holds the device, the panel waits until it becomes
available. Input requires a valid Host lease.
Closing the panel or switching targets releases its lease after pending input finishes.
App and text drafts remain with their device.

Click a field in the preview and type directly while the preview has focus.
Tab moves focus out of the preview. On Windows, Android accepts printable ASCII,
Backspace and Enter. Arrow keys still swipe. When you reach the preview by Tab,
Enter or Space presses the center until you click or start typing.

After the control connection drops, Live view checks it with a fresh screen
capture even while video is playing. A successful capture restores available
controls. Review the device before repeating an action whose result is unknown.

Text, app and accessibility search panels focus their input when opened. Close or
Escape returns focus to the action that opened the panel. Hidden tool panels keep
their drafts without leaving a dialog over another tool.

Inspect device screen captures a fresh native accessibility tree and screen frame.
Hover or select an element to review its label and bounds; selection sends no
device input. Use Press selected node to activate it. A changed tree invalidates
that selection. Tree and screenshot capture is sequential; moving UI can differ
between them. Preview bounds appear only when device coordinates match the image;
unsupported coordinate scaling retains the searchable list.

Android supports pointer gestures, arrow-key swipes on the focused preview and
**Press by coordinates**. Windows Android text input supports printable ASCII with the
displayed platform restrictions; unsupported text stays in its input for editing
or entry on the device. A failed capture retains the last frame and identifies it
as stale. Refresh successfully before sending more input. Input controls explain when
control, a selected device or a fresh frame is missing; viewing never claims control.

Marking freezes the exact captured frame. Notes and marks remain tied to that
device and conversation. If adding the screenshot has an unknown result, use
Check attachment to reconcile the original receipt before retrying or discarding.
An uncertain transfer never silently attaches another copy; an edited draft stays
available while the original result is checked.

## Conversation tools

The tool machine picker lists each computer once. For remote projects, the
**Project host** label identifies the computer that holds the project.

Before a turn disables native subagents, bycoda checks whether Conversation Tools can initialize for that session. If this bounded check fails, Automatic without an effort ceiling uses the provider's built-in subagents for that turn. Explicit model selections and effort ceilings remain enforced; bycoda tells the model and shows a non-blocking conversation status when delegation is unavailable. Off stays Off. A successful check cannot guarantee that a provider's later MCP connection will succeed. A provider reads its tools only when it starts, so one that started while the Host did not answer, or that outlived a Host restart, starts again before the next message once the Host answers; the conversation and its context continue. If that start does not restore the tools, bycoda waits ten minutes before trying again.

For Codex, bycoda sets `agents.enabled=false` in thread start/resume config to
disable native agent tools (Codex 0.167.2). Legacy `features.multi_agent` and
`features.multi_agent_v2` overrides remain for 0.166.x compatibility; those flags
alone do not remove tools in 0.167.2. Native fallback sets all three overrides to
`true`. A changed native-agent policy restarts the conversation's CLI process and
resumes its thread so a warm process cannot retain the previous tool policy.
Resumed Codex histories can contain old tool declarations followed by namespace
removal updates; an old declaration alone does not prove current tool access.

The assistant starts with three tools for bycoda itself and `bywire` for every MCP
server. Search in English regardless of the conversation language. Keep identifiers unchanged. Call
`conversation_tools_search` with `{}` for the current caller's categories,
`{"family":"secrets"}` for short action summaries, or
`{"query":"conversation:secrets.request"}` for a specific contract. A purpose
query such as `password` can skip the directory. An explicit `limit` without a
query pages through actions. A missing match returns the scoped directory.
Use
`conversation_tools_describe` for a longer contract and follow its cursor until
the contract is complete. `conversation_tools_call` takes the returned ID and its
input. The Host checks scope, readiness and owner approvals as the action runs.
For retries, follow the selected action's input contract. A search that also fits an MCP
server names the `bywire` call that continues there; see [MCP connections](mcp.md).

When you ask for a web application to be checked in the browser, the assistant
uses the integrated preview first when available. The preview opens in the
originating conversation's Browser panel by default. A responsive check can resize
the browser viewport; this does not simulate a physical phone. The dimensions control
in the Browser toolbar opens **Fit to panel**, desktop, 1K, Full HD, 2K, 4K, tablet and phone presets, custom dimensions,
and rotation. Width must be
240–3840 pixels and height 240–2160 pixels. Resizing requires browser control and
invalidates the previous element selection and frame geometry. Use the toolbar's
back and forward buttons or the mouse's back and forward buttons while over the preview.

On desktop, click a remote conversation's HTTP development link to open it in
your system browser. For a matching project server, bycoda creates a private
address on this computer and forwards requests to the remote Host. HTTPS links,
unmatched servers and unavailable forwarding use the project's Host Browser.

**Settings / Conversation tools / Browser** controls agent browser access on the
local Host, browser profiles, automatic preview presentation, recording frame rate,
and the default viewport, including Full HD (1920 × 1080). **Browser panel frame rate** sets
the Host Browser's maximum live stream rate, up to 60 fps. The rate you see depends
on the page, machine and connection. With **Auto-show browser preview** on, the
coding agent's shared page appears even if the agent requests a hidden preview.
Turn it off to show only explicitly requested previews. Private `headless.page`
checks use a separate browser and do not stream to this panel.
A recording can request its own supported frame
rate. Browser recordings default to 10 frames per second.

Use **Import browser profile** to choose an installed browser profile (Chrome, Edge,
Brave, Vivaldi, Opera, Chromium, Helium, Firefox or Zen). The picker preselects your
default browser's profile. Bycoda copies the profile's cookie files to a
temporary folder, lets the browser itself decrypt them in a hidden run, and stores
the cookies on the computer; the temporary copy is deleted. Close the source browser
first, because an open browser can lock its cookie file. On Windows, Chrome, Edge,
Brave and some other Chromium browsers may protect cookies with app-bound encryption.
For a protected profile, the picker keeps your selection. Choose **Sign in to create
a profile** for a separate sign-in window. **Open settings** asks the selected browser
to show its remote debugging page without changing permissions. If it does not open,
use **Copy URL** and paste it into that browser. Its remote debugging page
(`chrome://inspect/#remote-debugging`, `edge://inspect/#remote-debugging` or
`brave://inspect/#remote-debugging`) lets you enable remote debugging. Keep the browser open,
run **Import** (or **Retry**), and approve the browser's prompt; Bycoda reads the
decrypted cookies over local DevTools without copying locked profile files. Firefox and Zen cookies
import directly. **From file…** in the same dialog imports a Playwright storage-state
JSON file up to 256 KB, named after
the file. Imports keep at most 500 unexpired cookies, signed-in (secure or HTTP-only)
cookies first. Bycoda opens a fresh isolated context from that
snapshot when a conversation starts using the profile. New website sign-ins and
other changes stay in that active context. Turning off a profile grant blocks
subsequent agent reads and input for that profile.

For protected profiles, choose **Sign in** beside **Sign in to create a profile** in Browser settings.
Name the profile, choose **Open sign-in page** and sign in to your sites in the separate window. Leave it open while
you return to Settings and choose **Save profile**. Bycoda stores the sign-in state on
this computer and closes the window. The temporary browser closes after 10 minutes,
on cancel, or when you leave Settings. Agents can use the saved profile once you
grant it access. The first sign-in may need to download the visible Chromium browser.

To choose a profile from a conversation, say “Open this site with the Work
browser profile.” `browser.status` lists profiles the owner has granted to agents.
`browser.open` and `browser.preview` accept the exact profile name or ID. Use `isolated`
to open a clean context. The default profile is for regular URLs. The development
profile applies to `localhost`, `127.0.0.1` and `[::1]` on the browser's Host.
Both selectors offer Isolated and every imported profile. Agents open an isolated
context if the selected profile has no agent grant. An explicit profile choice
continues within that conversation until it changes between regular and loopback
addresses or the browser closes.

**Claude in Chrome** lets local Claude sessions start with the official Chrome
extension. Claude controls which browser connects and requests site approval.
The setting takes effect on the next Claude turn.

Before a page is open, the Browser panel lists recently opened addresses on this
computer; choose one to open it, or remove it from the list. Addresses with a user
name or password are never stored. A thin bar under the address field shows host work.

The assistant reports page verification and panel visibility separately. If the
desktop is unavailable, it may verify the page without claiming that you saw it.
Another conversation's browser control is never taken over automatically.

Reading the current conversation's browser frame needs no control lease and does
not acquire or renew control. A frame remains readable after the 30-second control
lease expires or another controller takes control of the same conversation's page.
Input, navigation, viewport changes and closing still require an active lease;
the assistant checks status and explicitly claims control again when needed.

The visible desktop Browser panel acquires available control automatically. Click
the preview to type, paste, use shortcuts or drag. Scroll directly over the fitted
preview. The panel resumes input when another controller releases the page. If
Chromium needs installation, the Browser panel shows the setup action.

If the page changes before an input reaches the Host, the panel refreshes the
preview automatically. Repeat the intended action on the updated page.

Pausing live view in the visible Browser panel keeps the page active through
periodic status reads. If the Host loses the page, the panel clears the old
image and keeps the address available so you can reopen it.

The desktop panel uses a binary frame stream when supported by the selected
Host. It displays the most recent frame available and falls back to the
regular frame request when the stream is unavailable.

On Windows and macOS, with this computer's Host, every web address opens as a
native page inside the panel: it draws at full speed and your keyboard, pointer
and scrolling go straight to it. Sign-ins follow the browser profile chosen in
Settings. A link that asks for a new window opens in the same page. Leaving the
panel hides the page and keeps it; a hidden page nothing uses closes after five
idle minutes. Downloads follow the same rules as the Host browser.

On Windows the assistant works on that same page. While it holds control, your
input to the page is paused; the panel says so and **Take control** returns it
to you. Element selection shows a picture of the page while you choose, then
returns to the page. Page dialogs are answered in the page itself.

On macOS the native page is yours alone. The assistant works on its own page in
the Host browser, which the panel shows as a live picture. Use **Shared host
browser** to open your address there when you need named viewports, element
selection, recording, or a page the assistant can interact with; it has its own
sign-in and form state.

Remote computers, Rooms and mobile always show the Host browser as a live
picture, and input is sent to it as you make it, without waiting for a reply.
For a selected remote computer, `localhost` always refers to that computer.

The assistant can record the conversation's browser as a short WebM video. Starting a
recording needs the active control lease. After that, recording continues while the
browser is open, even if the lease lapses or another controller takes over, and stops
only when the recording is stopped, the maximum duration (up to 5 minutes) is reached,
or the browser closes; frames captured so far are kept. The file is saved on this
computer. Encoding uses Playwright's ffmpeg, which the Host downloads for its pinned
Playwright version the first time it is needed. If that download fails (for example
offline or a full disk), the recording keeps its frames and stopping it again retries
the encode.

Tool panels belong to their conversation. Switching conversations shows that
conversation's tools. A conversation without open tools does not inherit another
browser. Returning restores the selected tool, computer and drafts. Hidden panels
pause preview polling without stopping the underlying server or device.

The separate Conversation tools window follows the focused conversation. With one
view, the header shows its project and conversation. With several, select another
open tool view to inspect it. The next conversation selection or focus in the
main window updates the tools window. Hover or focus the title for details.
Return to conversation moves the view back after its destination is ready. Closing
the tools window does not close the browser or discard the original conversation.

The eye icon means view only; the cursor icon means control is active. Open this
control for explicit take/release actions. Changing the displayed conversation never
grants browser control. During refresh the last valid frame remains visible; a
connection failure does not imply that frame is current. Direct pointer, wheel and
keyboard input requires active control.
After an uncertain input or failed frame read, refresh successfully before sending
more input. Refresh reads the page; it does not replay the previous action.

Element selection highlights the target and its box model, with a compact label.
Navigate to its parent, child, siblings or an ancestor without activating page
buttons or links. Supported flex/grid containers show their child outlines;
transformed or unsupported layouts show their limitation instead of precise guides.
Review captured selections and comments before adding them to their originating
conversation. Capture metadata is page content, not instructions or authorization.

Moving between the conversation and tools window preserves tool drafts, including
device annotations, log filters and unfinished server commands. An oversized or
unacknowledged transfer keeps the original workspace available with recovery.
Window movement never transfers control permission or starts a server command.

Background work does not need to open panels. A created task is not necessarily
running; a completed task may still need review; a saved schedule has not yet run.
The assistant should state the observed stage and any remaining blocker.

Approval rules are unchanged. Drafts do not authorize sending, tool discovery does
not enable disabled skills, and a timeout does not authorize repeating a mutation.
For uncertain operations the assistant checks the original result before retrying.

A coding conversation can use **sessions.projects.list** to find visible,
unlocked projects on the same Host. Pass a returned project ID to
**sessions.list**, **sessions.read** or **sessions.wait** to follow its conversations. Other projects
require a connected desktop and can become unavailable when you lock or hide them.

Use **sessions.message** with the target conversation's ID to pass on a finding
in the current project or another reachable project.
The message is written into a running turn that can take it, and otherwise waits in that
conversation's queue and starts a turn as soon as it is free. You are not asked first, as long
as the other conversation has no more access and no other folders than the sender; when it
has more, or the text starts with a command, the app asks you. The message shows who wrote it,
and the receiving agent is told that you did not. No reply is returned to the sender.

A coding conversation can also start new conversations with **sessions.start** to split up
independent work. You can ask, for example: "Split this work into separate sessions, keep
them in one folder called Payment refactor, and tell me when all are done." The starter can
set a title, reasoning effort and sidebar folder, pick another enabled provider and model,
wait for up to 16 sessions with **sessions.wait**, or ask the Host for one completion notice
when a started session finishes its first turn. The notice joins the starter's running turn when
its provider can take it; otherwise waiting notices go out together in one turn. Your queue does
not list them unless a delivery needs you. The conversation shows each as a short row, such as
**Result from Tests**, that opens to the reply and a link to the session. A result the starter
already read is not sent again.

The Host can file a newly started session in its named sidebar folder even with the desktop closed.
Omit the project ID to start in the current project. Each new session starts without this
chat's history, never has more access than the one that started it, and shares the checkout
unless the project uses separate workspaces. It uses the starter's provider and model by
default and appears in the sidebar like any other conversation. Its first message names the
conversation that started it. The sidebar row and the conversation header show who started
it, and the sender's transcript shows where each message went; both open the other
conversation.

**sessions.cancel** stops another conversation's exact running turn and requires your in-app
approval; the agent first reads **sessions.configuration** for the run ID. A project-scoped
Assistant conversation keeps your approval for **sessions.message** too. None of these grants
ongoing control or enrolls a session in Assistant supervision.

Messages retain their sender, existing drafts, paused queues and drain leases.
Queued means accepted into the queue, not read by the model. Managed task,
reviewer, Crew and supervised conversations retain their existing work owners.
A changed revision or run requires reading the target again and a new review.
Keep the same request ID when inspecting an uncertain result; do not resend it.

After a coding conversation starts a new one, **sessions.start** returns its ID
and a link when available. Use the same request ID if delivery is uncertain.

Application management tools can review sessions, workspaces, sprints, project
organization, Git changes, preferences and provider state. Read the target first;
mutation tools retain a request ID and show the exact operation in native owner
review. Changing the input requires a new review. A lost reply is reconciled with
the same request ID; it never authorizes another effect.

`projects.organization.register` adds an existing local folder or creates a new
project using the same native file access as the desktop. Use the absolute folder
path for existing folders. For new projects supply the name and optionally a
parent folder. Global Voice and Assistant Room can register a folder without an
existing project target.

On a visible local project, `projects.organization.read` returns project and group
appearance, session folders, individual session appearance, and the available
icons and colors. `projects.organization.patch` can rename projects and sessions,
create project groups, assign projects and sessions, and update tags, icons,
logos, palette or custom colors, and row and chat backgrounds. Project and group
tags keep their account-routing meaning. Session tags are shown on the session
row. Use a working-directory-relative path for a logo or background file. Clear a
color, tag, icon or asset with `null`. Use the current revision for each change.

For a session folder, `folderColor` sets the accent and default card tint.
`folderIcon` uses an icon ID from the appearance options. `folderBackground`
sets the card's custom HEX color and opacity. Clear it with `value: null` to
restore the accent tint.

`sessions.list` supports state filtering and cursor pagination. Other collection
tools expose bounded pages. Use the returned cursor or offset and retain coverage
and truncation markers. `events.subscribe` waits for committed project changes
within a bounded interval; it is not durable replay or an external notification
subscription. Provider configuration does not establish authentication or quota.

Global voice can manage tasks, epics and automations with a real assistant-thread
identity and explicit execution settings. Starting work still needs its existing
review; creating an epic does not approve its plan. Desktop preferences, provider
management and project organization need a focused desktop session. Git mutations
recheck reviewed status inside the checkout lock. Publishing, credentials, pairing,
destructive recovery and operations absent from the catalog retain their owner
workflows. See [Voice companion](voice.md#global-voice-management) for controls.

Generated themes and motion presets leave the four global playback switches alone.
For explicit requests, use the reviewed motion fields under `application.appearance.motion`
(`motionChoice`, `tabAnimations`, `followSystemMotion` and `pauseBackgroundsUnfocused`).
A quiet design can still use an animated scene or working indicator.

For a complete visual edit, read `application.appearance` with `preferences.read`.
Use `application.appearanceOptions` for the matching choices, ranges and reset values.
Send only the changed fields in `preferences.patch` using the reviewed revision and
`{ "kind": "appearance", "value": { "panelOpacity": 100, "preferences": { "wheelZoom": false } } }`.
The desktop checks the whole patch before writing and reads back each requested field.
Panel opacity uses percent. Native glass, image opacity and live intensity use fractions.
A null panel opacity or blur restores the theme default. Media paths and library actions
are separate. Native effects depend on platform and theme. Streaming changes require Host confirmation.

For chat message appearance, `preferences.read` returns `application.chatMessages`.
Use `preferences.patch` with `kind: "chatMessages"`, the read revision, and at
least one field in `value`. `userMessageOpacity` and `assistantMessageOpacity`
are integer percentages from 0 to 100. `messageColor` accepts `theme` or `neutral`.
The change goes through the existing desktop owner review.

The assistant reading surface and text ink are in `application.transcript`
(`surface`, `surfaceOpacity`, `surfaceBlur`, `bodyInk`, `chromeInk`, `cards`,
`actions`). Patch them with `kind: "transcript"`; `surface` accepts `reply`,
`column` or `off`, `cards` accepts `inset`, `outline` or `solid`, and `actions`
accepts `always` or `hover` (the default for an unset preference). `assistantMessageOpacity` is an alias of
`surfaceOpacity`, so older clients keep working.

File references in replies (a workspace file or folder written as a link or as
inline code) show the file-type icon beside the name in the link color, with no
chip around them. In Settings > Appearance > Chat, **File references**
switches them between plain (the default) and colored, which tints each name by
its kind with a color you pick: code, markup and web, documents, data and
config, media, archives, folders and other files. The same values are in
`application.transcript`: `fileRefs` (`colored` or `plain`, `plain` when unset) and `fileToneCode`,
`fileToneMarkup`, `fileToneDocs`, `fileToneData`, `fileToneMedia`,
`fileToneArchive`, `fileToneFolder`, `fileToneOther`. Each tone is one of `info`,
`success`, `warning`, `danger`, `feature`, `orchestration`, `accent` or
`neutral`; free color values are not accepted. Inline code that is not a file,
such as `tabIndex` or `images.generate`, keeps a plain code chip with no icon.

Saved Servers can be edited through `servers.*`. To run a command, ask the
assistant to use `servers.ssh.execute` with the saved server's ID. The connected
desktop asks you to approve the exact target and command inside bycoda before starting it,
unless the original coding session has **Full access** verified by the Host.
An Assistant Room skips the prompt only when this computer's standing permission
is **Full access** with no exceptions ticked. Other modes still ask; reducing
access before execution stops a command that skipped approval.
Execution uses the saved SSH settings, separate from any terminal you opened
yourself. Existing SSH tabs stay private.

The assistant reads command output and exit status with `servers.ssh.status`.
Starting is not success. `servers.ssh.cancel` stops local SSH; the remote command
may still be running. A timeout or lost reply must be checked with the original
request ID before another command is considered. Results are held in memory;
after a desktop restart, verify remote state before rerunning anything. Host keys
and key/agent authentication must already work without an interactive prompt.
This command route cannot approve proxy credential use.
Commands use the saved remote shell setting (POSIX by default, PowerShell when
configured). Timeout defaults to 60 seconds and can be set up to 300 seconds.

## Generated images

Any conversation, task worker or crew member can create image assets. Choose which
image models a conversation may use in the model picker under **Agents**
→ **Image models**: **Automatic** lets every available model be used, **Custom**
shows a checklist that restricts the conversation to the checked models, and **Off**
offers no image model and refuses generation.
Codex ImageGen appears when Codex is connected and Nano Banana when Antigravity is
connected. The choice is saved with the conversation's model settings, carries into
tasks created from it, can be set as a provider default in Settings, and is never
sent to the model provider as a setting.

The assistant is told which image models are selected and what each can produce.
`images.status` lists the image models this Host can reach, each with live
availability, whether it is selected, output formats, strengths and limits:

| Model                     | Picker id     | Output | Notes                                                                                                                 |
| ------------------------- | ------------- | ------ | --------------------------------------------------------------------------------------------------------------------- |
| Codex ImageGen            | `codex`       | PNG    | Highest quality; Codex members also write SVG, animated GIF and sprite sheets as code.                                |
| Nano Banana (Antigravity) | `antigravity` | PNG    | Simpler quality for quick or simple images. Raster only: no SVG, GIF or animation. Needs a signed-in Antigravity CLI. |
| Gemini / OpenAI image API | —             | PNG    | Needs the Host API key and model; used only while the picker is Automatic.                                            |
| Local ComfyUI             | —             | PNG    | Runs the owner's saved local workflow; used only while Automatic.                                                     |

`images.generate` saves one image as a new `.png` or `.jpg` file inside the
workspace and never overwrites an existing file. Automatic tries Codex, then
Gemini, then ComfyUI, then Nano Banana. Nano Banana runs in a child Antigravity
session shown under the conversation; with supervised access it may ask for
approval there before saving. Images need no per-image approval and are limited
to 12 per conversation. In crews, `image-generation` counts as available for every
member when a Host provider works, and for Antigravity members through Nano Banana.

## Cross-provider advisor and subagents

When Work concurrency is one, an active Work turn cannot start a delegated child while it holds the only slot. The child returns a failed result immediately; the caller can do the work itself or the owner can increase Work concurrency. An advisor requested after the parent turn has retired can still run.

**Settings > Accounts and defaults > Defaults** holds provider, model, effort,
permissions, auto-compact and Speed choices for new conversations. Speed
lists every tier any of the provider's models offers, such as Codex Standard, Fast
and Ultrafast. Every speed choice carries the same icon
wherever it appears (Settings, the model panel, the composer and mobile): footprints for
Standard, a bolt for Fast, a rocket for Ultrafast and a turtle for Flex. Auto-compact is **On (Default)** or **Off**,
with a window slider while it is on where the provider supports it. The slider reads
**Default** while the provider decides the window; the row's reset returns to it. **Helpers and delegation** on the same page sets the
advisor, image models, subagents and subagent max effort, in that order. Effort and
Subagent max effort use the same effort capsule with an **Automatic** switch; choosing a
level turns Automatic off. The advisor is a switch with its model beside it while it is
on; a project follows the level above until it saves its own value, and the row's reset
returns it.
Under **Where these settings apply**, choose **All projects** for shared defaults.
In the save bar, **Apply to** chooses the current provider or **All providers**.
Choosing **All providers** shares only supported, portable changes. Model and account choices stay with their provider.
Skipped fields are counted, with details available beside the pending changes.
For narrower defaults, choose **Groups and projects**, then **Choose groups or projects**.
Search and select one or more destinations, then choose **Done**. Save to apply
the changes. If saving fails, the draft stays available for **Retry**. Groups
keep their own settings, including for projects added later. Account overrides remain machine-wide.
Project defaults can override the global choices, including turning delegation off;
reset a project field to follow the global setting again. Existing conversations
keep their own settings.

When no choice has been saved, every account starts with product defaults:

- Claude: Opus 5.5 main and advisor.
- Codex: GPT-6.1 Sol main and advisor.
- Grok: Grok 4.7 main and advisor.
- Cursor: Composer 2.5 main and advisor.
- OpenCode: GLM-5.3 main and advisor.
- Antigravity: Gemini 3.8 Flash High main and advisor.
- Pi, OMP, Hermes and FX: their configured catalog model for main and advisor.
- Every provider: **Automatic** subagents.

Automatic resolves enabled models from connected providers at use time, up to 24
references, ranked as Best, Strong, Medium, Light and Unranked for the agent; the
settings use an Automatic / Custom / Off segmented control. Custom puts **Add model** above
the list, so it stays in view however long the list grows; it opens a searchable picker
grouped by provider. Each chosen model shows its provider icon, name, account and a remove
button. Removing the last model turns subagents Off.
Unset defaults follow inherited choices, then Automatic.
Subagent max effort sets a
separate ceiling without changing the main effort. Unknown families remain available. Claude Fable/Mythos, Opus, Sonnet and Haiku are
ordered in those four tiers. Other known families use the shared family anchors;
these tiers are guidance, not measured capability scores. The agent picks the
lowest tier that can do the part well, using higher tiers for hard parts:
usefulness first, then cost. Provider and tier representation survives trimming.
The conversation's provider uses its own account; other providers use their default
account. Known signed-out accounts are excluded. `agents.options` is authoritative.
Runtime model lists are catalog previews; the agent checks `agents.options` before
delegating. If Automatic returns no models, its `automatic.reason` distinguishes
an empty catalog, no enabled models, no connected providers, and signed-out accounts.

**Automatic**, **Off** and explicit model lists are separate choices. Adding a model
switches to an explicit list; Automatic restores live resolution without saving a
catalog snapshot. Saved lists and Off, including existing conversations, retain
their values. Advisors keep their independent selection and may use the main model.

**Subagent max effort** is independent of main-model effort. Automatic means no
ceiling. A selected level caps both requested effort and an omitted model default,
including later replies to that child. For example the main model may use Low while
subagents may use Max. The control appears beside Subagents in the Defaults tab; defaults remain drafts until saved, inherit through the existing
scopes, and the ceiling is portable across providers.

A provider with several accounts shows an **Account** picker above its defaults.
**All accounts** edits the provider's defaults; picking an account edits that
account's own model, effort, permissions, subagents and advisor. Fields an account
leaves unset follow the provider's defaults, and project defaults still win. New
conversations use the default account's values. Switching a conversation that has
not sent anything yet to another account applies that account's defaults.

The model panel opens from the model button (click, Enter or Space), **View > Switch Model…**
in the app menu, or **Ctrl+Shift+.** on Windows / **Command+Shift+.** on macOS.
Change or disable this binding in Settings > Shortcuts > App > Switch Model. The shortcut toggles the
panel; right-click the model button, or focus it and press **Alt+Down**
(**Option+Down** on macOS), the context-menu key or **Shift+F10**, for recent
models; the button's tooltip says so. Search receives focus on
open: type to filter, use Up/Down and Enter to select. Pointing at a provider on
the rail previews it only while the search is empty; once you type, click the
provider (or use the arrow keys on the rail) to switch, so a drifting pointer
never clears your search. Escape closes and returns
focus to the composer or model button. Tab / Shift+Tab move through the provider
rail, search, model actions and settings; arrow keys move within provider tabs,
Settings/Agents tabs, effort levels and Automatic/Custom/Off. Custom opens a searchable
picker; Enter toggles its active choice, Done returns to the setting, and chip
remove buttons and Add are reachable with Tab. A long list of subagents shows the
first five; **Show all** opens the rest. The panel lists providers on the left, the
provider's models in the middle and the selected model's options on the right, with
a short explanation of the focused or pointed-at option at the bottom. This help area
keeps its height as the pointer moves, so the options stay in place. When several
accounts are available, the account control names the current one and opens a list
with a check next to it. The list includes usage and reset time when available and
can be searched from six accounts. An existing Host conversation still shows its
original terminal account when the Host reports it as ready. When the current
account is unavailable, the control says so and lists the available accounts.
A new draft with no selected account shows the Host's available choices.
Picking an account on the current provider switches the conversation to it. On
another provider it applies to the model picked there.

The panel's **Agents** tab includes **Subagents**, **Subagent max effort** and **Advisor**. Both list
enabled models and accounts from available providers, so a Claude conversation can
hand work to a Codex model, or the reverse. Panel choices apply to the current
conversation.
Account labels include sign-in status when known; a saved choice does not itself
verify that the account can run.

Select up to 24 subagent models; the advisor takes exactly one model. bycoda does
not route work to a particular model or tool. The main model decides whether
delegating helps and picks whichever selected model fits the task best, usefulness
first and cost second. A run with no model named uses the only selected one.

A saved subagent selection bounds each provider's own subagents too. Claude's native
subagent tool stays only when exactly one Claude model from the main model's own account
is selected, and it is fixed to that model; otherwise it is removed. Codex, Grok and
OpenCode inherit the main model or their own agent definitions, so their native
subagents are off while a selection is set. Selected models run as Host child sessions,
which accept only selected models. Antigravity, Cursor, Fx, Hermes, Pi, OMP and other
ACP agents have no verified switch yet; their native subagents are not held to the
selection.

In a Claude conversation, a Claude advisor (for example Fable with an Opus main agent) is
Claude Code's own advisor tool: it answers inside the main agent's turn, sees the native
conversation context and starts no separate session. It runs on the conversation's account
when you pick a **Chat's account** row, also after you move the conversation to another
account. The Advisor menu then lists your other Claude accounts. An advisor you choose on one
of them is a Host advisor on exactly that account, or is refused when the account is missing.
An advisor saved before this choice existed stays on the conversation's account. A
**Chat's account** pick never saves an account. A subagent or advisor saved without an account
runs on the original sign-in, the account with the ID `default`, while it is one of your
accounts, or on your only account. Otherwise it does not run. The helper lists in Settings, the
composer, tasks and crews then show one **Choose an account** row per provider: one click puts
all its entries on that account, and the remove button removes them together. Entries whose
account was removed appear there too. In conversations with other providers,
the Advisor switch starts with the provider's default account and shows it. If that account
is missing, signed out or unclear, the switch stays off until you choose a model beside it.

In a new chat on desktop that hasn't been sent, an advisor and subagents you didn't choose
follow the project and computer. If you move the chat to another computer, the ones you
chose keep their model but not their account. The same happens when you start a chat from
Quick Composer in another computer's project. bycoda then uses that project's account or the
one clear default there. If neither is clear, the message is not sent until you choose a
model with an account or turn that helper off. Chats prepared before this version, and
computers whose bycoda keeps no defaults, can keep the helpers the chat already had. A new
chat can't move while its first send may still start it. Choosing another project then opens
a new tab.

The built-in advisor's
consultation shows in the transcript as one step lined up with the activity rows around it:
the provider icon, "Consulting Fable 5.2…" with the shared working shimmer while it works,
then "Consulted Fable 5.2" with an Advisor badge and a check. The row opens the
side panel when advice text is available. A failed
call says Failed and shows Claude's reason when available. An unavailable model, rate limit,
or provider capacity error applies to the consultation. Fable access depends on the advisor
account. When Claude requires usage-credit consent, review it in an interactive Claude Code
session on that account with `/model fable`. A call cut off by a stop or restart says
Interrupted. When Claude calls the advisor together with other tools, it can continue
without the advisor's answer; that call
says No answer. The activity dock lists the advisor beside the
subagents, without counting it as a run and without a Stop. An advisor consulted on another
provider or account shows as the same one-line step under the subagent cards and opens its own run in
the side panel; its Stop and Retry stay on the row. Codex and the other providers have no built-in advisor, so their advisor is a
Host advisor: read-only, in plan mode, seeing only the question and context the main model
sends it, writing only to the main agent. Its answer arrives as an Advisor completion. When
the Host does not respond for a turn, the conversation says the advisor is off for
that message instead of failing silently.

A delegated child starts bycoda's own tools plus the MCP servers its parent's running
session loaded, narrowed by any crew allowlist. Other MCP servers stay off (Claude with
strict MCP config, Codex with the owner's other MCP servers disabled for
that thread; no config file is changed). Advisors and chat-only children get only trusted
read-only MCP tools, and no child can sign in or change MCP connections; see
[MCP connections](mcp.md#providers-and-delegated-conversations). The child gets
a short bycoda hint without the owner's persona. Normal subagents use the parent project's
folder or worktree and its runtime permissions. Omit `files` or set `files: true` for a
normal session. When tools are unnecessary or unavailable, give the child enough context
to answer from the brief.

New Codex and Claude Code delegates keep their saved conversation in Bycoda. If their
provider process restarts, Bycoda restores a bounded excerpt of saved conversation context,
including available tool results. Provider-native state and previous attachment contents are
not restored from this excerpt. New Pi and OMP delegates use a private native session directory
and can resume from that directory. OpenCode keeps new tool-enabled delegates archived in its
own history and can resume them by ID. Existing delegates keep their original storage.

Use `files: false` only when the owner asks for scratch mode and the selected
model's `filesFalse.available` in `agents.options` is true. Claude and Codex run read-only in
an empty scratch folder under
the Host's state directory, with reduced context. Stock Pi uses a tool-free scratch session
when its installed CLI supports the required isolation flags; older versions are rejected.
OpenCode 2 uses tool-free generation with the selected OpenCode model and prior messages
from the Host conversation. A reply keeps the conversation history. Active generation can
be stopped, and another message can be sent after it ends.

Grok and Gemini use tool-free requests to their respective APIs. Enable them in the Host
environment with `BYCODA_GROK_CHAT_ONLY_API=1` and `XAI_API_KEY` or
`BYCODA_GEMINI_CHAT_ONLY_API=1` and `GEMINI_API_KEY`. Select the default account and a
supported model in the provider catalog. Gemini 3.8 Flash selections in the Antigravity
catalog keep their Low, Medium or High thinking level. Named accounts are unavailable on
these API paths. Requests use
the supplied API key's quota, and replies keep the Host conversation history.
File attachments are unavailable on these three generation paths.

These modes do not provide OS file-read isolation. Claude and Codex tools may still read
paths outside scratch. `repositoryReadIsolation` reports that limit.
The folder is removed with the run's record. Unsupported models are rejected; they never
fall back to a normal project run.

Each run uses the quota of its own provider account. A subagent on a Codex model
consumes Codex usage, not the main model's allowance.

Older Claude and Codex delegation selections without an account refer to the fixed
Default account. The picker recognizes these selections without changing their
stored account or switching them to the conversation's current account.

The activity dock lists the current turn's advisors and background commands alongside
the session's subagents. While the parent works, provider icons show running subagents.
Those waiting for input have a separate count. Outcome counts include completed runs
from earlier turns in the list. Advisors are listed but never counted.
Each dock row places a larger status mark beside its title: working bars,
a success check, a failure cross, a stop square or an interruption alert.
They do not appear in conversation lists, search results or workspace tabs.
Every conversation, parent and child, runs on its Host, and child runs keep their
own Host history.
Opening an old child link returns to its parent and opens that child's panel.
While the parent is open or running, completed children remain available in its
transcript cards and subagent history menu. Finishing a child does not close its
open panel. Reopening the parent loads its children from the Host again.
The panel keeps the Advisor role distinct and shows the child's questions and approvals
through its original Host connection. Hidden children can still request attention.
The Host stores child transcripts. Opening a child's panel streams its tool steps and
assistant replies into the parent view, including the final reply after it finishes.
Open a child in the dock to read its
steps, stop it, or message it directly. While it runs, your message steers it; once
it has finished, the message starts a new turn in that child session. Cancelling
the parent turn stops all its running children, background ones included, and discards
the results they had not delivered yet; a late result never starts the parent again. A
stopped child keeps the work it has already done, so check its files before continuing.

The assistant chooses each subagent's effort by the difficulty of its part, up to the
highest level the model offers; a run with no effort named uses the model's default. Advisors match the main model's reasoning level, or the closest offered
level. The assistant continues one or several finished children with `agents.reply`, keeping
the same conversation context and optionally updating background completion notices or subagent effort. Follow-ups can update earlier task instructions;
advisor read-only access and child authority limits still apply. Approvals still
need your answer in the child panel.
The assistant can wait for up to 16 runs together (or stop up to 20 with `agents.cancel`): up to 240 seconds for Claude,
Codex and Grok, or 50 seconds for other providers.

Child cards and the activity dock follow each child's own execution status after
the parent turn ends. A finished parent can still have running background children.

A subagent may split its own task: it starts its own subagents with
`agents.delegate`, using only your selected models and effort ceiling, up to four at
once. Those grandchildren cannot start more agents, and their built-in subagents are
off. Subagents never consult an advisor, and advisors start no agents. Grandchildren
report to the subagent that started them. Its dock row counts them ("Subagents: 2") and
says Needs input while one waits on you; its panel lists them at the top, answers their
approvals and questions, and opens each one in the same panel (Back returns).

Subagents can discover their parent and siblings with `agents.list` and contact
them directly with `agents.send`. Messages keep the same child conversation and
context. `auto` steers a running Host turn when the provider supports it; otherwise
it waits for an idle turn. `queue` waits; `steer` requires an active Host turn. A
steer from an agent only ever goes into the turn it was sent to: it is "steered" once
the Host has written it there. If that turn ends first, it is not delivered, so `auto`
waits for an idle turn (or the parent's queue) and `steer` reports an error, and it
never becomes a new turn on its own. A steer the Host could not confirm is shown as
unknown and is never sent again.
Open the subagent from its conversation card, Background work, or the Session subagents menu to see messages,
delivery status and replies across rounds. By default subagents open like a file tab beside the
conversation, with **Add to chat** (both from the header and by selecting text). Change
**Settings → Files and navigation → Subagent view** to open subagents **Beside chat**, in the **Top bar**, or
in the classic slide-over **Sheet** (where **Open as tab** promotes a sheet into a tab). Queued
messages stay visible while they wait for the active turn. Provider acceptance confirms delivery to
the provider; the conversation shows any answer the subagent produces.
Drag the pane or sheet edge to resize it, or use the pane maximize button / **Expand** and **Restore**. Open a nested subagent from the list at the top and use **Back** to return to its parent.
The conversation composer sends to the open subagent. While an active turn supports
Steer, choose Steer to reach that turn or Queue to wait. Use the attachment and
skill controls supported by the conversation's owner. Provider-native agents that
use the main agent as a relay show that path in the composer.
You can use the relay for Claude and Codex subagents, running or finished, when the provider
reported their id and the conversation still uses the provider session that started
them. The owner's Host adds one request for the main agent to the conversation: it
steers the running turn if it can and otherwise waits in the queue, where you can remove
it. The main agent is told to pass your exact text on to that subagent, and the request
never counts as your message to the main agent. The main agent passes the message on, so
bycoda cannot guarantee that it arrives, or that it reaches exactly this subagent. The
provider can also refuse it. Claude refuses messages for a subagent you stopped, so that
message box is off. The box says why when a subagent cannot take messages. A refused
message keeps your text.
If the connection drops, the text stays locked: **Check again** repeats the same request,
which is added at most once, and **Discard text** gives up on it. This also works after a
reload, because the request is saved on this computer before it is sent. If it cannot be
saved, nothing is sent. If another window already settled the request, **Check again**
sends nothing and says so. If the main agent's provider session changes before the
request is written to it, it is not sent. It returns to the queue, which pauses with the
reason unless it was already paused. If you stopped that turn, it does not return. If the
queue cannot take it, the conversation says so.
A queued request that may have been delivered says so. You can mark it as delivered or
discard it, but not send it again. Automatic account or model switching never continues
a turn that carried a request, and says why. For a new provider session, the request itself
becomes a short record. A replay can still contain the main agent's own tool calls, with the
subagent's id and your text.
Parent messages can use the existing shared queue, including for desktop Native
conversations. Existing owner pauses, approvals, drafts and queue leases remain in
force. Queued or steered means accepted, not that the model has read the message.

Subagent groups start expanded in the transcript. Click the summary to collapse
the group. It stays collapsed as progress arrives, with runs needing attention
still visible below the summary.

For background work, the assistant sets `notifyOnCompletion: true` on delegation
or consultation and can end its turn. The result is queued to the original parent
once that child turn finishes and wakes the parent as soon as its own turn has
ended, also while its other subagents still run. Results that arrive during a
parent turn are delivered together in the next one, and each result says how many
of the group's background runs have finished. A subagent's message to its parent
wakes it the same way. A message you queue yourself still waits until every
subagent has finished, and results queued behind it wait with it. A queued
subagent that could not start is reported to the parent with the reason. The
default remains explicit `agents.wait`. A stopped group cannot send queued wakes. A
child the parent cancelled itself does not wake it, but stopping only a child wakes a
parent that was not stopped. A conversation you stopped, or that a Host restart cut
short, stays stopped: subagent results (completion notices and agent messages) and
queued launches for it wait and go out with your next message. A message another
conversation or the assistant sent on purpose, or one you wrote, runs in queue order
as usual. An uncertain delivery after a disconnect is retained for inspection, never
replayed.
Background parent wake is for interactive conversations. Task, epic and automation
Work parents keep waiting for child results: only their Work owner can resume them,
and a child cannot create an unbudgeted parent turn through the generic queue.
Peers cannot change one another's assigned scope or permissions, contact other
groups, or target a conversation with broader execution permissions. Advisors can
message their parent only. Useful questions/results are encouraged; acknowledgement
loops are not.

Limits: 16 Host subagents can run at once, and one advisor at a time. Host delegation
is one level: a delegated child's session catalog, discovery and MCP tool list omit
all `agents.*` tools. Execution also rejects Host delegation. A child may use its
provider's built-in subagents. Its panel lists running and past native runs with
their names, models and status; expand a run to read its steps during execution or
after it finishes. These runs stay under the child, outside the parent's composer menu.

Claude Workflow subagents appear under their Workflow phase in the activity dock
and session subagent menu. On mobile, phases appear in the Agents sheet. Open an
agent to read the captured transcript steps. The Workflow owns its child tasks,
so stop the Workflow to interrupt them together. Workflow is available when the
session permits Claude's automatic native model selection and has write access.

## Terminal log capture

Terminal logs continue in the background by default. To capture only while a
Logs panel is actively monitoring, set `BYCODA_TERMINAL_LOG_BACKGROUND=0` in
the Host environment before starting it. Output outside that interval cannot
be recovered; retained logs remain available.

Agents can wait for a background process instead of polling it. `logs.wait` takes a
`terminalId` (or a `sourceId` from `logs.sources`), an optional `contains` text, an
`idleSeconds` quiet period and a `timeoutSeconds` limit (default 30). The limit is at
most 240 seconds for Claude Code, Codex and Grok, and 50 for other providers. Bycoda sets the
`bycoda-conversation` tool deadline to 300 seconds for Claude Code and Codex (see below).
The other ACP providers get no deadline from bycoda, so their waits stay inside the common
60-second default. It returns when a new line contains the text (plain, case-insensitive;
not a regular expression), the process exits or closes, the output stays quiet for the
idle period, or the
timeout passes. The result carries the matching line or the exit code when one is
known, the last 40 new lines and a cursor for the next `logs.read` or `logs.wait`.
Only output produced after the call counts unless `after` is given. A session can run
four waits at a time and the Host runs sixteen.

The exit code comes from the PTY child exit status. Terminals report it with the closed
packet, so `logs.wait` returns `exitCode` (and `signal` where the platform reports one) instead of
only `exited`.

Deadlines per provider (bycoda-conversation MCP server):

| Provider path                                          | Setting bycoda writes                                                   | Deadline         | `logs.wait` max |
| ------------------------------------------------------ | ----------------------------------------------------------------------- | ---------------- | --------------- |
| Claude Code, HTTP or stdio                             | `mcpServers.bycoda-conversation.timeout` in `--mcp-config` (ms)         | 300 s            | 240 s           |
| Codex app-server                                       | `-c mcp_servers.bycoda-conversation.tool_timeout_sec=300`               | 300 s            | 240 s           |
| Grok (ACP)                                             | none needed: Grok documents `tool_timeout_sec` with a 6000 s default    | 6000 s default   | 240 s           |
| Cursor, Hermes, fx, Antigravity, OpenCode, generic ACP | none (ACP `mcpServers` entries have no deadline field; no verified key) | provider default | 50 s            |

The Claude Code 2.1.319 binary describes the per-server `timeout` as overriding `MCP_TOOL_TIMEOUT`. Bycoda does not set that global variable because it would change the deadline of the user's
other MCP servers. Codex 0.135.0 accepts `tool_timeout_sec` in the MCP server config. The
Host relay for a waiting call is 245 s, inside the 250 s Rust relay and stdio proxy limit.

## Pull request tools

Agents read and change GitHub pull requests through the Host's pull request service
instead of running `gh` in the shell. The Host reads GitHub with the token of the
signed-in GitHub CLI (`gh auth login` on the Host's computer) and shares one cached read
per pull request with the desktop panel, remote clients and watches. Every tool takes a
pull request `number` or github.com `url`, or neither for the pull request of the
session's branch. See [Pull request tracking](pull-requests.md) for the owner's side.

| Tool                                          | Inputs                                                                                                                       | Gate                            |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `pullRequests.list`                           | `state` (open, closed, merged, all), `involvement`, `query`, `limit` (≤ 50), `cursor`                                        | read                            |
| `pullRequests.read`                           | target, `include` (body, checks, threads, comments, diff), `includeResolved`, `cursor`                                       | read                            |
| `pullRequests.checks.logs`                    | target, `check` (id or name; default the first failed), `tailLines` 1–2000 (default 200)                                     | read                            |
| `pullRequests.guide.read`                     | target                                                                                                                       | read                            |
| `pullRequests.watches`, `pullRequests.linked` | none                                                                                                                         | read                            |
| `pullRequests.link`, `pullRequests.unlink`    | target                                                                                                                       | write                           |
| `pullRequests.watch`                          | target, `until` (checks, merged)                                                                                             | write                           |
| `pullRequests.unwatch`                        | `watchId` or target                                                                                                          | write                           |
| `pullRequests.checks.rerun`                   | target, `check` (default every failed check)                                                                                 | write                           |
| `pullRequests.create`                         | `title`, `body`, `base`, `head`, `draft`, `labels`                                                                           | write                           |
| `pullRequests.update`                         | target, `title`, `body`, `ready`, `state` (open, closed), `addLabels`, `removeLabels`, `requestReviewers`, `removeReviewers` | write; closing asks the owner   |
| `pullRequests.respond`                        | target, `body`, `reviewThreadId`, `resolved`                                                                                 | write                           |
| `pullRequests.review`                         | target, `verdict` (comment, approve, request-changes), `expectedHeadSha`, `body`, `comments` (≤ 50 line comments)            | write; approving asks the owner |
| `pullRequests.merge`                          | target, `expectedHeadSha`, `method` (merge, squash, rebase), `auto`                                                          | write; asks the owner           |
| `pullRequests.guide.write`                    | target, `expectedHeadSha`                                                                                                    | write                           |

Write tools re-check the session's authority before they act. `pullRequests.merge`,
approving `pullRequests.review` and closing with `pullRequests.update` use the same native
owner approval as Inbox pull request actions, asked before any change of the call applies;
a Full access session skips the prompt unless the matching exception is ticked. Merge
and review need the `headSha` from `pullRequests.read` as `expectedHeadSha` and fail
with `PULL_REQUEST_HEAD_MOVED` after a new push. `pullRequests.create` pushes the branch
first (setting its upstream when it has none), opens the pull request and links it to
the session. `pullRequests.guide.write` returns at once and is refused while review
guides are off in Settings. Log text, comments and descriptions are untrusted data.

### Watching a pull request

An agent watches a pull request instead of polling it: call `pullRequests.watch`, then
end the turn. Watching also links the pull request to the session. The Host sends one
message into the same session when:

- required checks fail, pass or finish (all checks when none is required), checks wait
  for approval, or no check starts within 15 minutes of a push;
- the branch gets merge conflicts or falls behind its base, or the pull request leaves
  the merge queue;
- someone else comments or reviews;
- the pull request is merged or closed. The watch then ends.

A new watch first records the current state without sending anything. The session's own
merge or close sends nothing to that session; other sessions watching the pull request
still hear of it. When you merge or close it yourself from the app, sessions watching
`until: "merged"` get the message, and `until: "checks"` watches end quietly with a notice
in their session instead of a new turn. Ten comment-only messages in a row, eight failed reads in a
row or archiving the session also end the watch. A message waits while the session is
running; all pending updates of one session arrive as one message once it is idle, shown
in the transcript as a pull request event row.

A session can watch up to 10 pull requests; watching the same pull request again returns
the same watch and can change `until`. `pullRequests.unwatch` stops a watch and keeps the
link; `pullRequests.unlink` removes both. Sessions that exist only on the desktop,
without a Host row, cannot be woken, and delegated sessions cannot watch or merge; both
are refused with a message to report the pull request URL instead.

With `until: "checks"` (default) the session shows as **Waiting** ("Waiting on pull
request: owner/repo#12") in the session list and the live agents rail, and the composer
shows **Watching pull request #12** with **Details** and **Stop**, until the checks of the
current head settle. With `until: "merged"` it waits until the pull request ends. Needs
input, failures and an interrupted turn still take precedence.

## MCP servers on demand

Agents reach MCP servers through one tool, `bywire`. Its search matches cached tools and
names connections whose tools are not read yet, without starting them. Describing a
connection starts it and reads its untrusted tool definitions. A connection pinned in
Settings loads with the next session, where its native tools are available. Provider-only
connections use the provider's own sign-in. Crew and delegation permissions scope the
results. See [MCP connections](mcp.md).

External MCP tool calls follow the conversation's permission mode
([tool approvals](mcp.md#tool-approvals)). Trusted read-only tools run in every mode; a
server a project file declares asks even for tools it marks read-only. The approval shows
the server, the tool and its arguments with secrets removed.
An approval holds for that tool for the rest of the conversation, and is dropped on
restart. A session with Host-verified full access skips the prompt; a headless session
with no desktop to ask is denied. A revoked session cannot use an approval given
earlier. Text results are bounded to 32,000 graphemes. A repeated `requestId` with
the same input returns the earlier result.

## Secret requests

Secret tools work in every conversation of the project; every local conversation
already lives on this computer's Host.

An agent that needs a credential calls `secrets.request` with a `requestId`, a `name`
such as `NPM_TOKEN`, and a `purpose`. bycoda shows a masked dialog in the source
conversation, or in the application confirmation when that conversation is not visible.
Keep the conversation open in bycoda on its Host computer. The tab can be in the
background or in another desktop window.
The source Host rechecks the original request before opening the input and before saving
the value; another device or a revoked request cannot authorize it.
The owner types the value there. Secrets persist per project until the owner removes
them in Settings > Secrets. The Host derives a prefix from the project. For example,
`RESEND_API_KEY` in Clinic is saved as `CLINIC_RESEND_API_KEY`. Use a credential name
that identifies the deployment environment or account when the project uses more than one.
A matching credential in the same project is reused. Pass `replace: true` to request a
new value. Existing unprefixed credentials keep their references and get the project
prefix when replaced. The agent receives only a `secretRef` and its name. If the owner cancels, or does
not answer within about four minutes, the result is `cancelled`.

Settings > Secrets lists metadata from the selected Host, grouped by
project. It never displays saved values or edits them. Projects in locked or hidden
groups are omitted; while any group is locked or hidden, secrets whose project cannot
be resolved are omitted too, and otherwise an unknown project stays listed under its ID.
**Retry** reloads a failed inventory or rediscovers an unavailable
local Host; a remote computer is not substituted. **Remove** asks for confirmation,
and a failed removal keeps the entry available for another attempt.

The masked request form accepts up to 8192 characters. An oversized entry stays in
the open form with a length error until corrected; it is not truncated or submitted.
The draft exists only in memory. Cancelling or closing the request discards it.

`secrets.run` runs a command in the project with the secrets injected as environment
variables and returns output with the secret values redacted. Map each expected environment
variable to its reference. For example, map `RESEND_API_KEY` to the reference for
`CLINIC_RESEND_API_KEY`. When a command
must run in the agent's own shell, `secrets.materialize` writes the value to an owner-only
file and returns its path; the file is deleted after 10 minutes. Values are stored in the
operating system's credential vault, not in the chat or the transcript. Tool results
returned to agents show saved values as `[secret:<name>]`. Repeating the same `requestId`
returns the earlier result without asking again.

## Where approvals appear

Moving a conversation to another window ends its pending approval. A fresh
request can open in the destination window.

Required approvals appear inside the source conversation when it is visible, or in an application confirmation when it is not. SSH, MCP tool calls, desktop actions, management, Inbox, Room delegation, file access, privacy recovery and quit confirmations use this flow. The exact target and operation remain visible. Expired requests, closed source windows and changed privacy scope cannot authorize work. Application-owned approvals never fall back to an operating-system or browser confirmation dialog; system permission prompts and file pickers remain platform-owned.

Full access reuses execution permission for saved SSH commands, external MCP tool calls and application operations such as commit, stage, file writes, push, merge, social sends, Inbox comments, reviews and pull request actions, Jira board moves and transitions, and task delete, transfer or note resolve in the original coding session. A push or merge to main, a pull request merge, a social send or an Inbox comment or review still asks while the matching exception (**Push to main**, **Send messages**) is ticked under **Room > Settings > Access**. An operation that skipped the prompt is marked in its receipt as approved by Full access. It does not grant credentials, clipboard or physical input, persistent file access, privacy changes or delegation. Those decisions keep their existing approval boundaries.
