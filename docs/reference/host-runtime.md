# Host runtime and WebSocket migration

## Host server module architecture

`host/server.ts` is the composition root for `createHostServer`. It builds the
Host services, wires their shared bindings, and exposes the resulting server;
implementation modules live in `host/server/`. `bindings.ts` defines the typed
`ServerBindings` contract. Runtime modules accept narrow `Pick<ServerBindings,
...>` dependency sets, so each module declares which services it uses.

The composition root uses lazy binding getters for values produced by later
runtime constructors. This preserves existing forward references and service
cycles while keeping construction order explicit. Keep those references lazy
when moving a dependency; eagerly reading a later runtime during initialization
can observe an uninitialized value.

Async factories publish lexical getter objects into `runtime-slot.ts` slots before
their first await. An initialized local becomes available during its readiness
wait, while a later local retains its original initialization boundary. Do not
defer publication until all readiness promises resolve. Mutable heartbeat, closing
and observation state keeps lexical setters.

Runtime modules group session views, queues and leases; workspaces and projects;
conversation and management tools; assistant, social and mobile services;
devices, development, Git and voice; subscriptions and WebSocket setup; and
registry/HTTP composition. `registry.ts` maps typed Host methods to domain and
service operations. `http.ts` owns HTTP/RPC transport admission, request-scoped
authorization and response handling. Method-family dispatch should receive
typed dependencies, while transport authentication and authorization stay at
the request boundary. `lifecycle.ts` owns startup readiness and idempotent
resource shutdown; preserve cleanup ordering, in-flight request settlement and
late-start guards.

The refactor does not change wire methods, authorization ownership, HTTP/WS
route precedence, or shutdown semantics. Focused coverage remains in
`host/server.test.ts`, `host/server-websocket.test.ts`, and the owning domain
family tests.

## Execution and ownership

The current Host input path uses one shared in-process issuer across Engine and
the actual backend. Private operation handles cannot be restored from JSON IDs.
Normal writes and original cleanup have separate admission; both retain the true
accepted I/O lifetime. OpenCode HTTP views bind observed origin/session targets,
and auxiliary launch directories come from trusted backend creation/resolution.
This source work does not promote a default or complete raw/SSE/admin, Native
invocation, crash/recovery or installed acceptance.

bycoda attaches execution to the selected project's machine. A conversation is
identified by `(environmentId, sessionId)`. Opening it on another computer or a
phone does not move its provider process, workspace or history authority.

RPC/ACP/Pi views share their original multiplexer and pending IDs. Registry
captures operation identity before deferral, records each actual construction as
it is selected and takes immutable source snapshots for cleanup. Queued steer
cannot inherit a failed predecessor, reach a replacement adapter or dispatch
after reentrant Stop. Manual compact/edit retain explicit account/app/lead
context. Local provider high-water guards are source matching rather than Host
run attestation. Native CLI/MCP invocation/final effect gates, unattributed/raw
messages, Host per-run writers, crash recovery and complete cohorts remain OPEN;
this layer is not migration qualification.

Native application access belongs to the original source-issued control turn and
the actual window issuer. Closing that window revokes its grants; revocation is
independent of physical process cleanup. A completed old turn can be finished
again without finishing the replacement. Fresh process construction accepts only
its captured control receipt, matching logical session, canonical directory and
original issuer. Later per-operation writes use the separate strict binding above;
process-birth authority alone does not authorize a new warm operation.

Original process cleanup records outlive current session routes. A targeted
cleanup can join the retained old process after its route closes without touching
a replacement. Missing records and uncertain cleanup remain errors. Admission
reserves bounded record capacity before stopping an existing process.

A settled warm provider keeps its original turn receipt until its exact
retirement. Host retirement work outlives an observer that stops waiting: the Host
joins it and, after it confirms retirement and resource release, rechecks
authority and wakes the queue. No desktop lease or transfer exists any more, so a
retirement never grants anything to a desktop and a refused or uncertain one
retains unsent input instead of starting a second provider.
The provider retirement ledger retains captured handles and failed cleanup after
provider Live-map removal. Host activity release callbacks belong to the original
provider cohort, including optional title/branch work. Shutdown joins accepted
callbacks and reports their failures. Passive observation of a warm original does
not stop the next process. Repeated registry cancellation preserves its original
failed result; a session-name retry cannot establish new cleanup authority.

## Source implementation

The standalone provider guardian lives in `packages/provider-process-guardian`.
It shares Native's Windows job owner and has no GUI, Store or Tauri startup.
The Host's `provider-guardian.ts` adapter separates private control frames from
the provider's stdin/stdout/stderr. The original control channel and guardian,
parent and actual-provider construction identities bind each command. Provider
output cannot issue a terminal receipt. Async startup preparation has a final
synchronous check of its original Host attempt immediately before dispatch.

A Windows private terminal receipt follows actual leader wait, job drain and
joined accepted writer/output work. Natural leader exit also retires the retained
job so a pipe-holding descendant cannot strand the join. The ordinary failed
result of a completed stdin write remains a failed write; independent physical
retirement can still succeed. Missing birth coverage, process/job API failures,
lost IO work or a missing private receipt cannot prove retirement. Host lifecycle
retains an unknown original after route removal and refuses its replacement.
Other session owners are independent. This is not provider protocol ACK or a
complete all-provider/alias/activity authority cut.

