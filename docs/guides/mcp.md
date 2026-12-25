# MCP connections

**ByFuse MCP Hub** manages connections, discovers tools and runs plans and workflows on the Bycoda Host.
For example, ByFuse can group issues by project and return just the counts to the model.
Look for ByFuse MCP Hub in session activity to inspect a run or stop it.

## Integrations managed by Bycoda

Connected, enabled services from Settings > Integrations appear once in the local MCP list.
Manage their accounts there. No separate server, token or second sign-in is needed.
An independently configured MCP server keeps its own credentials and controls.

When you select a paired Host, MCP settings show that machine's connected services.
The remote desktop must be running. A missing or offline desktop leaves the managed
list empty. Local accounts stay on this computer. Refresh checks the selected Host
again. Older remote builds may report only work-item providers.

With the desktop open, a parent project session with Inbox access can discover these
connections with `mcp.list` and inspect their types with `mcp.types`. Use the following
source in `mcp.execute` or a workflow read step. Change the request ID for a fresh read.
For managed `bycoda:*` reads, `mcp.types`, sources and programs default to the
`items` array. A program receives the rows directly, so use `mcp.issues({}).length`.

```json
{
  "sources": [
    {
      "server": "bycoda:github",
      "tool": "list",
      "arguments": { "state": "open" },
      "requestId": "issues1"
    }
  ]
}
```

GitHub, GitLab, Azure DevOps, Jira and Linear support project Inbox reads under
`bycoda:github`, `bycoda:gitlab`, `bycoda:azuredevops`, `bycoda:jira` and `bycoda:linear`.
When the session also permits Inbox comments, a workflow write step can call
`comment` with a previously listed `item` and a `body`. The desktop asks the owner
to review the target and text even in Full access. Keep the original request ID
when checking an uncertain result. A new ID could post a second comment.
`mcp.execute` remains read-only.

For a small list, call `mcp.tools.call` directly with the managed server, tool
`list`, arguments and a request ID. The first page fits 20 items and 24 KB of
row data. If `hasMore` is true, repeat the same server, tool, arguments and
request ID in a source for `mcp.execute`. Set `cachedOnly: true` and use
`nextOffset` as the plan's `offset`. The Host
uses the original Inbox receipt. For a count alone, use `limit: 0` and read
`total`. Use `select` to keep private fields out of model context.

Email, Slack, Discord and Teams expose `status` in plans with empty arguments and
path `items`. Only the provider and connection flag are returned.

Use `mcp.messages` in a parent project session for private reads. Each request needs
separate desktop approval, including in Full access. Start with
`{"server":"bycoda:email","tool":"accounts","arguments":{}}`. For `threads`, pass
`accountId` and `accountRevision` in `arguments`. For `messages`, also pass `threadId`.
Approved text becomes visible to the session's model. The tool cannot send messages.
External access tokens cannot use these managed sources.

Settings > MCP lists servers managed in bycoda first, followed by **Found in your agents** for
connections discovered in installed agent configuration files. Choose **Add** to reuse the saved
command and arguments or server URL in one click. HTTP servers that require OAuth start sign-in
right away. If only the desktop app sees a connection, **Details** opens its source information.
Search filters both lists and stays intact during refresh. Refresh failures appear after the
last loaded row and keep that result available with Retry.

On the desktop, choose **Global** and **This computer**, then **Add ByShoot** to register
the local `byshoot-cli mcp` command. If ByShoot is already listed, **Open ByShoot** shows
its details. For a custom installation, use **Add server** with the JSON from ByShoot.
The **Bycoda MCP Hub** button in ByShoot opens these settings. Capture permissions stay
under your control in ByShoot.

Choose **Add server** to register an HTTP (**URL**), local (**Command**) or **JSON** server directly
in bycoda without editing individual agent files. For HTTP servers that do not support RFC 7591
dynamic client registration, switch **OAuth client** to **Manual** to enter a pre-registered
**Client ID**, optional vaulted **Client secret** (never stored in plain JSON), and optional pinned
**Issuer URL** / **Token endpoint**. When a server rejects an access token with HTTP 401, the Host
performs a single-flight refresh and transparently retries the request once before asking to sign in
again. If a browser callback cannot reach the local loopback listener, open **Paste callback URL**
inside the server details to finish sign-in manually.

