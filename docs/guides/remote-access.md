# Remote access (experimental)

## Manage device access

Open **Settings → Devices & sharing → Access** and find the computer whose access
you want to manage. **Manage devices** lets another paired device grant or remove
device management and revoke access on that computer. New pairings start with
standard access. Creating a pairing ticket and using it require the issuer to
have management access. The computer's own local desktop retains management access.

The list focuses on paired access. A Host's built-in desktop credential is hidden.
Older remote local sync credentials may appear as **Local sync** when their Host
still lists them as ordinary pairings.

For recovery, enable **Manage this computer from my account** on each computer
you want to manage, while signed in to your bycoda account. Then sign in at
[account.bycoda.codes](https://account.bycoda.codes/) and open **Devices →
Computer access**. The portal shows the latest synchronized device list. A
permission change or revocation queues while the target computer cannot sync
and takes effect when bycoda is open and signed in there.

## Work from both computers

Before an app update, the confirmation lists every computer that updates along, with its
running sessions. While they update, the button beside **Settings** counts the finished
computers and opens the same list with each one's state. A computer that could not be
updated stays there with the reason and **Try again**. A Host update checks only the
selected Host.
On this computer, the app reads the running session count directly from the local Host.
Desktop activity appears immediately,
and each Host's count appears as its check completes. Alternate routes to one
environment count once. If the selected Host's activity cannot be checked, its
update confirmation warns that work could be interrupted. Counts refresh while
the confirmation stays open. The app checks for releases every five minutes while
the update feed is reachable and backs off after failures.

Confirming an app update approves one version for everything that works together:
the app, the Host on this computer, and the Host on every enabled computer connected
over SSH. No second confirmation follows, even while sessions are running. After the
app reopens, it updates the SSH computers one after another. A computer that is
off or unreachable is updated when it returns, and one whose Host is already on this
version or newer is left alone. Setup that needs a password or a host key decision
is not answered for you: the list names the computer, and **Update Host** in
**Settings → Devices & sharing → Devices** finishes it. The desktop app on another computer, and
computers paired without SSH, are updated there. Cancelling the confirmation starts
nothing.

A Host update pauses the sessions on that Host and ends its running shells. History is
retained. With **Automatically continue interrupted turns** on, the updated Host
continues the conversations it stopped by itself, even when none of them is open in the
app. It does so once, and only within 30 minutes of the stop. Queued messages follow in
order. Updating from a version without this behavior leaves that to the open app.

Open the same conversation through its owning Host on either computer. Ordinary
messages can steer a Host-owned active turn. A turn running in the desktop app
keeps new remote messages queued until it finishes. A busy owner or a request
proven not sent leaves that queue active; explicit Pause, Stop, restored queues
and unknown delivery still require their existing recovery decisions.

A desktop's claimed queued message can be dispatched through its Host when both
support claim dispatch. The Host checks the original row, client, claim and drain
epoch, then consumes the row with the command receipt. Older Hosts retain the
message until it can be sent safely. Update both Host and desktop for this support.

Short WebSocket read failures first use the HTTP fallback. Authentication,
identity and invalid-data failures remain visible. A timed-out or overloaded read
does not prove reconnection succeeded. Host discovery and desktop heartbeats do
not wait indefinitely for optional Tailscale route or push-subscription lookups.
An interrupted HTTP read retries once within its original deadline when the
shared contract explicitly marks it as a safe query. Writes and unknown methods
are never replayed by this recovery.
When both ends support separate admission for native service deliveries, the
desktop checks the original receipt for the final result. A delivery that expires
before admission leaves no receipt and cannot start later from the Host queue.
Queued turns retain file history under their original message IDs, including
Host-generated queue IDs, so their file review and revert remain available.
Host discovery waits at most 250 ms for optional Tailscale routes. A slow lookup
continues in the background; discovery reuses its result without starting duplicate
lookups. This limit does not mark an unreachable machine as connected.

Host `status` and `stop` verify ownership when lifecycle metadata is unavailable
or the endpoint does not respond. An active owner reports unconfirmed shutdown;
unverifiable legacy ownership reports unknown. Neither result means work stopped.
Keep corrupt state for inspection and repair instead of deleting it to force a start.
Tunnel storage errors likewise preserve recorded tunnels and prevent a new launch;
after the stored state is repaired, the same Host can retry initialization.

Development Host input changes keep a stopped operation's cleanup separate from
permission to send another prompt. If its original target or cleanup cannot be
verified, the operation remains unresolved. This work has not enabled automatic
migration of existing conversations or installed a new Windows application.

bycoda can run Claude Code, Codex, Cursor, Grok Build, OpenCode, Pi, OMP, fx, Hermes Agent, and Antigravity sessions on a separate Windows, Linux, or macOS host. The host owns the provider processes and session database. Closing the desktop, closing a session tab, or losing the SSH tunnel does not stop a host session.

A folder on a connected machine is a project in the rail, marked with a server icon. Every session in it runs on that machine, in the same session view and composer as a local session. The Sessions sidebar lists that machine's sessions for the project.

When a continued Codex conversation is archived in Codex, sending a follow-up asks the owning provider to restore that same thread before starting the turn. Opening history alone does not restore it. If restoration or identity verification fails, the follow-up fails rather than silently starting an empty thread. Check the owning machine and account before retrying.

## Free access outside your network

In **Settings → Devices & sharing → Access**, under **Public internet**, press **Share** next to
**Share a link**, select the computer, then choose **Remote access** and **Cloudflare**.
Select **Share** to open the
tunnel. Check **Restart tunnel automatically** before starting if you want the Host
to keep the tunnel available. The option is off by default.
No Cloudflare account, token or paid service is needed. bycoda uses an installed
cloudflared or downloads a pinned, checksum-verified copy into its private data
directory. The URL changes whenever the tunnel starts. The Host starts it again
after restart or verified unexpected exit if you enabled the option. Use **Stop tunnel**
on the shared link or **Stop automatic Host access** in the Cloudflare Host form to
stop automatic access.

### Private and public paths

**Settings → Devices & sharing → Access** separates the two kinds of path. **Private to
your devices** holds **Allow my computers to connect** and **Allow my phones to connect**.
The phone switch covers the home network and Tailscale together: the encrypted phone
listener answers only on your network or Tailscale address, never from the internet.
**Public internet** covers the Cloudflare, ngrok and **Tailscale Funnel (public)** tunnels
started with **Share a link**. Anyone on the internet can reach a public address; only a device
credential protects it. Tailscale (private) and Tailscale Funnel are different options.

**Tailscale Funnel (public)** is a Host-only provider. It runs
`tailscale funnel --https=<port> <tunnel ingress>` in the foreground, so stopping the
tunnel removes the funnel. It picks the first free port of 443, 8443 and 10000 and never
changes your existing Serve or Funnel configuration. If Funnel is not enabled for your
tailnet, the row reports it and **Open approval page** opens the Tailscale admin page;
start the tunnel again afterwards.

Phones do not use public paths unless you turn on **Allow phones over the public
internet** (off by default; turning it on asks first). While it is on, the Host accepts
phones on its public tunnels and offers live public Host tunnel addresses as the last
route, after the local network and Tailscale. Turning it off refuses phones on new
requests and connections again.

### Server links on paired devices

A link to a website running on a connected computer, such as `http://localhost:5173`,
opens on the computer or phone you are holding, over the paired connection. No public
tunnel is created. **Settings → Devices & sharing → Access → Private to your devices → Open
server links on paired devices** controls this for your computer. It is on by default;
turning it off closes open connections at once. bycoda's own ports are never reachable.
See [Open a remote development website](chat-artifacts-and-connected-files.md#open-a-remote-development-website).

### Device keys

Every computer or phone paired with a Host is bound to its own Ed25519 key, and every
request and WebSocket upgrade carries a short-lived signed proof. A stolen device token alone
is useless. This desktop generates the key when it pairs (pairing codes, account-approved
pairing, SSH setup and the automatic link to this computer's Host), keeps its 32-byte seed
sealed in the saved connection beside the token, and replaces or removes it together with
the token. A computer paired before keys existed is bound the next time it connects over a
private route. A Host that answers with a refused proof on a public tunnel shows **Re-pair
this computer over a private connection** on that machine. The automatic link to this
computer's Host is re-paired once per launch when the Host reports its credential as not
this computer's own or without a key.

A running tunnel keeps its URL through isolated origin errors, such as the Host
restarting, and through a single lost connection; it is retired and reported as a
connection failure only when every connection stays down for 30 seconds or the
provider reports none left.

With account computer discovery enabled and the desktop signed in, URL changes
are published within the next five-second check. Paired desktop clients re-fetch
account routes during reconnect and require a nonce-based HMAC-SHA256 possession
proof before sending their saved credential. The proof uses the device credential's
SHA-256 hash, stays bound to the expected environment and a Host-owned published
origin, and never discloses the credential or its hash. Public environment identity
alone does not authenticate a Host. A completed proof is reused for 60 seconds, only
for the same route, machine and credential. It ends early when the route fails or is
retired, and a proof that has to be repeated counts against the call's own timeout.
Account listing permission remains required.
Pairing and device permissions still apply. A headless Host does not run the
desktop account publisher. Quick Tunnels have no uptime guarantee and do not
support SSE; HTTP RPC remains the fallback transport.

**Settings → Devices & sharing → Devices** shows your computers, phones and shared links, one
sentence about their state and one **Add device** button. Its **Computer** tab lists found
computers first, combining computers signed in to your account, Tailscale
devices, SSH config aliases and known hosts, each with its sources,
and searches them as you type. Git hosting services such as github.com are left out.
An SSH entry no other source vouches for is checked on its SSH port; entries that are
offline or do not answer wait in the closed **Not reachable now** section. Those with an SSH
setup or an account can still be added from there; for the rest **Add** stays off until the
computer is on. A computer another Tailscale user shared with you is marked **Tailscale,
another user**. The same computer found by several sources is one
row: an account computer joins the SSH entry on its Tailscale or home-network address.
Saved computers are hidden from the list. If a saved SSH computer changes its address,
discovery can also recognize it when both addresses have the same public host key in
your SSH known hosts file.
Choose **Add** to connect one; the app picks the way. A machine with an
SSH address is set up as in the SSH section below, without a form; for an account
computer, setup stops if that address answers as a different computer. Its progress and
any host key or password prompt show on the page. The **Connect link or address** field takes
a connect link or `user@host`, and **Advanced** holds the Host URL and token form. A failed
add keeps what you typed. Adding a computer a second way keeps the first one.

A computer that runs bycoda on the same home network or tailnet needs no account, SSH or link.
**Add** asks it directly: it shows the requester's name and a six-digit code, and
connects after you choose **Allow** there. Compare the code on both screens first. A request
lasts two minutes, is accepted only on the private network address and never through a public
tunnel, and does not let the requester read files outside projects. Both computers need a
version with this feature, and **Allow my computers to connect** on at the other one.

When a computer does not show up, open **Add device → Share this computer** on it and copy the
link. Opening the link on the other computer fills it into **Add device**, where you choose
**Connect**; pasting it there works too. The link works once, within an hour, and **Cancel link**
ends it early. Anyone who has the link can connect, so send it privately.

The link always works on the same network or tailnet. To connect from anywhere, add one or both:

- **Tailscale** opens this computer's `ts.net` address with Tailscale Funnel. The address stays
  the same, and the other computer does not need Tailscale. The first time, Tailscale may ask you
  to allow it.
- **Cloudflare** opens a temporary address that changes when bycoda restarts.

The other computer keeps every address and uses the next one when one fails. Both addresses open
again after a restart until you choose **Stop tunnel**. A connected computer learns an address
you open later, or one that changed, by itself while it can reach this one some other way.

**Cancel link** also closes an address that was opened for that link, unless a computer has
connected with it.

Selecting a computer says how it is connected and whether it works away from home, with at
most one action such as **Try now** or **Pair again**. **Use this computer** turns its
connection on or off, and **Addresses** lists its routes.

A computer that only the account knows (no SSH address) is added with one click
from **Add device → Computer**. The requesting desktop sends an end-to-end
encrypted request through the account; the other computer shows the requester's name,
platform and a six-digit code to compare, with Allow and Deny. On Allow, that computer
issues a device credential, seals it to the requester's one-time key and the account
only relays the sealed box. The requester verifies the Host identity on the published
HTTPS route with a possession proof derived from the sealed ticket before sending
the one-time ticket, then saves and connects the machine. Existing pairing and
redemption protocols remain unchanged; the proof endpoint is additive.
Turning a machine off blocks SSH, direct HTTP and WebSocket admission on this
desktop and skips its background polls. Turning it on keeps its saved credential.
Requests prefer the route used by the latest successful probe. A failed account
tunnel is retired; a discovery probe can try SSH next. A write with an unknown
outcome is never replayed on another route. Closing the pairing dialog cancels
pending setup and status waits before a ticket can be redeemed.
Plain HTTP is used only for loopback. The other computer must be signed in with the same
account, online, and have "Let my signed-in devices find this computer" on; pairing needs
an HTTPS route there (a tunnel). Tunnels are for other computers; phones use one only when public phone access is allowed. The home-network phone route is not
used between desktops: without an HTTPS route or an SSH address, **Add** stays off and its
info icon says so.

## Create a Host conversation on this computer

Windows Host packages include a native background launcher. Its per-user login
task starts the bundled Node runtime directly; it does not compile an executable
on the computer or run an encoded PowerShell command. The launcher keeps
`host.log`, rotates its previous copy, and restarts a Host that exits with an error.
A normal shutdown does not restart it.

Updating a stopped legacy task migrates it to this launcher. A running Host must
finish and stop before its task, runtime or configuration can change. An incomplete
package without the launcher fails explicitly; it does not fall back to the old
PowerShell runner. Development source runs need a prepared launcher beside the
built Host entry before installing the Windows login task; ordinary JavaScript
builds and foreground `serve` do not require it.

Authenticode signing depends on the Windows packaging certificate configuration;
the updater signature does not establish Windows publisher identity. If security
software blocks the login task, retain its detection report for review. Do not
disable protection or repeatedly recreate the blocked task. Changing the launcher
does not by itself establish antivirus acceptance for an installed package.

Use matching current desktop and Host builds. Delayed input or cleanup for an
older provider process cannot target its replacement. A client without the
original process receipt must update before targeted write/stop actions. If
Native cleanup cannot identify the original running processes, it remains
unconfirmed and keeps the workspace reserved for recovery.

On Windows, a Host package containing the native provider guardian waits for
the original process and its owned input/output work to finish. If that
guardian is lost before cleanup can be confirmed, the same session cannot start
a replacement process. Other sessions remain available. Reconnecting from
another device does not clear the original uncertainty. Packages using the
legacy guard retain its existing, more limited cleanup evidence.

A timed-out CLI check does not prove that its process stopped. Sign-in state
stays unknown while an original check is unresolved; repeating the check joins
that same work. Other account profiles remain available. Cleanup can remain
pending until the original process and its accepted input actually finish.
Command output can be available while cleanup remains unconfirmed. That output
does not release a workspace reservation whose original cleanup is still unknown.

Stopping an older process cannot stop its replacement, even when both belong to
the same conversation. If Stop fails and the original outcome remains unknown,
another click retains that failure instead of silently starting a second stop
against whichever process is now current. The conversation can remain blocked
until its original cleanup is confirmed; unrelated conversations remain usable.

A Host can keep a provider process warm
between messages while retaining each message's original input writer. A new
message can wait for accepted earlier writes to finish. Uncertain original input
can keep that conversation held for recovery; retry does not transfer it to a
newer message. This input layer does not complete app-tool or device migration.

Conversations kept in an earlier version's desktop database are copied once into
this computer's Host when it starts; a newer Host copy is never overwritten, and a
conversation whose desktop copy holds blocks the Host copy lacks is reported as
diverged. Draft checkpoint retention and a successful remote action are separate outcomes: a
retained draft does not mean that a message was sent or applied. If an operation's
outcome is uncertain, bycoda keeps it unresolved rather than sending it again.

A saved command receipt for Stop, approval and question answers confirms
acceptance, not that the provider finished the action. If the reply is
lost or the Host restarts, the original command stays held rather than
running against a replacement turn. Check the original conversation's state
before issuing another action.

Retained question answers, queue edits and source/merge editor drafts are recovery
data. They never submit those inputs, and editor draft retention does not report a
successful save to the file on disk.
Cancellation waits for the Native preparation to release its input gates.

Pending local file, attachment or Notes operations can prevent preparation from
completing. Closing their initiating view or losing a reply does not cancel the
original work or make it safe to repeat. These checks do not move Notes or their
unsaved edits to another computer; that migration remains unavailable.

If a Host Notes request loses its reply while the operation is still running,
later Notes requests stay queued until the original operation really finishes.
A failed response alone does not mean it is safe to repeat the save.

Preparation can also retain unsaved Notes from the library, session dock and
closed editor views, including unfinished titles or tags. It keeps those inputs
as private recovery data. It does not save the note, insert an image or apply a
recovery choice. A pending operation keeps its original result even after its
view closes; an uncertain outcome is held for reconciliation without replay.

If a Notes field closes with unconfirmed input, **Retained note input** lets you
copy its exact text and open the note to check it. Reusing that input is an
explicit choice. Empty text, spaces and unfinished composition are preserved;
opening the note does not automatically apply or save them. When private recovery
capacity is full, new operations wait while the retained input stays available.
When inserting several images, a later failure preserves references to images
already saved so their outcome can be checked before another attempt.

For a local project, open its project menu and choose **New session on this
computer's Host**. bycoda connects to this computer's Host before opening the new
conversation. Send the first message to create it there. The project and selected
worktree remain on this computer, while the Host owns execution and transcript
storage. If the Host is unavailable, the action shows an error; it does not start
the conversation through Native execution.

Model and account choices come from that Host. Named accounts must already exist
on the Host; changing or clearing the account uses the Host's settings. Closing
the tab or losing the connection does not stop an accepted turn. An uncertain
send retains its command ID for receipt recovery.

A saved request that cannot be read holds only the conversation it belongs to; new
chats and other conversations stay usable. Its notice shows the saved message and
date. **Copy message** keeps the text, and **Archive reviewed request** sets the
request aside without sending it and opens the conversation. When the request does
not show its owner, it holds existing conversations until it is archived. Archived
recovery evidence also
uses local storage, so new requests can be refused when that storage budget is
full. A refused request is not sent; retain its draft while recovering earlier
requests.

Session owner records also use IndexedDB. Startup waits for their routing fences
before loading conversations; a loading or unreadable owner is never treated as
an ordinary local conversation. New ownership is reserved before a tab can send,
and commands wait for its durable publication. If saving fails, sending stays
held and the original owner and draft remain available for retry. Compatibility
records and distinct original bytes are retained while older writers may exist.

This is an explicit option for new conversations. Existing local conversations
and the ordinary new-conversation action keep their current execution behavior.
It does not migrate an existing conversation.

Before its first send, a conversation can move to another project. Its draft stays,
and so does a provider, model, settings or access that was chosen for it. If the
new computer does not offer the chosen provider or model, the message is not sent
until you choose another one. The workspace, additional folders and account follow
the new project; an account you chose stays only on the same computer. If the
account cannot be read, nothing is sent and the reason is shown. After the first
send starts, choosing another project opens a separate conversation.

A first message is saved on this computer before it waits for a connection, the
account, helpers or a usage budget. While the other computer is offline, you see
that the message is waiting, and **Take back** stops it. Plain text returns to an
empty message box; anything else stays in the list of unsent messages. If bycoda
closes during the wait, the message is listed as not sent after a restart, and
nothing sends it until you choose **Try again**. If it cannot be saved, it is not
sent. A `!command` only goes back to the message box, where you can run it again.

Use the existing Host connection and pairing workflow to reach Host conversations
from another device; installed
cross-device acceptance of this new local entry point is still pending.

## Connection changes and active tools

SSH forwarding rules show **Stopping** while a stop is in progress. If the local
process exit cannot be confirmed, the rule shows **Status unknown** and offers
**Retry stop** before it can be started or removed again.

A forward you started that loses its SSH process, for example after Wi-Fi drops or
the computer sleeps, shows **Reconnecting…** and is restarted without a prompt: after
2 seconds, then waiting about twice as long each time up to 5 minutes, and at once
when the network returns or the window regains focus. After 12 attempts in a row that
did not hold for 30 seconds it shows **Failed**. A restart uses the saved connection
and the same host-key and sign-in checks as **Start**. A changed host key, a
rejected key, an edited connection, or a route that needs a new proxy approval stops
it at **Failed** instead, and you start it again. **Stop** ends the rule for good;
it is never restarted afterwards.

When a Host connection is blocked, the conversation shows one connection recovery
notice above the message box; a machine whose project is not open shows none.
A computer that stops answering is redialed by itself, whether or not you are working in it,
with waits of at most a minute, and at once after a network change or wake. Use **Reconnect** there to verify the saved machine and open a fresh
connection. The conversation, queue and workspace reload after recovery; a failed
queue read continues to hold sending. Reconnecting never resends a message whose
delivery is uncertain. Authentication or machine identity failures may require
signing in or correcting the saved connection in **Connection settings**.

A workspace path belongs to the computer that stores that project. A local
Windows project must be opened through that computer's Host, with the project
registered there. A remote server cannot use its own Host to write a path on your
computer. A path rejection remains a separate workspace error once connectivity
is restored; reconnecting does not grant access to folders outside registered
projects.

Terminal log streams, pending desktop tools and development previews keep the
computer selected when that operation started. Replacing or removing a connection
stops new access through the old operation; it does not send its remaining output
or actions to another computer. Reopen a development link after reconnecting.
An interrupted reply does not automatically repeat a potentially accepted action.

Device actions follow that same rule. If a computer connection changes after an
action starts, its outcome may be unknown even when no result reaches this view.
Inspect the original device or preview status before repeating an input. A preview
whose original permission has expired cannot supply another stored screenshot;
start a separately authorized capture when you need a current view.
The same uncertainty can occur while setting up device tools or stopping the
device service. Reconnect and check that computer's device-tool status before
trying again. Mobile previews keep their original computer, project and access;
switching projects does not transfer an existing preview to the new project.

Completed device-preview receipts remain available for ten minutes. After expiry,
the old request cannot run again or supply a stored screenshot; request a new
preview explicitly. Work whose device effects are still pending or unknown stays
tracked and can continue to occupy capacity. Expiry does not stop a device or
remove an installed app.

A social authority needs a stable HTTPS address, or a local loopback address for
local use. An SSH connection alone is not an address that another Host can store
and contact as its authority. The setup checks both peer addresses before issuing
an enrollment token.

## Activity from other devices

Paired devices are your own, so when another device (a remote PC or phone) changes
conversations on this computer through its Host, the sidebar simply follows the
change: a deleted conversation leaves the list, an archived one moves, and no notice
repeats what you did. Only an action that could not be completed leaves a notice
that names the device and the action, for example "Work laptop · Delete
conversations: 1 could not be completed." Failures of the same kind add up on one
line until you dismiss it. This covers deleting, archiving, stopping, approval and
question answers, worktree changes, project workspace settings, inbox changes, and
conversations that another computer took over.

Long device names wrap within the notice. Its dismiss button stays at the trailing
edge beside the first line, including when the message also offers a recovery action.

## Working on both computers

A project that lives on two computers lists both copies' conversations. The other
computer's rows show the same states as your own: **Working** while it runs a turn,
the input mark while it waits for an answer, **Interrupted** after a lost turn, and
**Draft** while text typed into its composer is waiting to be sent (the text itself
stays on the computer where it was typed). This also covers a conversation of the other
computer that you typed into from here: its row shows Draft on both computers. The working count in the sidebar header includes them.

Short interruptions stay quiet. A queued-message read that fails (for example while
a new conversation is still being recorded on the other computer, or the Host is
briefly busy) is retried in the background, and a notice appears only if the
problem lasts.

## Catching up a conversation on this computer

When another device continues a conversation through this computer's Host, the
desktop catches up automatically. You can read the conversation while the latest
messages arrive. Reopening a long conversation loads the older local pages needed
to compare its history and bring in new Host messages. If the desktop cannot finish syncing, **Sync conversation**
retries the read. If both copies changed, the desktop asks which version to keep.
When a turn starts on this desktop, the working indicator takes over from the automatic sync spinner.
Syncing preserves your draft and queued messages and does not resend a turn.

## Connect through SSH

### Servers catalog and terminal tabs

The Servers catalog distinguishes saved SSH terminal targets from machines running
bycoda Host. Machine connection status comes from the connection state; a saved SSH
entry alone does not establish that its destination is reachable. Use **Connect**
to open a terminal, or select an entry to inspect its address and connection,
forwarding, automation, organization and activity tools. Applied filters are shown
beside the catalog; **Recently used first** changes order without filtering entries.

Group shortcuts above the catalog narrow the existing search without clearing it.
User-selected server colors appear on the identity tile, separately
from the Host connection status. Selecting an entry opens its details beside the
catalog, so other servers remain selectable.
On narrow panes the details sit below the catalog. Escape closes details from anywhere
in Servers and returns focus to the selected entry; an open menu closes first.
List rows adapt to the catalog's remaining width. Detail tool tabs wrap when space
is limited, keeping their full labels and keyboard navigation. The header stays
visible. Connection actions and tabs stay together while scrolling. Switching
tabs preserves unfinished drafts. Long SSH key paths wrap below the key chooser.
SSH settings, server editing, Termius import and SFTP open in side sheets with their
existing explicit save, import, connection and transfer approvals.
HTTPS CONNECT proxies validate certificates and hostnames against the bundled
Mozilla root certificates only (OS-only enterprise roots are not loaded).
Opening the SFTP sheet lists the server's home directory automatically; the remote
directory field navigates on Enter and a refresh button reloads it. Downloads, uploads
and recovery actions still ask for their own approval.
Server names are optional; an empty name uses the SSH address. Refreshing SSH keys
preserves the selected path, while a failed refresh clears outdated key metadata.
Known-host searches show an empty-result message with a reset action.

SSH tabs support the close action, middle click and Delete on the focused tab.
The existing terminal close policy asks before closing foreground work or a terminal
whose process status cannot be determined. Closing the active tab selects a surviving
neighbor. Opening, running, failed and exited labels describe the terminal lifecycle;
an opened terminal does not by itself verify remote SSH authentication.
For a paired Host, **Connect via SSH** starts the machine's login shell. A
custom shell integration can be selected from the terminal's tools. A Host's
**Connected** badge reflects the Host service connection.

While a terminal is open, **Saved SSH tabs** holds the restore preference and pending
entries. Only saved connections can be remembered. Restoring an entry requires
**Connect**, opens a new shell and does not replay previous commands. Exact endpoint
and identity-file details remain available from the terminal's connection information.

**Ask AI** asks which project should own the conversation and opens it beside
the terminal. Drag the divider or use its arrow keys to resize the pane.
Select terminal text and choose **Send to agent** to add the excerpt to the
draft, or **Send to Host** to submit it immediately through that conversation. The
manual shell stays private. The conversation can request commands on the saved
server. Running commands appear inline in the standard session transcript.
Expand a command row to inspect its live output.
Temporary connections support chat and selected excerpts. Save the connection
to let the conversation request an SSH command on it.

Type `@srv:` or `@server:` in the desktop composer to find a saved SSH server by
name or ID. A server reference identifies the target and grants no permission.
In a remote conversation, type the saved server ID after the prefix. The agent
resolves it through the owning Host's available server tools.

The terminal header keeps Find and the terminal actions menu in view. For a
saved server, **Save command** opens the command editor from the header or a
single-line terminal selection. Leave the name blank to use the command as its
label. If the same command already exists for that server, the terminal shows
**Command already saved.** Use
**Saved commands** in the terminal actions menu to edit or copy saved entries.
Inserting a saved command requires a verified empty prompt with shell integration.

Agents use `servers.ssh.execute` to request a command on a saved SSH target.
The connected desktop asks for approval inside bycoda of the exact target and command unless
the original coding session has **Full access**. The Host rechecks that permission
before execution; reducing access stops a command that skipped approval. Other
modes and Assistant Room still ask. No existing private terminal is shared. `servers.ssh.status` returns bounded output
and exit status. Cancel and timeout stop local SSH but can leave the remote
outcome unknown. Results are process-local and commands are never replayed on
restore. See [Working with bycoda tools](agent-tools.md) for the agent workflow.

Runbook status keeps the plain-language outcome visible, including uncertain
remote cancellation. **Technical details** opens the complete protocol reason
for copying without repeating it in the status row.

SSH settings load keys, known hosts and agent information independently. A failed
section has its own **Retry** action; successfully loaded sections remain available.

To type an address yourself, open **Settings → Devices & sharing → Devices → Add device → Computer**, enter an SSH address (`user@my-mac-mini`) or an alias from your SSH config in **Connect link or address** and click **Connect**. The machine picker also links to this Settings page.

A computer added over SSH also saves the Host's certificate pin and direct addresses over that connection. After that, bycoda connects directly over the home network or Tailscale with encryption, and uses SSH when no direct route works.

bycoda downloads the host package matching the desktop release and remote architecture, verifies its checksum, installs a background service, pairs this desktop, and opens a private SSH forward. Node is included in the host package; users do not build the host, install Node, copy tokens, or run a tunnel command. Existing running hosts are reused without interrupting their agents.

Prerequisites:

- SSH must already be enabled and reachable on the host. bycoda uses the desktop's OpenSSH client and normal SSH config, keys, and agent. Windows clients need the OpenSSH Client feature installed.
- Hosts: Windows 10/11 or Server 2019+, Linux, or macOS, on x64 or arm64. Mac/Linux need `curl` or `wget`, `tar`, and `shasum` or `sha256sum`. Windows needs Windows PowerShell 5.1, OpenSSH Server, and Task Scheduler; no WSL or Unix shell is required. Setup detects the remote platform through SSH.
- Install and authenticate each provider you want to use on the host under the connecting OS account. The host must be able to find its CLI on PATH or in its standard install directory. Antigravity uses its ACP server (`agy_acp_server`) when installed and otherwise the `agy` CLI's headless mode, on every host OS, preferring the ACP server as the desktop does. To pin a binary, put absolute paths in `provider-binaries.json` inside the host data directory, for example `{"codex": "/opt/tools/codex"}`, then restart the host. A configured path that is missing fails with an explicit error instead of falling back to discovery.
- Linux needs systemd user services. Setup runs `loginctl enable-linger` for the SSH account so the host survives logout. Lingering applies to all of that account's user services, and `service uninstall` leaves it enabled. If enabling it requires administrator access, Settings displays the recovery command. macOS needs an active desktop login; keep that Mac signed in and awake.
- Windows uses a per-user Task Scheduler task, with no time limit, under the connecting user's normal permissions. Sign in to that same account at the Windows desktop and keep it signed in and awake. Locking the desktop and disconnecting SSH are fine; signing out or rebooting interrupts agents. The task starts again at the next login. No Windows password is stored for scheduling. This uses an interactive logon token because S4U tasks cannot access network or encrypted files. [Microsoft task logon documentation](https://learn.microsoft.com/en-us/windows/win32/taskschd/principal-logontype).
- Commands the Host starts for agents and terminals use the `node` from your own PATH.
  The Host's bundled Node is only the fallback on a machine without one.
- Windows provider discovery supports native `.exe` installations and npm-generated `.cmd` shims. The host reads a shim's target without running `cmd.exe`: Node scripts run with the bundled Node runtime, installer shims with their own `node.exe`, and native targets directly. Targets outside the shim's directory and custom `.cmd` wrappers with other commands are not supported. Registry ACP agent installs use npm from the user's Node.js installation or PATH. SSH aliases can supply Windows domain/user names through the normal SSH config.

SSH host verification and password/passphrase prompts appear in Settings. Changed host keys are rejected by OpenSSH. Passwords/passphrases are used only for the current authentication, not saved. When key/agent authentication is available, opening the remote view restores a lost tunnel automatically. If SSH needs another prompt, use **Reconnect** in Settings. Reconnecting uses the saved device credential and checks the host's identity.

In **Settings → Devices & sharing → Devices**, select a computer and choose
**Edit**. A name change saves immediately. Address or port
changes use **Save and reconnect** and show connection progress.

A machine can be reached at more than one address, for example its Tailscale address and its home-network address. Besides the address you saved and its optional other address, a connected host reports its own home-network and Tailscale IPv4 addresses, and the desktop remembers them for that machine. Each connection checks all of these addresses at once and uses the saved address when it answers, otherwise the first one that does. So a Mac saved under its Tailscale address still connects over the home network while Tailscale is signed out. A remembered address is only a hint: it must present the saved address's SSH host key and answer as the same host, so another computer that takes over that address later is never used. Saved addresses never change, and each new report from the host replaces the addresses it reported before. When a connection had to use a later address, the desktop checks the preferred ones every minute and moves to the best one that signs in completely; requests in progress then continue over the new connection. An address that stays silent or fails is checked less often, up to every 30 minutes. **Devices & sharing** lists every address under **Addresses**, in the order a connection tries them: the SSH address, the other address and the ones the host found. Each row shows its kind (home network or Tailscale), whether its SSH port responds right now, and which one is in use. The SSH and other address are always available as candidates; change them with **Edit**. An address the host found can be turned off, for example one on a VPN or virtual adapter that this computer cannot reach; it is then never tried, and a connection already using it moves to another address within a minute. Turning an address on or off never reorders the list. **Try first** chooses whether the SSH address, home-network addresses or Tailscale addresses are tried first. These choices are kept when the host reports its addresses again. Hosts do not report addresses on adapters named as virtual (Hyper-V, WSL, Docker, VPN).

When a remote Host restarts, open its project or **Settings > Devices & sharing** to bring the machine back into focus. With **Reconnect automatically** on, bycoda can then reopen the SSH tunnel. For a single attempt, select the computer under **Devices** and choose **Try now**. A background request may report “No active SSH tunnel” even when automatic reconnect is enabled.

For a machine that is out of reach, automatic retries back off from about 2 seconds to at most 1 minute, with the window hidden or not. A network change, wake or focusing the window tries at once. A connection that drops again within 30 seconds keeps the longer wait. Nothing is dialed while the computer is offline, and machines that are off, need a sign-in or changed identity wait for you. The **Reconnect** button and the project row show progress only for a reconnect you start.

While a project's machine cannot be asked, its Files and Changes panes, and its session list when the machine is not added, paired or turned on here, show one notice instead of loading: the machine is not added on this computer, it no longer accepts this computer's pairing (pair again), it needs you to sign in, it is turned off here, or it is not answering (bycoda waits for it). A machine that is only not answering keeps what a pane already loaded, dimmed under a reconnect notice, and the notice replaces a pane only when it has nothing loaded yet. On the full page, **Manage machines** opens **Settings > Devices & sharing**. These panes start no reads or background checks meanwhile and load again on their own once the machine is available. A machine whose state is not known yet is still asked once.

The forward binds to a temporary port on the laptop's loopback interface. Quitting the desktop closes only that forward. It does not stop the host service or its agent sessions.

**Remove** in Settings asks for confirmation and offers two choices. **Remove from this desktop only** deletes the saved connection and closes its forward. The host keeps running, and this desktop's device credential stays valid on it. **Revoke access and remove** first asks the host to revoke the credential this desktop is using, then removes the connection. It needs the machine to be reachable, and if revocation fails the connection is kept. A machine that already refuses this desktop's credential has nothing left to revoke, so only the first choice is offered; its row says so and, for an SSH machine, **Pair again** sets it up over its saved SSH address and takes over the saved connection. Neither option stops the host, affects other desktops' credentials, or deletes sessions. Adding the same machine again reconnects its projects, tabs, and history.

Restoring a saved SSH tunnel shares one 20-second budget across address checks and
connection attempts. Other requests to that machine report that reconnect is in
progress. If every address is silent, SSH still tries the preferred address.

## Start a session

1. In the project rail, click **+** next to Projects and choose **Open folder on a machine…**.
2. Choose the machine, browse to an existing checkout (or type its absolute path, such as `/home/me/code/my-app`), and click **Open**.
3. Send a message. The first message creates the session on the host with the model, reasoning effort, and permission mode shown in the composer.

If the folder list fails to load, use **Retry loading folders** in the folder picker.

Remote projects show a server icon in the project rail. Hover or focus the project to see its machine, folder path, and connection status. Remote sessions show the server icon beside the provider icons.
The new session screen shows the saved machine name and the folder path on that machine. If the name is unavailable, it shows **Remote computer** beside the path.
While a remote turn runs, the composer shows its working status and offers **Stop**.

The composer's model picker lists models for the providers installed on the host. Model, provider-specific settings, and permission changes apply to the host session directly, and the next turn uses them; a change made during a running turn is applied when that turn finishes. If the host cannot load its model list, or no longer lists the session's model, the session's saved settings remain visible. The normal workspace and branch pickers use the host checkout through the shared file and Git commands. Choose an existing host worktree or create one from a branch before the first message; the session then runs in that working copy. Once the conversation starts, its worktree is fixed, as in a local session. Start a new session to use another worktree. The branch picker can search local and remote branches, create a local branch, and switch the current working copy when it is clean and the project's sessions are idle. Machine connection state appears on its project rail dot.

The **Explorer** sidebar and Go to File use the normal file views for host folders and files. Opening a text file uses the normal editor tabs. Saving writes back to the host; remote reads and edits are limited to 1 MiB text files. File creation, rename, deletion, and project search use the same controls as local projects. The **Changes** sidebar and Git history graph use the normal Git views, including file diffs, staging, discarding, commits, pushing, and pull request creation through `gh` on the host. Remote pull requests use the host's commit list and diff summary for their title and body. An ordinary folder outside Git shows an empty Changes state. Git changes are refreshed every few seconds. Generated commit messages are not available remotely yet.

The composer’s **+** menu supports file and image attachments, and its **Mode** menu offers Plan mode and saved drafts, when the host advertises these capabilities. Attachments are copied to the host’s private data directory before the turn or draft is recorded; each file is limited to 20 MiB. Image previews are restored from the host when you reopen a conversation. A saved draft's text is in the composer, where you edit and send it. Plan mode uses the host provider and produces a reviewable plan card whose Build action continues on the host with the session’s current model. Update older hosts to enable these actions.

Features that read or run on this computer are not available in these projects: `@` file mentions, skills and slash commands other than `/plan` and `/compact`, Operator and Orchestrator, and terminals. Worktree deletion and the local worktree settings page are not available remotely yet. Plans from the transcript open normal read-only plan tabs. Source files stay on the host; this feature shares host-owned sessions, not working-directory synchronization.

## Manual connection (advanced / development)

Use Node.js 24 or newer on the host. Install and sign in to the providers you want under the same OS account that runs the host. The host uses that account's default provider credentials and searches its PATH and common per-user and system installation directories.

From a checkout of this version of bycoda on the host:

```sh
pnpm install --frozen-lockfile
pnpm run host:build
node build/host/bycoda-host.mjs start
node build/host/bycoda-host.mjs pair --name "My laptop"
```

`start` launches the host independently of the terminal. `pair` prints a device ID and a device token; copy the token to the receiving desktop. Create a separate credential for each desktop. Tokens grant control of the host as its OS user, including provider execution and workspace reads.

The host binds only to `127.0.0.1:3776`. State and logs live in `~/.bycoda-host` (`%USERPROFILE%\.bycoda-host` on Windows). Unix permissions restrict access to the owner; Windows ACLs restrict it to the current user, SYSTEM, and Administrators. Use `--data-dir` and `--port` to override them. `serve` runs in the foreground for debugging.

Open an SSH tunnel from your laptop:

```sh
ssh -N -L 3776:127.0.0.1:3776 user@your-host
```

Under **Settings → Devices & sharing → Devices → Add device → Computer → Advanced**, enter `http://127.0.0.1:3776` in **Host URL**, fill in **Device token** and choose **Connect**.

When the laptop wakes, restore the SSH tunnel. The remote view reconnects automatically and loads the host's latest persisted snapshot. An uncertain request retains its original command ID, including creation of a new session and its first message. **Retry** asks the host for that same command’s receipt, so a lost response does not create another conversation or submit the prompt again. When the Host has no receipt for a held question answer, approval or Stop and its run is over, the request is cleared. A cleared question answer is shown in a notice, so you can send it as a message. An answer whose question still waits is sent only when you press **Retry**, with the same command ID. Pending requests survive restarting the desktop and belong to the tab that created them.

Every conversation of a project on this computer runs on this computer's Host, which
also keeps its notes, drafts, reminders, automations and usage. The desktop app
holds no conversation database and runs no provider turn itself. Moving a
conversation to another computer is not part of this.

A project that exists on two computers lists the conversations of both. A conversation belongs to
the computer it was started on; opening one and sending a message goes to that computer. The
settled state of each conversation is that computer's own, which this desktop remembers from its
last answer, so a computer that is off or slow still shows its settled conversations on the shelf
at start, and one never read here holds back its older conversations until it answers.

HTTPS endpoints can also be entered if you operate a reverse proxy to the loopback host. Plain HTTP is accepted only for loopback endpoints. Native desktop HTTP carries the saved credential. The native connection store is `remote-machines.json` in the desktop app's data directory, with mode 0600 on Unix. Device credentials in this file are encrypted with a key held by the operating system's credential store. Existing plaintext entries migrate when the desktop loads its saved connections. Backups made before migration can still contain the original keys.

## Keep this computer reachable when bycoda is closed

By default the local Host belongs to the desktop app: it starts when bycoda opens and stops when bycoda quits. While it is stopped, phones and other computers cannot reach this computer's projects, and automations do not run.

To keep it reachable, open **Settings → Devices & sharing → Access** and turn on **Keep this computer reachable when bycoda is closed**. The Host then runs as a login service and keeps running after bycoda closes. Turning the switch off hands the Host back to the app. Computers that already had a login service keep it.

A change while sessions or shells are running waits until they finish, shown as "Turning on/off when running sessions finish". **Switch now** interrupts them after a confirmation; their history is kept. Quitting bycoda while sessions run lists them and asks first. Quitting then stops them gracefully and keeps their history.

Setting up SSH access to a remote machine turns this switch on for that machine, and the success notice says so. To return it to app mode, turn the switch off on that computer.

## Manage the host

```sh
node build/host/bycoda-host.mjs status
node build/host/bycoda-host.mjs devices
node build/host/bycoda-host.mjs revoke DEVICE_ID
node build/host/bycoda-host.mjs stop
node build/host/bycoda-host.mjs service uninstall
```

SSH setup names each device credential after the desktop's computer name. Removing a saved connection from the desktop does not stop the host. It revokes the device credential only when you choose **Revoke access and remove**. Otherwise, use `devices` and `revoke` on the host to remove access. Stopping the host interrupts active turns; restarting retains their transcripts and marks them interrupted. No uncertain provider operation is automatically replayed after a host crash.

`service uninstall` is the cleanup path for a host you no longer want running. It removes the systemd user service, the LaunchAgent, or this user's scheduled task. It then stops the host, including a manually started one, and interrupts any running turns. It never deletes the data directory. Sessions, logs, and device credentials stay in `~/.bycoda-host` until you delete that directory yourself. To remove access without stopping the host, use `revoke` instead. On Linux, the command prints how to turn off lingering if nothing else needs it.

The machine must remain awake. Manual `start` launches a detached process. `service install` installs a user service; SSH setup runs it automatically. Only one host may own a data directory. Restart the host after changing its provider installation or PATH. Service installs preserve an already-running host, including one previously started manually.

SSH-installed hosts have a launcher at `~/.bycoda-host/bin/bycoda-host`; use it in place of `node build/host/bycoda-host.mjs` in management commands. Linux services are named `bycoda-host.service`; macOS uses `com.bycoda.host`. A service manager can restart a stopped process, so use `service uninstall` rather than `stop` to keep the host stopped.

On Windows, the launcher is `%USERPROFILE%\.bycoda-host\bin\bycoda-host.cmd`. The scheduled task is named `Bycoda Host-<user SID>`; `service uninstall` unregisters it and stops the host. An update keeps the task and only changes what it starts. While another computer updates this one, the app here says that its host is updating. Normal cancellation and shutdown stop the provider's process tree. A plain manual `start` is detached, but use `service install` for SSH-hosted Windows sessions so Task Scheduler owns the process independently of the SSH login.

### Drive sessions from the terminal

Use `bycoda-host` (or `node build/host/bycoda-host.mjs` in a checkout) to list, start, message, inspect and wait on sessions on the running Host:

```sh
bycoda-host session list [--project <id-or-path>] [--json]
bycoda-host session start <prompt|-> [--project <id-or-path>] [--title <text>] [--harness <name>] [--model <id>] [--effort <level>] [--wait] [--json]
bycoda-host session send <session-id> <message|-> [--wait] [--json]
bycoda-host session show <session-id> [--messages <count>] [--json]
bycoda-host session wait <session-id>... [--any] [--timeout <seconds>] [--json]
```

Without `--project`, the commands use the project that contains the current folder. Pass `-` to read the message from standard input. `session start` prints the new session ID. With `--wait`, `start` and `send` wait for the turn to settle and print the reply; `start` then writes the ID to standard error. A message to a busy session waits in its queue. `session wait` waits for all listed sessions by default, or for the first one to settle with `--any`. Pass `--json` for machine-readable output.

Exit codes:

- `0`: finished.
- `1`: failed, stopped, or usage error.
- `2`: waiting for your answer.
- `3`: timed out.

## Release packaging

`pnpm run host:package` builds a self-contained package for the current Windows/Mac/Linux architecture. `pnpm run host:package -- --all` builds all six archives, using pinned official Node binaries and checksums. Archives contain the host bundle, runtime, launcher, and licenses. `host/package.mjs` pins the runtime version. Cross-packaging Windows on Unix requires `zip` and `unzip`; native Windows packaging uses PowerShell.

The optional physical admission module has an explicit native build:

```sh
pnpm run host:admission:build --target win32-x64
pnpm run host:package -- --target win32-x64 --native-admission
```

The native command requires the selected Rust target and its linker to be
available; it does not install toolchains. It writes a target-specific bundle
under `build/host-native/`. Packaging verifies its target, checksum and current
native source fingerprint before replacing a package. For `--all`, first build
all six native bundles. `--native-admission-dir` selects an alternate directory
containing those target folders. Ordinary `host:build` and `host:package` remain
usable without a native module.

For a development Host, build JavaScript normally and use
`pnpm run host:admission:build --output build/host` to place the native manifest
beside its worker. Images use immutable hash filenames; rebuilding changes
the manifest without overwriting a loaded image. A running Host keeps its original
module until it exits. Missing or unsupported native admission leaves an ordinary
Host explicitly unjoined; a corrupt configured module or a fault after joining
holds protected work. Windows actual-connection attestation and participating
writer fences do not establish complete actor coverage. Linux/macOS actual SQLite
connection attestation and full migration qualification remain pending.

Windows Node/SQLite limits the UTF-8 extension loading path, including the
Windows namespace prefix, to 260 bytes. The flat image filename keeps the bundle
compact; a longer configured path is refused before joining. Choose a shorter
build/package location for that case. No working-directory change or unverified
alternate image is used.

Each tagged release publishes `bycoda-host-{darwin,linux}-{arm64,x64}.tar.gz`, `bycoda-host-win32-{arm64,x64}.zip`, and their `.sha256` files alongside the desktop installers, and its desktop builds are configured with that release's download address (`BYCODA_HOST_RELEASE_URL`). SSH setup installs the matching version under `~/.bycoda-host/runtime`.

**The host on this computer** ships inside the Windows and macOS installers. On start, an installed release app installs that host if this computer has none, and upgrades it when the bundled version is newer, using the same verified installer as SSH setup. It never downgrades, waits while the host has running sessions, unless you confirmed the app update to this version, or while another update is being installed, and treats an unreadable host database as busy. A waiting or failed update is shown in Settings → Devices & sharing and retried while the app is open. Nothing is shown while the running host is already the build that ships with this app, even if its install record still awaits a repair.

If the desktop could not verify the saved conversations during a Host restart, **Retry** checks them again before reloading the saved tabs.

**Unreleased development builds:** automatic first-time installation and **Update Host** require host archives published for the desktop version. Tagged releases include the matching archives; an unreleased checkout does not. Until the matching release is available, use the manual development connection above. A missing archive produces an explicit error in Settings. No fallback to an arbitrary latest release or unverified download is used. Connecting does not automatically upgrade a running host. When an SSH host lacks Explorer or Changes, select the computer in **Settings → Devices & sharing → Devices** and choose **Update Host**. This downloads and verifies the matching package, restarts the host service, and reconnects using the existing device credential. The restart interrupts active agent turns; sessions and history remain on the host. URL connections must be updated on the host manually.

## Automations during a connection outage

Workflows opens on the computer you use. New work, sprints, automations and crews start
there; another computer is used when you choose it. One **Connection issue** chip names
the machines that did not answer and why. A machine you turned off yourself is not
reported, and choosing it in a picker or filter shows its state. Previously loaded
remote records remain marked as out of date. **Retry** requests a fresh connection
check, including recovery of a dropped SSH tunnel. It preserves the open draft and does
not save or run an automation.

## Interrupted helper requests

Reminders are kept by the Host that owns the conversation, so one set on any of your
computers shows, and is announced, on every connected one. A connected computer checks the
others' reminders every 15 seconds. A reminder that becomes
due while the app is closed remains pending, and an already claimed reminder is not
sent again merely because a notification or reply failed. Notes images return a
usable path only after their file bytes are written and synchronized; a failed or
uncertain outcome keeps its original status and should be checked before inserting
the image again.

Workspace capture can temporarily refuse SSH setting changes, SSH runbook changes, new runs,
scheduled review refreshes and recovery from saved run records. A refused change
leaves the saved records unchanged; retry after capture finishes. An already
accepted run keeps its original permission through its last local status write
and worker cleanup. Its cached status and Stop control remain available while
new work is refused. Stopping the local SSH process can still leave the remote
script's outcome unknown; check that outcome before starting another run.

Development source now retains the original desktop finish/format request before sending it. If the connection breaks after
the Host may have accepted the request, recovery asks for that original's outcome
instead of repeating the operation. An unknown outcome stays pending; it does
not mean the operation failed. In particular, formatting must not be repeated
automatically.
After the local result has been safely consumed, a separate acknowledgement lets
the Host release its large retained result. If that acknowledgement is interrupted,
the app retries cleanup without repeating the original operation. Pending cleanup
does not undo a successful local result. When retained result capacity is full,
the Host rejects new formatting before starting it.
This source behavior still requires installed-platform acceptance; it is not a
claim about the version currently installed on your computer.

If the Host's helper handler has finished but its result is still unknown,
development source can release that request's reserved result capacity without
repeating it. Later requests can proceed while the original remains pending.
Requests whose helper is still running, or whose admission was interrupted, keep
their reservation. Releasing capacity does not mean the original failed or that
it is safe to send it again.

Compatible new Hosts also tell the desktop when an exact unknown format request
can no longer produce a recorded result. The desktop then releases that result's
reservation while keeping the original request protected against replay. New
format requests use the formatter's smaller enforced output limit and separate
native capacity from control operations; retained older requests keep their
original limits. A recovered completed format result can be discarded after its
original caller is gone, without applying old text to the current editor.

New development clients can also clean up completed delivery records in ordered
groups while retaining a permanent guard against replay. Interrupted cleanup does
not repeat the operation. Missing or uncertain outcomes stop cleanup until their
original state is known. After a computer connection starts using this protocol,
older clients must update before sending new finish replies or
formatting requests through that connection; existing outcomes can still be read.
This remains development-source behavior pending installed-platform acceptance.

## Scope of this first version

Supported: persistent remote text conversations with all ten local provider adapters, follow-up turns, approvals, questions where the provider offers them, cancellation, per-device revocation, reconnect, remote file browsing and text editing, Git status, file diffs, and history, staging and commits, branch selection and creation, worktree selection and creation, and a tracked Git diff against HEAD. OpenCode's server and event stream stay on the host's loopback interface. Cursor's optional enrichment from its native session database is not available on the headless host; basic transcript and subagent events still work. The desktop polls the host and downloads only transcript blocks that changed since its last update (every 0.75 s while a session runs, 3 s otherwise). The desktop rejects any single host response over 16 MiB. A sync above 4 MiB, such as reopening a very long transcript or one very large tool output, is sent as a series of bounded pieces of one consistent revision. Transcript size is therefore not limited by the response cap. The host writes streamed output in 120 ms batches and keeps a bounded event journal.

Remote history appears in the Sessions sidebar of each project on a machine. Host snapshots also populate the app's normal session state while the tab is open; the app keeps no local session store. Remote `/compact` uses the provider's context compaction, and `/plan` selects the host provider's plan mode. Queued follow-ups and editing the last message still need host commands. Other local slash commands and skill expansion are not yet available remotely. For interactive terminals, see [remote project terminals](terminal.md#open-a-remote-project-terminal). Worktree deletion, generated image output, Operator, Orchestrator and automations are not implemented yet. Other remote prompts are sent directly to the provider.

The headless host runs the reused TypeScript adapters with a Node process backend. It proves the execution boundary without introducing the planned Rust daemon/worker IPC yet. Node is included in host release archives, separately from the desktop application.

## Verify

### Conversation read failures

Saving a running conversation while another device reads it does not
invalidate an already coherent snapshot. The Host still verifies the physical
database, project and conversation owner before returning it. Replacement,
deletion or a backwards revision requires a fresh read.

Read capacity and owner transitions report a temporary read failure; the viewer
keeps the last loaded conversation and retries through its existing refresh flow.
A machine that refuses a read because it is busy is not shown as an error: the
view keeps its data, shows **The machine is busy. Retrying…** and retries after
2, 4, 8 and 16 seconds before it reports the failure. The model list and the
background check for delegated runs retry the same way, and a lost connection is
explained once by the machine's connection notice.
The readonly helper keeps its 32 MiB full-snapshot safety limit. Exceeding that
limit reports an explicit size error rather than a generic Host read failure;
automatic retries cannot resolve that limit.

```sh
pnpm run host:build
pnpm run test:host
pnpm run check:web
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test
```

Host tests use fake provider executables and temporary loopback servers. They do not contact paid models. They cover the Codex and Claude transports, Pi/OMP RPC, ACP providers, OpenCode HTTP and event streaming, cross-client reattachment, duplicate sends, approval races, interruption recovery, device revocation, path checks, and detached host lifecycle. On Node 26, use `NODE_OPTIONS=--no-experimental-webstorage pnpm run check:web` to avoid its experimental global storage interfering with the existing happy-dom tests.

For the real OpenSSH transport and native askpass smoke test on Linux/macOS, build with `pnpm run host:package` and `cargo build --bin bycoda`, then run `python3 scripts/checks/test-remote-ssh.py`. It uses a disposable loopback sshd, temporary keys and known-hosts file, and an isolated packaged host. It leaves personal SSH configuration, provider credentials, and OS services untouched.

Host CI runs on Windows, macOS, and Linux. Windows-specific tests cover ACL inheritance, Task Scheduler definitions, bootstrap parsing/installation, and provider child-process cleanup. They use temporary data and mocked task registration so normal test runs do not install or replace a real user's background task. Full SSH-to-Task-Scheduler setup must also be validated on a signed-in Windows host before a supported release.

## Where approvals appear

Required approvals appear inside the source conversation when it is visible, or in an application confirmation when it is not. SSH, desktop actions, management, Inbox, Room delegation, file access, privacy recovery and quit confirmations use this flow. The exact target and operation remain visible. Expired requests, closed source windows and changed privacy scope cannot authorize work. Application-owned approvals never fall back to an operating-system or browser confirmation dialog; system permission prompts and file pickers remain platform-owned.

Full access reuses execution permission for saved SSH commands in the original coding session. It does not grant publication, credentials, clipboard or physical input, persistent file access, privacy changes or delegation. Those decisions keep their existing approval boundaries.

### Short connection interruptions

The desktop retries interrupted reads in the background. A read can show a small
loading indicator during its first three seconds. If the Host reports that it is
shutting down, the desktop gives the restarted Host seven seconds to answer.
Failures that need your input appear immediately. Unconfirmed deliveries remain
visible so you can check the outcome before sending again.

During sleep, network changes or a Host restart, mounted workspace panes share one
**Reconnecting…** notice per machine for up to 45 seconds. Loaded content and drafts
stay available; authentication, identity and protocol refusals still need immediate
attention. A longer outage exposes the existing reconnect controls and details.
Automatic reconnect disabled keeps manual recovery available immediately.

A failed request does not close an SSH forward that still answers a bounded HTTP
probe. SSH keepalives tolerate three missed replies at 15-second intervals. Recovery
never replays an operation whose outcome is unknown.