The explicit `pnpm host:guardian:build --target win32-x64 --target-dir <cache>`
creates a hashed fixed local bundle under `build/host-guardian/<target>/`.
`host/package.mjs --provider-guardian` requires that matching bundle; an existing
valid default bundle is also included. The executable and bounded manifest are
checked before spawn without accepting a path from HTTP or looking in PATH.
Ordinary JavaScript builds do not build Rust. Missing optional bundles retain
the legacy JS guard and its limited evidence; invalid declared bundles refuse.

On Windows the JS guard reports its provider's exit over private IPC so the Host
can close the watchdog pipe. Completion still waits for the guard to close and
drain its output. This lets short provider jobs such as browser sign-in finish
while the Host remains open.
The selected packaged guardian currently supports Windows. The Unix runtime
reports unsupported descendant retirement and is not enabled as a stronger Host
contract. Surviving recovery after guardian loss, six-target release packaging
and installed application acceptance remain separate work.

Provider process startup returns the original backend's strict construction
receipt. Targeted stdin and kill compare that construction before selecting a
physical child. Clients create one handle before startup and retain it through
pending writes, replies and cleanup. A delayed operation for an old process
cannot be redirected to a replacement with the same conversation key. Native's
construction is its actual output stream epoch; the registry epoch and PID are
not substitutes. Old clients without a receipt must update before these actions.

Process output invalidation uses the same original construction. A missing
identity after an invoked start retains uncertainty even if output arrives later.
Explicit administrative shutdown and HTTP/SSE routes have separate semantics.
These checks do not prove provider consumption or complete OS descendant
termination. Unknown Native orphans and
logical retirement without a complete owner-bound cohort remain held rather than
being reported as successfully cleaned up.

Low-level stdin work retains its actual Node callback or Native writer thread.
A deadline requests a stop on the original owner; bounded callers can stop
waiting independently. Host replacement and shutdown also drain originals that
have already left the current route map. Exit codes and escalation timers do
not complete a missing callback or child-close observation.

Native command results and retirement evidence are separate. Valid stdout and
the original exit status remain available when descendant coverage is unknown.
Strict helper/mutation completion, Host activity and Native spawn reservation
release still require the original retirement evidence. Individual successful
stdin byte-I/O settlement is independent of process retirement. Actual Windows
capture or termination API failures remain errors, even after later queries
succeed; missing birth coverage cannot certify the whole tree.

Committed send/compact dispatch reacquires the database and session operation
owners, verifies the same accepted run and authority, and seeds provider state
from the current stored revision before releasing either owner. A delayed title
update cannot be overwritten by the older command snapshot at provider onset.

Reminders are rows in `host.db` (`host/reminders/`). A due-reminder tick that is
closed leaves due rows untouched and returns to the same loop; failed
reads/notifications cannot certify idle or replay a committed fired row. The
three SSH group configuration writers and Control's save/private scratch
commands keep their original permissions, lock order and atomic updates.

Notes image jobs create a fresh file, bound the actual opened-source stream and
sync its bytes before granting access. A failed copy/sync/grant returns its
original error without publishing a path or deleting an uncertain replacement.
These file-byte checks do not establish namespace/power-loss or Notes-row/image
graph durability.

SSH runbook scalar writes and durable status recovery keep their actual-caller
boundary: start captures its original admission before review/proxy consumption,
accepted background workers retain it through final persistence, and cached
status and cancellation control accepted work without requesting a new write
grant. Durable lookup errors propagate before credentials are consumed; missing
rows and uncertain recovery are distinct.

The Host's note, draft and reminder writers share its serial database queue. A
lost public reply does not release ownership or authorize a resend.

The migration separates neutral contracts (`src/shared/model/host-contracts/`),
client policy (`src/shared/lib/host-runtime/`), domain services (`host/domains/`),
transport adapters (`host/transport/`) and native credentials/OS integration.
The current source includes environment, project/directory, session, queue, file,
pipe-terminal, Notes and nine explicit Git services plus command admission shared
by HTTP and WS. Other domain methods retain explicit
HTTP compatibility paths while their extraction and qualification continue.

The 20 internal Native workspace operations use a shared Host domain for turns,
activities, rewind and cleanup. Owner-bound ports close over the
actual issued workspace authorization; RPC fields cannot supply it. Platform hash,
base64, fatal UTF8 decoding and timer adapters remain outside the domain.

Native consumers use a process-lifetime workspace channel and guarded projection.
The recovery reader retains its narrower three-method scope. Local SQL consumes
actual replies only through a commit fence covering all relevant nested replies:
saved route, Native caller lifecycle, resource and bulk grant. Network waits remain
outside this fence. Generic window/mobile ingress denies native.* operations.
Development preview uses the paired WebSocket route at /ws-tunnel. The Host advertises
dev.servers.tunnel.v1 for installed phones and dev.servers.tunnel.v2 for port links.
The saved route, paired credential, device proof and public phone access policy apply
to both. Port mode accepts only loopback or a current local interface and excludes
the Host's own listeners. See [development servers](dev-servers.md#paired-device-links).

