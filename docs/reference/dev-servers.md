# Development server tools

The **Development servers** tool lives with the project's terminal and conversation tools.
Discovery reads TCP listeners on the project's selected host; it does not scan a
guessed range of common development ports. Remote project requests never fall back
to the desktop's local machine.

The design references OpenChamber's [listener discovery implementation](https://github.com/openchamber/openchamber/tree/main/packages/web/server/lib/dev-servers)
and [preview workflow](https://github.com/openchamber/openchamber/blob/main/packages/docs/content/docs/preview.mdx).
bycoda adds birth identity checks, dedicated managed commands, and explicit process
control to its existing host browser and project action workflows.

## Discovery and association

Windows uses the listening socket table and process metadata. macOS uses `lsof`,
`ps`, and the system Perl native process helper for precise birth identity. If that
helper is unavailable, macOS listeners remain inspectable and process control is
disabled. Linux supports the socket table and `/proc`. Commands have
deadlines and output limits; concurrent metadata work and short-lived scan caches
are bounded. Scan failures are reported separately from successful empty scans.

Each process entry groups its listening addresses and ports. A process working
inside a registered project can be associated through its actual working directory.
Managed commands have a known project. Missing working directories or ambiguous
relationships remain explicitly uncertain; command text alone is not proof of a
project association. A process whose birth identity cannot be read remains
inspectable, but cannot be terminated safely.

## Running and controlling servers

Enable **Manage as development server** on a project action to start its command
as a dedicated host process using that host's existing shell profile. Existing
ordinary terminal actions keep their normal behavior. Managed commands expose
bounded captured logs and starting, running, stopping, stopped, and error states.
External processes do not provide historical output; the UI says when logs are
unavailable.

Stop first attempts graceful shutdown. A managed server, which bycoda started
itself, is then ended by force in the same call, with its whole process tree. On
Windows this is one helper run: it opens and verifies every member before signalling
any, keeps the handles open so no PID can be recycled, and reads the tree again for
children started meanwhile. A console process there has no graceful shutdown
facility, so only a process with a window gets the grace period.

For an external process, force termination remains a separate explicit action; the
reply names the exact next call. Processes are checked against their observed PID and
birth identity before each signal. A stale entry cannot authorize a signal to a
reused PID.

Process tree control includes only the selected process and its descendants.
It does not ascend into a terminal shell or signal a whole shared process group.
The details view shows descendant identities and affected listening ports before
tree termination. Managed launches use a dedicated shell so their descendants can
be stopped without closing a user's shared terminal.

Restart waits for the previous run to stop. Managed runs retain the original
command and working directory. For external processes, users explicitly define the
restart command and working directory; the host does not reconstruct shell syntax
from process metadata. A configured expected port produces a conflict with the
existing process before launching. The reply suggests a free port and a command in the
syntax of the shell that would run it; bycoda neither stops the owner nor changes the
port itself. When a started command reports a used port, the error names the port that
collided, the shell and the last output.

A start by an agent is different: the same call moves the command to a free port, up to
three times, and `note` says what ran. The process on the taken port is left alone. A
command that ignores `PORT` and names no port still ends in the conflict above. Repeating
the same start with `expectedPort` returns the running server. The Host records which
conversation started a server, so `headless.close {all:true,servers:true}` stops those and
no other. Restarting the owner's server does not make it the agent's.

On Windows a stop ends the whole process tree inside the Host's bundled native helper
(`windows_tree_termination.rs`). Every process is opened, checked against its recorded start
time and kept open until the end, so a reused PID is never ended, and a member that cannot be
verified refuses the stop. A Host without the helper uses a PowerShell script with the same
rules, whose two process queries take several seconds on a PC with many processes.

Git Bash leaves the server of `npm run dev` without a living parent process. The helper then
recognizes it by the hidden console that Windows created for the started shell, so it is listed
and stopped with its server. A program without that console, such as a browser the server opened,
or a process that detached itself, is left alone.

## Preview and external browser

Preview uses the existing shared host browser and its control lease. Thus remote
loopback URLs are loaded on the remote machine. The host's existing Playwright
setup requirement still applies. **Open in external browser on host** invokes the
OS browser on the owning host; it does not reinterpret a remote localhost URL on
the local desktop. A remote machine without a desktop browser reports the opener
error. Copy URL copies the address as seen from that host.

## Paired device links

The Host must be on and reachable. Paired devices can open local server links even
when the server was started outside the project. Sharing a public link is a separate
explicit action. Public phone connections still require the owner's opt-in.

The Host advertises dev.servers.tunnel.v2. The read-only devServers.linkTarget RPC
classifies an HTTP or HTTPS URL as external, blocked or local and probes local ports
for up to one second. A local interface address is used only when loopback has no
listener. Host HTTP, phone, desktop TLS and public ingress ports are excluded.
The devServers.tunnelAccess RPC returns the current setting. Device managers can
change it with devServers.setTunnelAccess. Access defaults to on, unreadable state
counts as off and disabling access closes active port tunnels immediately.

Both clients use /ws-tunnel with the bycoda.tunnel.v1 subprotocol. Port mode takes
port, tls, optional address and either a phone alias or a desktop local port. The
Host checks desktop HTTP requests individually and passes desktop TLS through.
The same checks apply to phones: a foreign Origin, referrer or cross-site request is
refused, and only a plain WebSocket handshake may leave per-request checking. Desktop
TLS has no such check, so an HTTPS server is as exposed to other browser tabs as it is
on its own computer.
For phones the Host terminates upstream TLS locally. Installed phones retain their
project and process verified v1 route. The Host Browser remains available as a fallback.

If the desktop port is busy, a page with that port hard-coded cannot reach the
remote server there. On phones, pages may lack a secure context on some platforms.

These are source-level contracts. Platform fixtures and host tests do not prove
an installed desktop, a remote OS, or a production host has accepted an update.