When OAuth sign-in completes or Hub server configuration changes, idle Claude and Codex sessions
automatically reconnect on the next turn while preserving conversation history. ACP agents
receive Hub servers through the Host `ext-mcp` stdio proxy; see
[Providers and delegated conversations](#providers-and-delegated-conversations).

Each connection shows permission, verified readiness and activity separately.
Configured or signed in does not mean verified ready. Current successful connection
health can confirm readiness; a failed refresh clears the old health observation.
Activity stays unknown where the provider does not expose a live operation feed.
Opening this page reads connection status and imports new definitions into the selected Host.
The Hub inventory read does not start servers.
Choose **Test connection** in the server details to initialize that server on the
selected Host and read its tools. The details show the check time, the searchable
tool list or a recovery step. The test uses that project's effective credentials.

Rows show configuration sources, effective account scope and startup behavior.
**Built-in bycoda tools** shows a recent conversation's observed MCP attachments,
the grant each group requires and the time the Host last saw its tool list.
An unseen group is **Unverified**. The view does not probe tools or start servers.

The Host scans global and project MCP configurations, including Claude Code, Claude Desktop (global), Codex,
OpenCode, Cursor, Grok, Gemini CLI, Antigravity, Hermes, Pi and Oh My Pi. It imports
supported settings into its encrypted vault. Source edits and removals are reported in
Settings. The Hub keeps the saved connection: open the server and choose **Update from
source** to take the file's new settings, or **Remove** once no provider file declares it.
Import leaves provider files intact.

The Hub serves every server it can reach itself: local (stdio) servers, and remote servers
with headers, saved credentials or a bycoda sign-in. Sessions reach these through the Hub,
so their launch details and credentials stay on the Host. A remote server bycoda has no
sign-in or credentials for is a **Provider connection**: each provider connects with its own
sign-in. Sign in under **Use in bycoda** to use it from every provider.
Provider-only connections stay in their own configuration. Strict provider
launches can reuse simple endpoint and environment references. If the declaration
requires a private value, connect it in **Use in bycoda** to make it available there.

Each server has one effective connection in a project. A project connection overrides
the global connection for the same server: the same program and arguments, or the same
HTTP origin and path. A launcher spelled differently (`npx` and `cmd /c npx`, `-y`,
`@latest`) is the same server. The model sees one name. Projects without an override
share the global connection. The project and global connections can run concurrently with
separate credentials, processes, upstream sessions and catalog cache entries. A row and
its details identify the effective scope and indicate when it overrides a global connection.

**Server process** in the details of a local server chooses who shares one running process:
**Automatic**, **One for all projects**, **One per project** or **One per session**.
Automatic shares only servers known to keep nothing between sessions; every other server
gets one process per session, started in the project folder. A shared process uses less
memory and CPU, and the row states what applies now.

**Read-only tools** appears when a server does not say which of its tools only read. Such
tools count as writes: they ask before they run and are missing from read-only connections.
Run **Test connection**, then choose the tools that change nothing. The choice applies at
once, also to running conversations. A tool the server adds later is not chosen, a tool the
server itself marks as writing or destructive keeps asking, and pointing the connection at
another command or address clears the list. A server that only a repository file declares
does not offer the setting.

Open a row and look under **Settings** to manage enablement, sign-in, saved credentials,
session startup, server process sharing, read-only tools, editing and removal in one place.
A session can also ask for the sign-in itself; see [Sign-in requests from sessions](#sign-in-requests-from-sessions).

**Session startup** below the list applies to new sessions on the selected computer.
**Start MCP servers** chooses **When needed** or **With every session** for
eligible servers. In on-demand mode, one `bycoda-conversation` connection lets a
tool-capable session discover, describe and call servers on its owning Host.
Listing the inventory starts no servers. Describing an uncached server can start
it. To start just one server with every session, open it and turn on
**Start with every session**. This applies to every server the Hub serves, local or remote.

Claude Code, Codex and OpenCode use the Hub startup configuration for eligible
servers. OpenCode v2 uses a private ACP process for conversations with session
tool grants. A conversation that acquires grants after using the shared service
must reopen its original provider session through private ACP.
Other providers also receive Hub servers; see
[Providers and delegated conversations](#providers-and-delegated-conversations).
Pi's native MCP discovery is disabled for bycoda's live Pi process.
Settings identifies providers that may still load native copies of imported servers.

The chat's `/mcp` picker shows its Host's Hub inventory alongside provider
configuration. A Hub selection adds the server's Host name to the message context.
The Host still resolves the project and checks session permissions at call time.

The session hint previews only connections available on demand, without starting
them. The gateway distinguishes on-demand, wired and provider connections.
Wired and on-demand tool calls follow the same [tool approvals](#tool-approvals). Gateway
results can include bounded structured data and PNG or JPEG images.
The Host reuses an upstream HTTP session for requests on the same effective connection
(supporting both Streamable HTTP and legacy HTTP+SSE endpoints).
It retires idle, expired or failed sessions and requests deletion when supported. If the
server has forgotten a session, the Host starts a new one and sends the request again.
**Test connection** uses a fresh session.

A remote server's tool list is read again when it is ten minutes old, when a call names a
tool that is not in it, or when the server reports a change. A local server's saved list is
replaced when the running server reports a change.

A write the server never ran (not sent, connection refused, or an HTTP 401, 403, 404 or 429
refusal) may be sent again at once. If a write was sent and no answer came back, bycoda
refuses to repeat it until you have checked the target. A call without a request ID is
accepted again after ten minutes; a call with one stays refused for that ID.

The Host log records server failures (start, unexpected exit, memory stop, capacity, HTTP
and sign-in refresh) by server name and error type, never arguments, results, addresses or
credentials.

Coding sessions can manage MCP connections in their project through conversation actions:

- `mcp.list` rereads provider files and lists the effective connections, including inherited, disabled and provider-only connections. It reports access, sign-in state and provider-file changes without exposing configuration values or starting servers.
- `mcp.apply` uses the listed connection name to import changed provider-file settings or forget a connection whose entry was removed.
- `mcp.setEnabled` turns a connection on or off by its listed name.

The desktop asks for approval for each connection change unless the session is in Full access mode. A user-scope change affects every project on that Host. Crew allowlists still apply. These actions are available to sessions only; delegated conversations cannot use them.

Settings > MCP opens in **Global** view. Choose a **Computer** to see its machine-wide
provider configuration. The list starts on **This computer**. Switch to **Project**
and select a project to see its configuration and inherited global entries. The
project determines which computer and Host bycoda uses in this view. Select a project
to change Claude Code permissions.

If the selected computer has a reachable Host but lacks the updated bycoda desktop
app, you can still view servers the Host knows about and manage their bycoda credentials.
Install the updated desktop app on that computer to edit provider configuration.
Global refresh does not run Claude's project-based health check. Each row belongs to a specific
provider and scope, shown as a tag next to its name: **Global** applies to every
project for that provider, **Project** is saved in the selected project's provider
configuration, and **Local project** applies only to the selected project in your
personal Claude configuration. Filters can narrow the list by provider and scope.
**Add server** defaults to **bycoda Hub** on the selected computer. Add a Global
server for that computer or a Project server for the selected project. The Hub
publishes the entry to bycoda-managed Claude Code, Codex and OpenCode sessions.
Open a Hub server to edit, disable or remove its definition. A project definition
for the same server takes precedence over the Global one for that project.
Global Hub credentials apply on that computer. Project credentials can override
them. Choose a provider in the add form when you need its own configuration file.
In Project view you
can also choose the scope. Claude Code starts with **Local project** in this view.
For HTTP or HTTPS servers, enter the **Server URL** where
supported. Choose **JSON configuration**
to paste an `mcpServers` block or a server object, including stdio configurations.
Project scopes identify their project. A successful save opens the new server's
details for authentication and the connection test. If saving
succeeds but refreshing fails, the dialog keeps the saved fields locked. **Retry**
only refreshes discovery; it does not add the server again. **Done** closes the dialog.
Credentials saved by one provider are not evidence that another
provider is signed in; complete that provider's authorization when needed.

For a server that needs an API token, select **Project**, open the server and choose
**Set credentials**. Enter HTTP header names and values for an HTTP server, or
environment variable names and values for a stdio server. The project's Host stores
these values in its encrypted vault. Keep tokens out of provider JSON, which may be
shared with the project. These credentials apply to bycoda sessions for the selected
project on that computer. Start a new session after setting, replacing or removing
credentials. Saving replaces all previously saved values for that server in the
project. Removing them restores the server's default authentication for new sessions.
Sessions reach a server with saved credentials through the Hub, so the values stay on
the Host.

Use a file's **Enabled** switch in the detail panel to enable or disable a server for
Codex, OpenCode or Claude Code. Codex and OpenCode changes apply
to that exact provider, scope and configuration file. Claude Code changes apply to
every scope with that server name in the selected project. Cursor and Claude Desktop
connections require their own client controls and do not support this action here.
A disabled connection stays
listed so it can be enabled again. **Disabled** describes saved configuration,
not connection health. Start a new conversation in the provider to load the changed
tool configuration; an existing running conversation can retain its current tools.
If saving fails, the row retains its last confirmed state. Refresh and inspect the
configuration before retrying an uncertain write.

For a remote computer, use **bycoda sign-in** for supported HTTP OAuth connections.
The selected bycoda Host handles authorization and stores the login for its sessions.
Manage provider CLI sign-in on the computer that runs that provider.

Open a signed-in server's details to see the account email or name when the
server advertises a compatible MCP profile tool. bycoda looks it up automatically
using the selected computer and project's effective OAuth login. When a profile
is unavailable, the row keeps its sign-in status and says so.

In **Global**, bycoda sign-in sets the computer's default account for that server.
Choose **Cancel** in the server list or details to stop a pending bycoda sign-in.
In **Project**, bycoda uses that account until you sign in or disconnect for the
project. **Uses global sign-in** identifies an inherited account. Choose **Use a
different account** to sign in for this project, or **Disconnect for this project**
to stop using the server's OAuth login in this project. After either action, the
project uses its own sign-in state and stops falling back to the global account.

For local enabled HTTP/SSE connections managed by Claude Code, Codex, Cursor or
OpenCode, choose the provider's **Sign in** action and complete authorization in your
browser. bycoda runs
the provider's own CLI and refreshes the list after it finishes. Keep the app open
while authorization is pending. For a connection already reported as Connected or
Signed in, the row's action menu offers **Sign in again**. If the provider's CLI is
not installed, the page says so instead of starting a sign-in.

If a configuration file exists but cannot be read, for example while a provider is
rewriting `~/.claude.json` or after a syntax error, the page names the file and the
reason instead of showing "No MCP servers configured". Its servers are not listed until
it is readable again; choose **Retry**. Nothing in the file is changed.

**Configured** means the configuration was found. It does not confirm a connection
or a successful login. Opening settings reads configuration only. Choose **Refresh**
to run provider health checks; these may start configured MCP helpers. Claude Code
rows show **Checking** until the Claude CLI reports health; that check can take
more than 30 seconds, and servers it did not
reach in time stay Configured. Claude CLI health is matched by name and is not verified
independently for duplicate names in different scopes. Codex rows show **Signed in**
or **Needs authentication** from Codex's own sign-in state. Cursor and OpenCode can remain
Configured after a successful login because this list has no independent health
probe for them.

Disabled connections, local/stdio tools and clients without a supported CLI login
do not offer this browser action. Manage Claude Desktop authentication
in that client. Cursor uses its [CLI MCP login](https://cursor.com/docs/cli/mcp).
The detail panel shows each file's path, with **Show in folder** and **Copy config
path**.

Adding a Cursor, Claude Desktop or OpenCode server keeps unrelated JSON/JSONC
settings, comments and property order. Existing symbolic links continue to point to the
edited target. If the configuration is invalid, contains duplicate keys or changes
while saving, the operation stops so you can inspect the file before retrying.
An uncertain native replacement reports its retained recovery files; inspect the
configuration before submitting the same change again.

**External MCP access** is separate: it lets another client use bycoda's Host.
Creating a token or approving a client does not sign in to Cloudflare, Hostinger or any
other outgoing MCP service. Clients that support MCP OAuth need only the address; see
[OAuth clients](#oauth-clients). Manual tokens keep working for clients without OAuth.

Incoming tokens retain their project, tool groups, access modes and expiry.
Select **MCP servers** to grant read access to the project's Hub. Register the
local `/mcp` endpoint (or `/mcp/byfuse` — and `host.mjs byfuse-mcp` over stdio — when connecting a client solely to the standalone **ByFuse** MCP Hub gateway without Bycoda workspace tools) with any compatible Streamable HTTP client. The grant
lets the client discover, describe, call and fuse read-only Hub tools, resources and prompts. Servers declared only in a repository configuration file (such as `.mcp.json`) require importing into bycoda Hub in Settings > MCP before external read-only tokens can run them. Hub writes use a
bycoda session and its owner approval rules. Existing tokens retain their scopes.
The older local `bycoda-control` adapter is a gateway client. Its provider entry
remains visible for the external Codex installation. The Host omits it from
startup and session Hub discovery to prevent the gateway from loading itself.

The Host checks expiry again after project validation before issuing a token, and rechecks
revocation and expiry before returning access. Invalid stored grants do not authorize
requests. Lists expose grant metadata only; a failed refresh keeps the last successful
list visible. The issued secret remains a one-time display, never a history field.

MCP operation errors can be dismissed using the close control beside the message. Dismissing an error does not retry the operation.

## Tool approvals

Hub tool calls follow the conversation's permission mode. The same rules apply whether
a session calls a server through the gateway, through a wired server or from an MCP App:

- **Full access** never asks, neither in bycoda nor in the provider.
- Tools the server marks read-only, and not destructive, run without asking in every
  mode. bycoda trusts that mark only for servers added in bycoda and servers declared
  only in your user-level provider files. A server declared in a project file such as
  `.mcp.json`, `.cursor/mcp.json` or `.codex/config.toml`, or in Claude Code's local
  project scope, asks even for its read-only tools. A tool first seen as a write keeps
  asking for the rest of the conversation, even if the server later marks it read-only.
- Tools you chose under **Read-only tools** count as read-only too.
  A read-only tool still receives its arguments, so it can send data to its server.
- **Auto** skips the prompt only where the provider's own reviewer saw the call, which
  means Claude Code in Auto. When Claude's reviewer wants a person, Claude asks you
  itself. Other providers in Auto, and tool calls an MCP App makes, ask like Supervised.
- **Supervised** and **Auto-accept edits** ask before every other tool.

The prompt shows the server, the tool and its arguments with secrets removed; a prompt
from a delegated conversation also names it. Approving allows that tool for the rest of
the conversation, until the Host restarts. You see one prompt per call: providers do not
ask again for a call bycoda gates. A call that needs approval fails when no bycoda
desktop can show the prompt.

## Providers and delegated conversations

Every provider can use the Hub's servers. Claude Code, Codex and OpenCode load them from
the Hub startup configuration. Cursor, Grok, Hermes, Antigravity and other ACP agents
receive each server the Hub hosts for the session through the Host `ext-mcp` proxy,
except a server the agent already loads from its own configuration. Pi and Oh My Pi have
no MCP connection: they reach Hub servers through the Host CLI when the session hint
lists it.

Delegated conversations receive Hub servers too, limited to the servers their parent's
running session loaded and to the crew allowlist. Advisors and chat-only subagents see
and call only trusted read-only tools. A delegated conversation cannot sign in or change
MCP connections, never runs MCP calls in a more permissive mode than its parent, and
does not reuse approvals you gave the parent.

## Sign-in requests from sessions

A session that needs an MCP connection signed in asks your devices instead of opening a
page itself. Every bycoda desktop connected to that Host shows **Sign in to** the server
with the host name the sign-in goes to, the project, the conversation and when the request
expires. When a repository or project file added the connection, the request also warns
you to sign in only if you trust that service. Phones that receive
approval notifications get a notification. The first device to choose **Sign in** takes
the request and it closes on the others. **Dismiss** declines it everywhere; the session
must then ask you before requesting it again.

- On the desktop, the provider's page opens in that computer's browser and the sign-in
  finishes there.
- On the phone, sign in on the page that opens, then copy the final address that starts
  with `http://127.0.0.1` (it does not load, which is expected) and paste it into bycoda.
- If nobody takes the request within about 20 seconds and you are using the bycoda
  desktop app on the Host computer, the page opens in that computer's browser instead.

The Host keeps the login for the session's project. Neither the session nor the
notification receives the address or a credential. A request stays open for five minutes.

## OAuth clients

MCP clients that support OAuth need only the Host's local `/mcp` address. The client
registers itself and its browser shows a six-character match code. The bycoda desktop shows
**An app asks to connect to bycoda**; choose **Review** to open **External MCP access**,
where the request appears under **Connection requests** with the name the client chose,
which bycoda cannot verify, and the address it returns to. Choose the project, the access
and how many days it lasts, type the match code and approve. You can answer on the phone
instead; the first answer counts. A request expires after two minutes, and three wrong
codes deny it. A client that returns to `http://127.0.0.1`, `http://[::1]` or
`http://localhost` may use any port there, since such clients pick a free port each time.

A client that has never been approved and sends an invalid sign-in request gets an error
page instead of being sent back to its address. Too many waiting requests or new clients
from other computers do not block requests from this computer; each side has its own
limits.

Approved clients appear in the token list as **OAuth client** with their project, access
and expiry. Choose **Revoke** to end a client's access. The client renews its short-lived
token on its own until the access you chose expires. For clients on other computers, see
[Remote MCP access](#remote-mcp-access).

## Remote MCP access

**Remote MCP access** in External MCP access lets MCP clients on other computers connect
through this computer's public tunnel. It is off by default. Turn it on, start a public
tunnel in Connections if none is running, and choose **Copy public MCP address** to give
the client its `https://…/mcp` address. Remote clients must sign in with OAuth and your
match-code approval; tokens created in Settings work only on this computer. Remote
clients have lower request limits. Turning the switch off refuses their next request.

## Memory limit

Each local server process the Hub runs may use up to 2 GiB of memory, counted across its
whole process tree, so a server started through `npx`, `uvx` or a Windows `cmd` launcher
is measured together with the processes it starts. Windows counts each process's private
memory and Linux its proportional share, so memory the processes share is counted once;
macOS counts each process's resident memory. A server that stays over the limit on
two consecutive checks is stopped: calls in progress fail with the reason, and the server
starts again on its next call. A single short spike does not stop it. The server's
details in Settings show **Stopped for using** the measured amount, the limit and the time.

## Interactive tool cards

Tools connected through the Hub can show interactive MCP App cards in chat on the
desktop and the phone when they provide a self-contained HTML view. A view can:

- call tools of its own server that are offered to apps. These calls follow
  [tool approvals](#tool-approvals). When one needs approval, bycoda asks outside the
  view and shows the call's arguments, with secrets hidden. Approving allows that tool
  for this card for the rest of the conversation; it does not let the model or another
  card call the tool without asking.
- read its own server's `ui://` resources.
- leave up to 16 KiB of context for the model. The next turn receives it marked as the
  app's data, not your words. A Host restart drops context no turn has used yet.
- open `http` and `https` links in your browser; on the desktop only right after you
  used the view.
- switch between inline and full screen. The view follows bycoda's theme and language.
- suggest a follow-up message. Selecting a user in a directory card, for example, can
  suggest one. Bycoda shows the server and the message before sending. Choose
  **Confirm** to send it in the same conversation or **Cancel** to dismiss it. Any
  message you were already drafting stays in the composer.

On the phone a card runs when the computer supports it; with an older computer it stays
a static preview. Tool approvals and message confirmations appear in a dialog.