Response and bulk leases survive through the original browser socket write; short
admission releases global locks before IO. Retirement stops new admissions, while
already admitted bounded writes may settle on their original stream. Old-Host
HTTP compatibility is selected before dispatch and shares the original deadline;
a consuming read is never replayed after an interrupted WS result.

Model discovery and 16 Native helper operations now share owner-bound Host domain
services and canonical WS contracts (203 total methods, including private delivery
epoch operations). Helper RPCs use the finite
private `native.services.*` scope; scoped tools and social peer grants cannot mint
that owner. Terminal senders, desktop relay jobs, UI authorization and provider
grant renewal retain their original issuer. Social grants retain the returned
authority endpoint/environment, which may differ from the local issuer. Provider
tool forwarding keeps its scoped bearer/MCP protocol and does not become a paired
device call. Its bounded response admission is serialized with issuer/route
revocation, retaining the original principal through child socket settlement.

Five private service-upload methods carry large desktop finish/format requests.
They verify exact original JSON bytes, hash and target, and dispatch only those
two existing owners. The client uses one original upload identity and deadline;
ambiguous commits are not automatically replayed. Staging itself is in-process;
original delivery is tracked separately in the actual managed Native Store.

Nine existing public `devices.*` operations share a captured owner service over
HTTP and WS. Keeping their existing names also migrates the actual desktop panel
and mobile transport; no alias widens a scoped credential into an owner port.
Device queues and each subsequent Host-admitted OS command recheck their original
authority. An admitted third-party command may settle after waiter loss; later
Host commands stop on revocation. Fresh frame cache publication occurs only after
the final authority gate inside the original device lane.

Preview jobs retain immutable input, actual principal/environment/owner namespace
and original deadline. Inline disclosure and every bulk chunk recheck both current
and original authority. Evicted snapshots and active chunk/body admissions stay
charged until actual IO settlement. Native relays also retain both original
desktop issuer and paired target through UI waiting and final result forwarding.
Their original grant deadline survives decoding independently of the RPC wait
budget. Expired/retired results are withheld; only an unknown-outcome error may
return to the still-live original issuer. Desktop route changes preserve that
uncertainty and the separate preview operation identity, without stale frames or
automatic repeated input. Native raw recovery/workspace/helper methods remain
inaccessible through generic ingress.

Device setup/stop and the three existing mobile-preview operations also share
this owner domain. Their finite method lists stay separate from the exact nine
Native Host-tool operations. Setup retains explicit agent-control consent and
pinned installs; authority checks reach stage writes and cache promotion, with
rollback limited to the exact invocation's preserved cache. Stop keeps
unconfirmed owned resources tracked for disposal, whose cleanup remains owned by
the process. Mobile preview keeps its original token/project namespace and cwd
continuity; it does not require a live Desktop snapshot to execute on a headless
Host. Project registration is not proof of Desktop UI visibility; complete
Host-owned project/privacy provenance remains separate work.

Terminal and device-preview receipts use a ten-minute monotonic retirement
window only after their own settlement proof. Before deleting an exact receipt,
the Host records its authority/request key in a fixed-size, process-lifetime
fence. Fence matches refuse execution (including possible false positives);
saturation refuses new resource admission. This is not durable cross-restart
idempotency. Live, pending and unknown effects never expire to make room.
Terminal history is bounded separately from live capacity, and physical close
plus successful activity-lease release proves terminal retirement. Device
previews settle on a confirmed ready result or read-only preflight failure;
failures after setup begins remain uncertain. Receipt expiry does not tear down
device resources. Original authorization is retained for replay and checked
again after delayed authorization before screenshot disclosure.

Conversation browser previews apply the same receipt fence to verified results,
read-only status/frame failures and confirmed claim denials. Requested panel
presentation settles once the desktop answered, also when it refused or shows no
browser panel, or when the relay refused before delivery (offline or busy).
A timeout or lost desktop is unknown. Unknown claim/navigation/presentation
outcomes retain admission slots, including after token revocation; revocation
cannot erase evidence and authorize a retry. Natural token expiry cannot supply a
result through a newer authorization callback. Ten-minute receipt retirement is
lazy on later requests and never closes the user's browser page.

Text workspace retirement follows the issuing run, all accepted grant-wide
preparations and every observed physical child completion. Finishing a run alone
does not revoke its live child access. Proven retirement revokes the grant;
cleanup moves only its exact owned temporary directory to a unique same-root
candidate and rechecks identity before removal. Failed or uncertain cleanup keeps
the candidate and capacity slot for retry. Node pathname operations still cannot
exclude every uncooperative same-user path or child-entry swap.

HTTP and WS preserve known pre-admission rejection versus an admitted device
operation whose outcome cannot be confirmed. The HTTP compatibility path reads a
bounded rejection envelope before classifying device401 responses, preserves
explicit unknown delivery and never retries capture as a read. Incomplete or
oversized effect responses are uncertain. The Native typed IPC path also
preserves known envelope identities and uncertainty if its final saved-route
check fails after receiving an accepted reply. No command receipt is invented.
Scoped tool adapters, other auxiliary domains, exhaustive original-input coverage and
installed cross-device acceptance remain separate work.

The finite desktop finish/formatter client
journal complete first request bytes in their managed SessionStore, including
requests small enough to send inline. A private original identity binds method,
selected route and exact bytes/hash. The original finish job determines
semantic identity; independent format invocations
remain independent even with identical input. A restored or possibly dispatched
original can query status only. Neither an absent receipt nor a lost connection
authorizes resubmitting its effect.

Private delivery methods use `native.services.delivery.v1`. The Host records
critical intent before effects. Status performs no writes or clock changes.
Native records and ACKs the exact result using FULL transactions under
original/current response gates.

Large requests stage the unchanged original params up to16MiB. Service outcomes
above the inline threshold use bounded result.read chunks, preserving the32MiB
result limit, exact hash/length and all original resource/revocation guards.
Finish receipts prove handler-result recording, not final requester consumption;
formatting is never rerun solely because its response was lost. Host receipt
payload retirement now has the separate finite ACK lifecycle below; exhaustive
writer/input coverage remains open.
Filesystem temp-file sync/rename does not prove parent-directory power-loss
durability. Process-restart fixtures do not qualify installed/default authority.

Once Native guarded consumption and its local FULL ACK commit, a metadata-only
outbox can send `native.services.delivery.ack`.
Separate `.delivery.ack.v1` capabilities preserve older delivery catalogs. The
Host compares the immutable original and canonical consumed-result digest, then
critically retires result/proof bytes and their capacity reservation. It retains
the original/digest tombstone: a duplicate apply or ACK never repeats the effect.
Lost ACKs and failed local completion markers retry only this idempotent cleanup.
An unknown service original cannot be retired. Retired status carries no
payload and changes no source freshness or execution owner.

New formatting reserves 4 MiB before invoking its handler, matching the enforced
serialized formatter output bound. `native.services.workspace.format.bounded.v1`
advertises that bound; Native keeps the original 32 MiB allowance for older Hosts
and retained legacy originals. The Host format pool remains 64 MiB globally and
32 MiB per principal; tiny fixed finish outcomes use their bounded metadata
row allowance instead. Native admission separates bounded formatting, legacy
formatting and control reservations: 64 MiB, 128 MiB and 128 MiB respectively,
including retained request bytes. Each lane admits at most 256 active result owners;
the existing 65,536 total-row bound remains shared. These are reservation ceilings,
not allocations of that much physical memory. A proven unavailable result no
longer occupies an active result slot; its original request bytes and total-row
slot remain charged. Unknown originals without that proof still occupy active
slots. Exhaustion rejects before the effect.
Consumed digests are stored separately from raw chunk hashes, so ACK does not
materialize a retained 32 MiB result. Immediate Native cleanup has a 250 ms budget and
cannot turn successful consumption into an error. Its receipt proves guarded Rust
handoff, not receipt or application by JavaScript. Epoch compaction below extends
that lifecycle; unknown-outcome resolution and target-platform power-loss
acceptance remain separate full26 work.

A format status may carry `resultUnavailable: true` only for an exact retained
unknown original whose Host result reservation has been durably released and
whose result cannot subsequently be recorded. Native verifies that original and
the qualified Host under its response guards, then records an irreversible local
result fence. Only the reserved result bytes are released; request bytes and
unknown/no-replay identity remain held. This is not proof of successful or failed
formatter execution, physical process retirement or permission to replay it.

Recovery may discard a verified recorded formatter result only after its original
live caller and unconsumed reply have relinquished ownership. Discard uses guarded
local acknowledgement and the existing remote cleanup outbox; it never applies
the old text to a current editor. An active caller's result remains protected.

The delivery journal also owns the single admitted effect continuation. If that
handler or result-record await exits with failure, only its captured admission
winner can release the now-unneeded result reservation. The exact original and
planned proof stay retained, and status remains unknown unless an actual
recorded result proves otherwise. A zero reservation
fences every later result write for that unknown original. Failure bookkeeping
cannot overwrite a committed recorded/retired result after a lost COMMIT reply.
After authorization loss it uses only the existing process-owned recovery
bookkeeping path; result disclosure and ordinary effects remain denied.

An active handler, duplicate, lost admission ACK or process-crashed original has
no observed winner-continuation exit and keeps its reservation. This does not
resolve whether the external work happened. Metadata is not age-pruned: the
legacy UUID originals remain retained. New complete catalogs support the v2
epoch and semantic-origin fences below; unknown originals still cannot be
compacted or treated as failed.

### Host-issued delivery epochs and semantic retirement

Four finite private methods (`native.delivery.epochs.open`, `.status`, `.compact`
and `.close`) require `native.delivery.epochs.v2`. The authenticated Host issues
the owner UUID and global generation. Native persists its deterministic
Store/profile/route opening intent and allocates ordered originals as
`nd2:<owner UUIDv4>:<generation>:<sequence>` in FULL transactions. Structural wire
schemas are losslessly generated for both clients; owners separately validate
counter relationships, exact identity, authority and current route.

First open establishes an irreversible minimum-v2 floor for that principal.
Fresh legacy journal inserts and deliveryless finish and format effects
then fail before execution. Existing legacy status/results/ACKs remain readable.
Only the actual successful v2 admission's private, live execution context passes
the helper effect gates. A saved receipt or asynchronous callback after that
context exits cannot obtain this authority.

Compaction covers at most32 contiguous sequences across all three helper kinds.
Every position must be genuinely retired with matching consumed metadata; missing,
unknown and merely recorded positions stop the prefix. Host advances its permanent
floor and deletes those receipts in one FULL transaction. Status/apply below the
floor returns explicit `fenced`, without a result or fabricated consumption.
Global counters commit to complete retained header/witness coverage; missing
initialized rows cannot mint another epoch from a repeated open intent. Closed
streams are terminal and do not automatically rotate or close another peer.

Native independently requires local acknowledged originals and matching remote
ACK sidecars. Before deleting originals it commits exact semantic retirement
markers and its own floor in the same FULL transaction, under actual saved-route
and response gates. A Host floor alone never proves Native consumption. Markers
block old semantic identities before another UUID or sequence allocation; SQL
guards also reject older writers and replacements. Marker storage is separately
bounded to1m rows/128MiB weighted bytes, with no eviction. Exhaustion preserves
original rows and holds cleanup. Host header limits are65,536 globally/4096 per
principal; Native route intents are limited to1024.

This does not fence an older Host binary that performs bare external effects
without these gates, or prove arbitrary coherent two-store restoration. Retained
marker scans and FULL writer-lock scaling require target workload acceptance.
Qualification, history migration and default promotion remain disabled pending
the remaining full26 requirements.

This computer's Host is the single owner of every local conversation. The
desktop app has no session database: `bycoda.db` and its Rust store were
removed, and the desktop is a Host client. Ownership of a local session is
derived, not stored: the project decides it, and an in-memory index of Host
session summaries (`src/features/connections/model/localHost.ts`) answers
lists, counts and revisions. A new session is created on the Host with the
desktop's id by its first send (the durable create-and-first-turn command).
The project's real local cwd and selected worktree remain separate from
`(environmentId, sessionId)` ownership. Every provider turn runs on the Host;
the renderer persists no transcript. Closing or aborting a waiter does not
stop accepted Host work.

Notes, composer and editor drafts, reminders, automations, usage records and
search also live in `host.db`. The old desktop database is copied into `host.db`
once by a read-only importer with a durable receipt; see the
[single owner and desktop import contract](../../.agents/skills/feature-host-runtime/references/desktop-import.md)
and its recorded decision.

Host sessions obtain models and optional Codex/Claude account choices from their
Host. Owner-only `models.list.accounts` contains bounded safe IDs/labels, never
Native desktop account IDs or credential contents. Until a Host reports a
provider's accounts, the account is unknown rather than missing; only a Host
list that lacks the selected account marks it unavailable, and the Host validates
on send. Clients may receive these lists through the `models` stream when
advertised, with polling as fallback. Canonical configure accepts
an omitted account to preserve it, null to clear it, or a validated Host account
ID. Changing accounts clears the old provider thread and preserves transcript
handoff. Scoped Conversation Tools do not receive the account catalog.

`/ws` uses the `bycoda.rpc.v2` subprotocol and an authenticated paired-device
Authorization header. Browser Origins are rejected. `connection.hello` verifies
the expected environment and advertises only actually routed capabilities.
The composition exposes session reads, command dispatch/status, logical
subscriptions, queues, files, project terminals, Notes and explicit Git operations.
Each method requires both an advertised route
and its explicit capability family; schemas alone never enable a route.

Interactive project terminals (`terminals.create` without `command`) run the
default or chosen shell in a real PTY owned by the Host service
(`@lydell/node-pty`, ConPTY on Windows), with `TERM=xterm-256color` and the
client's initial `cols`/`rows`. `terminals.write` delivers raw keystrokes (LF is
sent as Enter), `terminals.resize` changes the PTY size, and
`terminals.interrupt` sends Ctrl-C to the foreground program without ending the
shell. `terminals.close` ends the shell's process tree. Output keeps the bounded
cursor buffer read by `terminals.read`. Host packages ship the binding for each
target (`scripts/build/host-pty.mjs`, verified against the lockfile).

`transport.ws.terminals.command.v1` adds one-shot `terminals.create` commands.
`command` carries at most 10,000 source characters; `shellKind` selects `powershell`,
or `posix` from installed profiles. An explicit incompatible `profileId` is
rejected. Creation receipts include source and shell kind, so retries never run
changed code. The owned shell runs source as a command argument; `terminals.read`
reports exit only after the guardian exits and captured output drains. Clients
must require this capability before offering command execution on an older Host.

Live streams send a complete baseline followed by revision-bound deltas. A
consumer acknowledges only after its guarded application commit. Gaps, invalid
bases or bounded replay exhaustion request a fresh baseline. Reopening a logical
stream does not start another physical connection or stop provider work.
Committed deletion invalidates replay, pending snapshots and bulk handles; clients
must fence in-flight application before handling a stream's closing notification.

Authority commits request a new baseline even when transcript revision stays the
same. Project resnapshot and session deletion retire retained collection copies.
Desktop/mobile resync controls bypass an obsolete bulk/application wait; old work
keeps its resource reservation until it actually settles and cannot apply or ACK.

Large payloads use authenticated, environment/principal/resource-scoped bulk
descriptors with SHA256, expiry and bounded chunks. A snapshot is at most 32 MiB;
unsupported larger histories require an explicit alternate/rescue path rather
than truncation. Clients validate bytes before domain parsing and cursor ACK.
A chunk of 1 KiB or more is sent gzip-encoded when the client accepts it and it gets
smaller; offsets, sizes and SHA256 always describe the unencoded bytes.

Requests, authentication jobs, sockets, service work and outbound buffers are
bounded. Ordinary reads and control operations have separate admission capacity.
Actual backend work stays charged until settlement, including I/O that ignores
cancellation. A command response deadline or client detach loses only the wait:
accepted work retains its command ID, is reconciled through its receipt, and is
never automatically replayed with a new identity.

Authentication and heartbeat work have their own bounded admission lanes. A
positive authentication rejection blocks the connection; temporary storage or
admission failures retain retryable unavailable/overload outcomes. Renderer
controls use eight physical slots and a FIFO of at most 64 waiters, independent
of ordinary reads. One monotonic response deadline covers startup, queue wait,
request and bulk decoding. Local cancellation releases a wait, not the physical
control slot. The native reconnect queue retains only never-sent requests with
their original deadline, owner and resource scope; dispatched mutations are
never queued for replay.

On a Host socket, subscription open, ack and close have their own lane
(`maxSubscriptionControlsPerSocket` slots, then a FIFO of at most
`maxQueuedSubscriptionControlsPerSocket`), separate from probe, cancel and the
other controls (`maxControlRequestsPerSocket`). A burst after reconnect queues
instead of failing; only a full queue, or a wait past the method's admission
time, answers a retryable overload with delivery `not-sent`. The request deadline
runs from ingress and a cancel or socket close releases a queued place at once.
Overlapping authorization checks are allowed, but effects apply in arrival order,
so a close never overtakes the open or ack before it.

Native reconnect resumes retained subscriptions only from proven application
commits, exact live page issuers, logical targets and resource scopes. A complete
membership cut from the retired connection permits shared streams to resume from
their minimum committed cursor. Returning members never receive replay they
already committed. Absent members retain bounded replay/backpressure state for
at most ten seconds, without event disclosure or physical request slots. Missing
proof, changed membership, replacement pages, gaps, invalid epochs or expired
rejoin waits require a fresh baseline. Renderer cursor input alone never proves
application or authorizes an ACK.

File mutations retain the existing workspace confinement, serialized content CAS
and editor activity owner. They recheck the authenticated grant inside the actual
filesystem mutation queue. Files and queue operations without durable command
receipts are never automatically retried; reconcile their current state first.

## Desktop and mobile adapters

The Rust broker owns saved device credentials, verified TLS/SSH routes, physical
connections, reconnects and generated wire-schema validation. Tauri exposes
scoped attach/request/cancel/bulk/detach operations and generation-tagged events.
The shared runtime owns logical demand and guarded application; it creates no
renderer socket or bearer. Legacy calls select compatibility before sending when
the Host capability or canonical parameters are unsupported. A sent or uncertain
command never falls back to a second transport.

The three Native-profile recovery queries use a separate Native-lifetime broker
pool over the same WebSocket broker and wire policy. Only the actual saved local
profile's loopback route can enter that pool; generic window and mobile callers
remain denied. Window detach cannot retire Native recovery work. Saved-route and
reply guards, including bulk reservations, remain held through recovery decoding
and final projection checks. Discovery and unsupported old-Host capabilities may
select HTTP before dispatch. A dispatched WebSocket failure never replays on HTTP;
the HTTP compatibility reply receives the same saved-route projection guard.

Mobile has a separate repository and local Expo Android/iOS module. New WSS
traffic uses native credential handles, a paired CA's DER-SPKI pin, normal
hostname/expiry validation and a single TypeScript reconnect supervisor. Mobile
LAN enablement starts a restricted TLS ingress forwarding only WS and bulk to
the authenticated loopback Host. The existing encrypted-LAN/HTTPS discovery
path supplies authenticated public CA bootstrap metadata; its legacy JavaScript
credential handling remains an explicit compatibility exception. Native module
source and autolinking discovery do not establish a successful native build.

Mobile activity streams currently cover the first 32 mounted project demands;
additional groups and unmigrated domains use bounded HTTP compatibility. Web
browser tickets, CA rotation and full native lifecycle acceptance remain open.

Mobile's actual session list/page/sync and command dispatch/status calls share the
common execution client. Its wire snapshot adapter supports React Native without
a global structuredClone, and detaching an admitted waiter preserves its receipt
identity. Both TS policy and raw Android/Swift socket sends reject private Native
desktop and raw development-gateway operations. Generated root android/ios outputs
stay ignored while maintained
socket-module source remains visible. Native compilation/physical acceptance is
still required; source discovery and TypeScript checks are insufficient.

## Durability and authority

Stop, approval and question-answer requests run on the Host like every other
command: the Host records a durable receipt bound to the original principal,
command payload, session and turn, and the desktop is one client of it. The
desktop receives no offered commands and acknowledges no pages.

Orchestrated stops capture the run incarnation, active dispatch IDs and original
lead/worker stop handles before awaiting persistence. Revalidation after each
asynchronous boundary prevents a replacement run from receiving the old stop.
Native control grant capture and disable compare the original grant generation
and exact window issuer atomically; completion cannot revoke a newer grant.

Critical Host transactions select SQLite FULL durability before BEGIN; routine
stream checkpoints use their own policy. A persistence fault blocks new durable
admission until explicit validated recovery. Provider effects recheck admission.
Committed-change notifications never publish rolled-back writes.

`environment.persistence.status` reports sanitized storage admission state;
`environment.persistence.recover` performs an explicit, single-flight integrity
and write probe for recoverable faults. Neither endpoint guesses that failed
storage is healthy. Verified live Stop can reach the running provider during a
write fault; a missing durable receipt is reported as unknown delivery.

The desktop keeps no authority journal, native store, writer inventory or
checkpoint preparation, so there is no staged two-store migration, coherent
Native+Host restore or native decision acknowledgement. The Host is the single
owner; the old desktop database is imported once and read-only ([single owner and
desktop import](../../.agents/skills/feature-host-runtime/references/desktop-import.md)).
The Host-side `host/storage/authority-journal.ts`, `host/native-authority/` and
`host/native-delivery/` modules remain in the tree without a desktop peer.

The Rust broker grants bulk access only from a validated Host descriptor bound to
the native window, physical generation, logical demand and resource. Closed/resync,
window removal and route changes retire matching grants, including unary results
in other windows. Native IPC checks saved credentials and disclosure again after
download; an already-admitted mutation remains an uncertain outcome if redacted.

### Database retention and maintenance

The serving Host (`HostStore.startMaintenance()`, started by `serve`) runs one
bounded pass 10 minutes after start and then hourly, off the request path
(`host/storage/host-db-maintenance.ts`; duration metric `storage.maintenance`):

- Legacy `native_buffer_*` tables are dropped in batches (see "Native buffer cleanup").
- Replay events are capped at 256 MiB in total on top of the per-session 4 MiB.
  The oldest revisions of the largest sessions go first, and every session keeps
  its newest 50.
- After a pass that deleted rows, `PRAGMA wal_checkpoint(TRUNCATE)` runs, and so
  does `PRAGMA incremental_vacuum` (about 64 MB per pass) when the database uses
  `auto_vacuum=INCREMENTAL`.

Freed pages are reused by later writes, so small deletions do not shrink the
file. When more than 25% of the pages are free, the pass truncates the WAL and
runs `VACUUM` (`host/storage/host-db-compaction.ts`), only while no session or
shell is running, the Host has been up for 10 minutes and the last `VACUUM` is at
least a day old (`hostDbCompactedAt` metadata row). The same `VACUUM` switches
the file to `auto_vacuum=INCREMENTAL`, so later deletions are released by the
bounded step above and the rewrite stays rare. A second WAL truncation then
shrinks the file, and one log line reports the sizes. The pass result reports
`vacuum`. If the idle condition never holds the file stays as is.

### Superseded command output compaction

Hosts before 0.7.46 logged one `tool.updated` event per output chunk. The rule
(`host/storage/event-compaction.ts`, stored data only; the live path keeps
`isSupersededToolUpdate`): a stored update is a candidate when the next event of
the same call is a `tool.updated` in the same run of contiguous batch rows that
replaces everything it set: readable output, a status when it set one, and an
equal value (by value, `preview` included) of every other field. Other calls'
events, `context` and starts may lie between. Kept: finishing updates, file
changes, an update whose successor has no output or sets no status, the update
that creates its call's block, and updates followed by another event of the call,
an approval or question without a call id, a non-batch row or a revision gap.
Candidates are removed only when replaying the session's whole log with and
without them ends in the same session (`sameReplay`: block ids, references to
them and clock readings compared by position or presence); otherwise the session
stays untouched. Rows are rewritten, never deleted, so revisions and
`events.read` cursors stay valid, and every write checks the row is unchanged.

**Background run.** `HostStore.startMaintenance()` also starts
`host/storage/event-compaction-task.ts`: first run 5 minutes after start, then it
works only while no turn runs anywhere and no session state waits to be written.
It checks this before every step, pauses at once when a turn starts and looks
again a minute later. Sessions run one at a time; a session with a running turn
or shell, fenced authority, a failed replay check or a failed write is skipped
and retried on a later Host start, up to 3 starts. Every database step is one
store scope of bounded work (reads of 32 rows, writes of at most 50 rows and
256 KiB, a separate WAL checkpoint step before a row over 512 KiB), with a yield
to the event loop between steps and planning sliced at 8 ms. Duration metric
`storage.eventCompaction`. Progress lives in the `eventCompaction.v1` metadata
row: the scan cursor, the start count, sessions to retry and, once everything is
done, `completedAt`, after which the database is never scanned again. A damaged
row starts over; every step is idempotent.

After compaction the task returns space with `PRAGMA incremental_vacuum` in
steps of 16 to 512 pages, adapted to stay near 25 ms, each followed by a passive
WAL checkpoint step, until at most 256 free pages remain, then truncates the WAL.
Never a full `VACUUM`. A file without `auto_vacuum=INCREMENTAL` keeps its free
pages for reuse. Each run logs one line: sessions, events and bytes removed,
skips, vacuum pages and file size, duration, and the longest step with its kind.

On a copy of a 710 MB owner database (906 sessions) one run removed 225,133
events (150 MB of 295 MB event bytes) in 25 s, with the longest step at 41 ms,
and the file shrank to 570 MB. What stays of `tool.updated` (111 MB) is the final
output of each call (104 MB) and the last output before a finishing update
without output (6 MB).

The manual path shares the code, with the Host stopped:

```
node host.mjs compact-events --data-dir <directory>          # report only
node host.mjs compact-events --data-dir <directory> --apply  # rewrite
```

The command takes the Host owner lease, so it refuses to run beside a Host, and
it can be repeated after an interruption. It does not vacuum; the next Host start
does.

### Native buffer cleanup

The Host stores no desktop editor buffers. A one-time cleanup drops the old
`native_buffer_*` tables in batches of 20,000 rows during hourly maintenance,
yielding between batches and stopping after 200 batches or 2 minutes; the next
pass continues. It then removes `managed-workspaces/native-activity/buffers`,
`buffer-history` and `native-buffer-store.git` under the Host data directory.

## Contracts and qualification

The shared HTTP/WS domain set now also includes Tasks, Epics, DevServers,
Sprints, Automations, Stewards and Crews. Their finite method DTOs retain the existing service
owners, workspace/activity authorization and durable receipts. A request-scoped
capability retains the original paired principal through awaited work; it is not
a renderer-provided authorization flag. Task deletion uses a persisted-row CAS
after external workspace cleanup so concurrent edits are not silently deleted.
Sprint receipts compare JSON object content without changing persisted receipt
bytes. Automation compensation retains confirmed send IDs and retries only
cleanup of its own acquired activity.

The 20 Crew operations share one paired-owner service. Conversation tools keep
their separately bound conversation principal; request parameters cannot supply
one. Read views redact instructions and launch/delivery details while mutation
results retain the original owner's full run shape. Crew list bootstraps defaults
and therefore uses mutation admission and no transport replay. Stop uses reserved
control admission. Existing request identities, revision checks, model selection,
independent review, task scopes and retained run snapshots remain owner rules.
Accepted create/send receipts are recorded through narrowly scoped SQL recovery
after caller revocation; it never authorizes another send or Stop. The native
image-capability probe rechecks authority after preparation and at the headless
process spawn boundary. Only completed public evidence is cached; waiting callers
check their own grant after an interrupted predecessor.

Task, Note, Epic, Automation, Steward and Crew bulk results register internal resource
dependencies before their owners capture data. Actual committed deletion retires
both retained descriptors and late pending captures, including Automation run
copies removed by its existing cascade. Failed/rolled-back deletion leaves
unrelated copies usable. Notes uses its own worker's actual commit rather than
an unrelated HostDB transaction. This does not erase content already downloaded
by a client or change the owners' retained history contracts.

Crew collection dependencies distinguish global definitions/agents from project
scope. Actual definition, agent and run removals retire their captured transfers;
Task deletion also retires Crew list/detail copies containing that Task. Failed
revision or scope checks leave existing copies usable. Deleting a saved definition
does not erase the snapshots retained by independent existing runs.

A failed post-commit Note notification settles its original worker wait and
does not repeat deletion. The domain reports the verified committed outcome;
transport rechecks the grant before disclosing it. Other unclassified effectful
failures carry unknown delivery with no synthetic receipt or operation ID.
Host and clients share effect classification in neutral `effects.ts`; method
retry policy and read-like names never establish whether an operation has effects.

The canonical WS method `epics.finalReview.recheck` maps to the original HTTP
spelling. Aliases are generated registry metadata and never broaden the wire
method grammar. Before acquiring a native socket, clients check the negotiated
method/capability, request shape and encoded UTF8 envelope budget. A legacy
variant or oversized valid file request selects its original HTTP route before
send. Accepted mutations never switch transports or replay. Cancellation or
failed disclosure after admission reports uncertainty, including non-command
mutations; it does not invent a receipt or a command identifier.

These domain extractions do not establish complete desktop parity. In particular,
paired Host Automations retain their existing four schedule kinds and limits;
richer desktop account/context/dollar-budget behavior and a mobile Sprint
producer are still outside the converted cohort. Local execution defaults remain
unchanged pending the full migration gates.

Zod wire schemas generate deterministic draft 2020-12 JSON Schema. Run
`pnpm check:host-contracts:write` after deliberate changes, then
`pnpm check:host-contracts` for drift. The artifact hash identifies the schema
bundle; independently released clients negotiate supported wire/method versions.
`pnpm check:host-boundaries` enforces neutral/domain import boundaries. Existing
normal `tsrs` checks and publishing restrictions remain separate.

`pnpm check:host-headless` inspects the actual production bundle in memory and
rejects UI, React or CSS dependencies. Translation state and provider attachment
formatting are separate from React hooks and file-picker composition. This check
writes no mutable build output and installs nothing.

The full W00-W11 checklist and G01-G09 acceptance gates are tracked in
`.agents/skills/feature-host-runtime/SKILL.md` and the local architecture plan.
The migration is still in progress. Source tests use loopback services, fake
providers and temporary databases. They do not prove installed desktop, actual
SSH/provider, physical Android/iOS, power-loss or production acceptance. No
running Host restart, live session conversion, installation or release follows
from this source work.
