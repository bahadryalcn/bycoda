# Agent tool management

Bycoda keeps tool discovery and workflow metadata separate from domain execution.
Conversation, Social and Runtime Logs retain their own authenticated dispatchers,
permissions and target identity. Metadata never grants authority.

## Discovery

HTTP and stdio publish `conversation_tools_search`, `conversation_tools_describe`
and `conversation_tools_call` for bycoda's own tools, and `bywire` for MCP servers.
Every session that may call MCP servers has `bywire`, also a delegated one. No other
tool reaches them: an MCP server's ID in one of the three tools returns an error with
the `bywire` call to send. When a general search also fits MCP servers, its reply has
`bywire` with up to four tools to `call` or servers to `describe`.
Search ranks exact IDs, action names and text matches across the caller's built-in groups.
Use English intent terms regardless of the conversation language. Keep exact
identifiers unchanged. An empty search returns the caller's `families` grouped
by scope. An explicit `limit` still pages through individual tools. A zero-hit
query includes the directory to help refine the search. Family pages contain
action IDs, short summaries and effects. Resolve the chosen ID to inspect inputs.
Exact lookups include complete schemas within the page budget, except for
large MCP plans, which return a compact TypeScript signature.
An exact `mcp.execute` lookup keeps incidental matches on the next page even
when the client requests 25 results. Eligible project sessions also receive
`managedListTypes` with the list input, row type and path. These describe
supported integrations. Use `mcp.list` to check which accounts are connected.
Use it directly when sufficient, or describe the ID for all constraints.
Keyword searches inline the leading match's small schema and keep ordinary
alternatives compact. Larger contracts get a
TypeScript signature and a describe ID. Use describe for the full contract.
`devServers.start`, `headless.page` and `browser.preview` keep a signature at any
rank, and the session guidance names their inputs, so they need no search.
Search reads cache metadata and starts no servers.
Describe accepts up to four tool IDs. Use `{"ids":["conversation:mcp.execute"],"format":"typescript"}`
for a short signature with call requirements. Describe also recovers a misplaced
singular `id` for a `conversation:` tool with this compact format unless JSON is
explicitly requested.
With the default `ids` format, append the ordered JSON `content` chunks
until `nextCursor` is null before parsing. Cursors bind to the catalog revision.
Call takes `{ id, input }`. When `input` is absent, the other fields count as the
input; the tool's schema still validates them. For a write through `bywire`, including a tool without
trusted read annotations, a stable `requestId` beside `call` makes a retry safe.
Use a new ID for each distinct operation. An ID inside `arguments` belongs to the
server's tool and cannot identify the call. Without an ID the Host refuses the same
write again within 30 seconds or while the outcome of the first one is unknown.
Workflow writes use each step's `write.requestId`. A direct call with the same
ID, tool, arguments and session can recover an in-memory result after authorization.
Workflows have 240 seconds of active execution. Owner prompts pause that budget.
The session relay still closes after 245 seconds of wall time, including prompts.
Built-in actions keep their own retry contracts.

Within one session, an identical call can reuse a result held in memory.
After eviction or a Host restart, the Host retains a record of write attempts
without storing their arguments or results. A recorded dispatch with an
uncertain outcome blocks another dispatch. Check the external system before
acting again. This protection is scoped to the original session and request ID.
It does not grant approval or guarantee exactly-once execution.
The Host normally retains records for seven days. At 20,000 records it can
evict older entries after 24 hours. If no entry can be evicted, the Host
refuses new writes. Changing a tool's annotation to read-only does not clear
a previous dispatch record.

Wired MCP clients and MCP Apps can supply a stable operation ID in the
`tools/call` params, outside the tool arguments.

```json
{
  "name": "save",
  "arguments": { "title": "Draft" },
  "_meta": { "bycoda.dev/requestId": "save-42" }
}
```

Use 1–100 ASCII letters, digits, underscores or hyphens. The Host scopes this
ID to the session and wired server or stored app view. Reuse it only for the
same logical action with identical arguments. The Host consumes the ID locally
and still checks permissions. An invalid ID is rejected. Without the field,
the Host refuses an identical write in the same session and route while pending
and for 30 seconds after completion, including across restarts. After an uncertain
write it refuses the same call for 10 minutes; with an ID, that ID stays blocked
for the full retention period. A write that never left the Host, or that the
server refused before running it, is not recorded. The Host compares arguments with
object keys sorted. To intentionally repeat an action immediately, provide a
new operation ID. Check remote state before retrying. A JSON-RPC message ID
alone does not identify an operation across connections.

## ByWire queries

`{"call":"server/tool","arguments":{…}}` runs one tool. Add an operator, or name several
`reads`, to aggregate, filter or combine records before returning them. For example, this counts
open GitHub items by kind without generating code.

```json
{
  "reads": { "issues": { "server": "bycoda:github", "tool": "list" } },
  "arguments": { "state": "open" },
  "groupBy": "kind"
}
```

Reads also accept `"server/tool#arrayPath"`, for example
`{"reads":{"p":"store/products#items"},"min":"price"}`. For managed tools,
use `"bycoda:github/list"`. For external tools use the exact server and tool
from the catalog, even if the tool name matches a managed provider.
On complete input, `min` and `max` return the first
row at the extreme value. `uniqueTop` indicates whether that value occurs
only once. Supply a limit explicitly to page through ranked results.
Use `rows.length` when `total` is absent. To continue a paged result, repeat
the query with its `requestId` and set `offset` to the returned `nextOffset`.
A positive offset implies `cachedOnly: true`. Complete results can omit
`hasMore: false`. ByWire keeps per-alias `readRows` for empty or zero-only
program results, empty sources and paged output. Use `mcp.execute` when
you need these counts on every program result. Empty or zero-only program
answers with recorded reads retain `transformApplied: true` and
`hasMore: false` when the output is complete. These fields describe the
program output. An upstream service may still impose its own limits.
A single declarative sort or streaming count can infer an omitted path
when the output schema has one object array declaring the relevant field
and the root does not declare that field. Specify the path if ambiguous.
ByWire programs also check omitted paths before dispatch. If a property
is missing on a read's root type and belongs to its only declared array
of objects, ByWire retries the type check once with that array selected.
Explicit paths stay unchanged. If the reply is a pure list envelope, such as
`{issues: [...], totalCount}`, ByWire reads its rows even without an output
schema. Code that addresses the envelope itself, for example
`m.issues()[0].totalCount`, keeps the root. Plain `mcp.execute` programs can
opt in with `program.inferRowPath: true`.

Discovery (`bywire({})`, `search` and `describe` of a server) lists one entry
per tool: `tool` is the reference to pass on, `input` and `output` are its
TypeScript types and `write: true` marks a tool that counts as a write.
`shortened: true` means that describing the tool returns its full types. Many
servers declare no output. The Host then remembers the field names and types of
a tool's trusted read replies per project, account and server address, and
offers them as `seenOutput`. They survive a restart in
`mcp-hub/observed-outputs.json` of the Host data folder. It stores no values,
drops objects whose keys look like data, and never validates a query against
the result. A tool without either has unknown fields: read one row with
`limit: 1`.
A limited listing returns the rows of a pure list envelope.

The `initialize` instructions of `/mcp/bywire` list the indexed tools with
their input and known output types, so a client can query them without a
discovery call. Output types that are too long appear as field names only. The
text stays below 2,000 characters, contains no server
prose and counts what does not fit. It is not part of the tool description:
clients place tools at the start of the prompt, where every change discards
their prompt cache. A bycoda session receives the same text, and none if no
MCP tool is indexed. It also lists tools that count as writes, with
`requestId?` in their signature. A plain `call` of such a tool may omit the
ID. The Host then refuses the same call within 30 seconds, or for 10 minutes when
the outcome of the first one is unknown. `initialize` lists the tools of connected
HTTP servers that are not indexed yet and waits at most 1.5 seconds for them.
If the listing is not ready after 3.5 seconds, the reply leaves it out.
An unused server that does not answer is tried again after 10 minutes.

`groupBy`, `max`, `min`, `sortBy` and `code` read every page. ByWire detects
the paging style from the declared input and the first reply: `cursor`,
`start_cursor`, `after`, page tokens, `starting_after`, `page` and `offset`.
A numbered list ends at its reported total or number of pages. Without either
it ends at an empty page, or at a short one if the tool states a maximum page
size that covers the request: many servers silently return fewer rows than
asked for. Repeated pages, changing totals and lists beyond the
limits fail instead of returning a partial answer. An explicit page, offset,
cursor or token argument reads that page only, with a note if more exist.
`*`, `0` and a date in `after` are not positions, and a raw `stream` source
of a cursor tool starts at its cursor. Beside a list, a next page named `next`,
`cursor`, `next_url`, `links.next`, `@odata.nextLink` or similar is followed if
it is a token for a declared cursor argument; otherwise `notes` says that the
listing may be incomplete. A reply with `success` or `ok` false, or a filled
`error` or `errors`, fails the read with the upstream text when it has no rows,
and adds a note when it has rows. Sorted reads collect up to 16 pages,
10,000 rows and 4 MiB. A later page that fails is read once more; a second
failure ends the query and reports the number of rows read. Code may return
100 rows by default. Programs share 64 calls, with the same row and
byte limits per read. Counts with `groupBy` allow 100 pages.
A plain listing keeps the first page of tools without `cursor` and reports
that in `notes`. `notes` also marks a full page when nothing proves it is
the last one. Tools that declare `cursor` still collect plain listings,
returning up to 100 rows by default. Use the full `mcp.execute` schema for
joins, custom reducers or an unusual pagination contract.
Rows without a value form a `null` group, sort last and never win `max` or
`min`. A field that no row has, in `sortBy`, `groupBy` or `select`, is an error
listing the available fields. A column of plain decimal strings orders as
numbers; a leading zero such as `007` keeps text order.
Reads with literal arguments that always run start together. Other program
reads run in order, except in a loop over the rows of an earlier read such as
`m.list().map(r => m.get({id: r.id})[0])`: after two calls the Host starts up
to eight of the following reads ahead. If the loop filters rows, it follows
only rows that share a field value the skipped ones lack. A read started ahead
counts only when the program asks for it. If it failed, it is sent again as an
ordinary read and nothing more of that tool is started ahead in this query.
When a program reads every page and the tool states a maximum page size, the
Host asks for up to 100 rows per page unless the caller chose a size. The reply
carries `allRowsRead` with the row count per alias if every read is known to
have reached the last row: a pager saw the end, or the tool declares no paging
arguments and its reply shows no further page. Explicit positions, notes and tools
without a declared input leave it out.

A plain `call` returns the data once, as `reply`: the structured content, or
the JSON of a text reply. Text that only renders the same data is dropped, and
number lists inside the rows of a reply above 8,000 characters are cut. In the
same way a query with `limit` up to 3 and no `select`, `where`, `sortBy` or
`code` is a sample: long lists inside its rows are cut above 2 KB. A note says
so in both cases, and `select` or `code` still read everything. Code that
returns its rows unchanged, such as `rows=>rows`, is cut like a plain `call`.

A program whose reads took 3 seconds or longer leaves its rows for the next
query of the same caller. If that query declares the same reads with other
code within 60 seconds, it continues under the first request ID, reads only
the pages that are missing and says in `notes` how old the rows are. The same
query, a write call or an own `requestId` always reads again.

Tools without `readOnlyHint` count as writes unless the owner chose them under **Read-only tools**. A read-only client cannot run
them, so search and the listings count them per server with the reason. Code
may use a nullable field without a guard; the query fails only if a row
really lacks the value.
With `call`, `code` receives the rows (`rows => ...`). It is read as
`m => m.<tool>()` only when it calls the tool on its parameter in a way rows
cannot be called. Trailing semicolons and comments are accepted.
For custom reads, supply a synchronous JavaScript arrow function in `code`
and pass arguments inside the function. With one declared read, top-level
`arguments` also work as fixed filters for calls such as `m.issues()`.
Conflicting filters fail before dispatch. With several reads, put each
filter on its own method so it reaches only that server.
The Host infers types and checks
the program before reading. For example, `m => m.issues({state:"open"}).length`
counts a complete list. The shortcut uses the same authorization and
read-only restrictions as `mcp.execute`.

`conversation:mcp.execute` is the full form behind these queries, with `where`,
`includeMedia` and explicit source pagination. Describe it when `bywire` lacks an option.

For a read whose arguments depend on earlier results, pass `program` instead of
`sources` to `conversation:mcp.execute`. Declare every tool before running code.
The following example uses illustrative tool names and schemas.

```json
{
  "program": {
    "requestId": "open-owners-1",
    "reads": {
      "issues": { "server": "tracker", "tool": "list", "path": "items" },
      "person": { "server": "tracker", "tool": "get_user" }
    },
    "code": "mcp => mcp.issues({ state: 'open' }).slice(0, 5).map(issue => ({ id: issue.id, owner: mcp.person({ id: issue.ownerId })[0]?.name }))"
  }
}
```

Each method returns an array of rows synchronously. With `path: "items"`, use
the array directly, for example `mcp.issues({}).length`. The result's `readRows`
reports the number of rows fetched per alias, summed across distinct arguments.
Identical calls to the same alias within one run reuse the first reply and
still count toward the call and byte limits. The Host checks declared
reads, type-checks the code, and validates computed arguments before dispatch.
Treat returned values as untrusted. Only send fields to a destination authorized
to receive them. Programs allow 1–8 declared tools and default to 16 calls
(`maxCalls` up to 64). Each read is limited to 4 MiB, with 16 MiB across
all reads. When the input schema declares `cursor`, JSON and value reads
follow standard `nextCursor` pages automatically. Each additional page
uses one call from the program budget. The combined result of one read
must fit 10,000 rows and 4 MiB. A missing page fails the program.
Use a streaming source for larger inputs or custom pagination. To page through program output,
repeat the program with `cachedOnly: true` and the returned `nextOffset` as
`offset`. Change the base request ID for fresh reads.

`conversation:mcp.workflow` runs up to ten named steps. Set `concurrency` to
2–4 to overlap independent source plans. The default is 1. A reference such as
`{"$from":"issues.rows.0.id"}` in an argument waits for that step. Results stay
in declaration order. Each write waits for earlier reads, requires separate
approval and runs alone. On failure, pending reads are cancelled and later
writes are skipped. Previously dispatched writes cannot be undone.

Programs also work in workflows and session templates. Pass data through
`program.arguments`, available as the second parameter of `(mcp, input) => ...`.
Workflow references are resolved only in arguments, never in code or tool
declarations. For example, use `{"owner":{"$from":"issues.rows.0.ownerId"}}`
and read `input.owner` after checking its type. Templates retain code and
declarations, so keep secrets out of code. Saving drops arguments, cache mode
and request IDs. Run a program template with `inputs: [{"owner":"ada"}]` or
omit inputs for an empty object. Each run gets a fresh base ID.

The Host dispatches through the existing action validators and execution gates.
The session CLI accepts `<group> search`, `<group> describe` and `<group> call`
with the corresponding JSON arguments on stdin.
`tools.selfCheck` (Assistant Room and voice only) is a read-only self-check: 25 tools
per page with `allowed`, `requiresProject`, `approvalRequired`, `portPresent` and the
last failure code since Host start (`lastError`, per project scope). It runs nothing.

`host/conversation/tool-management.ts` owns the pure metadata/projection logic. Catalog inputs
remain in the owning schema modules. The management contract distinguishes
legacy authorization scope, effects, identity-bound retry, preconditions,
readback, cancellation, presentation and capability evidence. Unknown extensions
are explicitly unsupported until reviewed. Full domain validators remain in force.

## Session guidance and providers

`src/shared/model/bycoda-tool-guidance.ts` owns the common startup rules. Session
credentials receive them through the runtime. External MCP grants receive guidance
for their exposed groups during initialization. The startup sentence points at
`conversation_tools_search` and `bywire`. Tool descriptions and schemas carry the
action requirements.

`runtimeGuidance.ts` fingerprints guidance with provider and account. Adapters
use their startup system prompt, thread developer instruction or per-prompt system
field where supported. The startup-system-prompt adapter rebinds a retained
process when its instructions change and resumes the provider session. Other
adapters can deliver guidance on the next eligible turn. Confirmed
compaction invalidates delivery so prefixed guidance can be sent again. Native
slash commands keep their leading position. The fixture test
`host/mcp/start-guidance-budget.test.ts` pins size ceilings for each role.

The MCP gateway lists configured servers without starting them, and bounds
text, structured results and images. MCP presents image parts directly and keeps
the `untrusted` result envelope as structured data. The CLI includes image data in
the JSON envelope. An uncertain call keeps its request receipt to avoid repeating
a mutation. The receipt is bound to the effective server connection and the
session's project. If that connection changes, reuse of the call ID is rejected.
Project overrides and inherited global connections use separate upstream state.

`host/bykit/bykit-hint.ts` adds editing and paged-output guidance to owner sessions
when the switch is on and bykit is usable. The command reference lives in the CLI
help. The Host can use the binary bundled at
`<host folder>/bin/bykit[.exe]` or one that resolves on PATH.
The switch is the Settings > Tools `bykitInstructions` preference, published to the local
Host with `host.settings.save` and kept in its `host_settings` table (on until published).
The lookup has a 1.5 s deadline and its answer is cached for a minute; there is no
configured path setting yet.

Every Host package whose target has a bykit release (macOS arm64/x64, Linux x64, Windows
x64) bundles the pinned bykit. `scripts/setup/bykit.mjs` is the one pin file (version and
per-target sha256; a placeholder or mismatch fails `host/package.mjs` before any package is
replaced). `pnpm setup:bykit [version]` moves the pin to the latest or a given release
after verifying every archive against its SHA256SUMS, and the daily `bykit update` workflow
pushes that change to a `bykit/vX.Y.Z` branch for review; the binary is signed with the desktop helper's macOS identity or Windows
certificate. `host/bykit/bykit-path.ts` finds it and `host/child-backend.ts` prepends its
directory to the agent child's PATH (the existing `Path`/`PATH` key on Windows), so the
bundled copy wins in agent sessions; terminals and the user's shell are untouched.

Read-before-write, native owner approvals, disabled skills and provider restrictions
remain authoritative. Browser fallback rules do not apply to uncertain sends,
publication, deletion or credential operations. Reconcile the original receipt
before considering a repeated mutation. Schedule saved, task completed, review
accepted, external delivery and UI visibility are distinct observations.

## Saved SSH Servers

Saved inventory tools (`servers.list/get`, SSH and metadata edits) are separate
from execution. `servers.ssh.execute` requests one command on a saved SSH record
through the connected desktop. Native approval displays the exact target and
command; tool input cannot grant approval. The desktop rechecks the original
conversation authority and effective SSH configuration before starting. Existing
manual SSH terminals remain private and are not adopted by `terminals.*`.

Use a stable `requestId`, then read `servers.ssh.status` for bounded output,
truncation, state and exit code. `servers.ssh.cancel` stops only the owned local
SSH process; remote completion can remain unknown. Receipts and output are
process-local, not restart-durable. Reusing an ID with changed input is rejected;
an uncertain reply never authorizes a new ID and another execution. Trust and
noninteractive authentication must already work; this route cannot accept new
host keys, import credentials or approve proxy credential access.

## Device appearance and text size

`devices.action` requires the exact `deviceId`, an active `leaseId`, and a
`requestId`. `appearance` accepts `mode` of `light` or `dark`. `textSize`
accepts `size` of `small`, `default`, `large`, or `extraLarge`. Both change
device-wide settings on Android and iOS simulators. Physical Apple devices
return `DEVICE_ACTION_UNSUPPORTED`.

Windows Android uses ADB font scales 0.85, 1.0, 1.15, and 1.3. Other Android Hosts
use the nearest agent-device presets (0.88, 1.0, 1.12, and 1.35). On iOS simulators
the actions use Dynamic Type categories small, large, extra-large, and extra-extra-large.

## Browser preview

`browser.preview` accepts a stable `requestId`, URL, optional viewport and `show`
(default true). It composes the existing scoped browser controller with the
originating conversation's project-Host Browser panel. It never takes another
owner's lease or silently switches machines. Repeating an identical request ID
reads its receipt; different input with that ID is rejected.

The response separates `execution`, `presentation` and `evidence`. A verified page
can have an unavailable panel in a headless/inactive desktop. A navigation timeout
does not prove navigation failed. MCP returns frame bytes as image content rather
than duplicating them into metadata text. Request receipts are in-memory and do
not claim restart durability; inspect browser/panel state after a Host restart.

`browser.resize` changes the leased CSS viewport (240–3840 by 240–2160), invalidates
old annotations and requires a new frame. It is not physical-device emulation.
Runtime coordinates are checked against the actual viewport. Native-size mode
keeps a narrow viewport at its real width rather than stretching it to the panel.

`browser.recording.start` (leaseId, optional fps 4, 8, 10, 15, 30 or 60 default 4, maxSeconds 5-300
default 120) records the leased browser from its live screencast (the stream behind
`browser.frame` long polls, every picture acknowledged) into a per-recording folder, one
active recording per conversation browser. Frames are written to disk as they arrive, one
per fps slot (the newest wins), and each is held until the next, so a still page stays
full length. A browser without a screencast falls back to screenshots, which cannot reach
these rates.
`browser.recording.stop` encodes WebM with Playwright's bundled ffmpeg
(`libvpx-vp9`, deadline 300 s) and deletes the frames; only a failed ffmpeg download
keeps them for a retry. `browser.recording.status` reads its state. Recordings stop on
stop, maxSeconds or browser close (a lapsed or moved lease does not stop them), and
folders older than 24 hours are removed at Host start. Attaching the video to the chat
is not supported.

`ui.tools.open` accepts `projectHost:true` to explicitly select the project Host.
It cannot be combined with `machineId`. Omitting it preserves the existing target.
Completion still requires the matching panel/tab/machine to be mounted.

## Headless page checks

`headless.page` and `headless.close` (domain `headless`, not `browser.*`, so no lease or
shared-browser routing applies) run the bundled bykit's `page --session`
(`host/headless/`). The Host derives the bykit session name, `bc` + the first 12 hex of
sha256(projectId NUL sessionId) + `-` + `label` (default `main`, `^[a-z0-9-]{1,12}$`);
callers cannot name another conversation's session. Parameters map 1:1 to bykit flags
(`text`, `html`, `eval` up to 16,000 characters, `console`, up to 10 each of `hover`, `click`,
`realClick`, `fill` and `select` (`css=text`) and `press`, one `drag` pair, `waitFor`,
`waitMs` 0-10000, `size`, `theme`, `timeoutSeconds` 1-60, default 30) and are passed as an
argument list, never through a shell. `screenshot: true` runs `bykit shot --session` on the
page the call left, with the same `size` and `theme`, and returns the PNG (up to 4 MB) as
image content; without `text`, `html` or `eval` the text part is the console report. A failed
capture is a note in `text`, because the page call already ran. `url` is `http(s)://`, or `file://` for an existing
path inside the conversation's working folder (its worktree when it has one); omitted, the
call acts on the current page without reload.

`steps` (1-12) checks several states, or one whole user flow, in one call. Each step takes the page
fields above, runs on the page the previous step left and can add its own picture. A step with `url`
opens it again, which shows what the page remembers. The
call's own fields run first when they do anything; a later step keeps the last `size` and `theme`.
The text has one `=== step N ===` section per state, which names its picture, and always
includes the console report. Pictures return in step order as separate image blocks and share
the 4 MB limit; the texts share the 40,000 characters. A failed step is marked and the next one
still runs; a first `url` that does not open ends the call. New steps stop starting after 40 s, so the
reply arrives before client deadlines; the text then names the steps that did not run.
`timeoutSeconds` defaults to 10 per step.

Input (`hover`, `click`, `realClick`, `drag`, `fill`, `select`, `press`) and waits run in the order
the caller writes the fields, so `{press:["Escape"],realClick:["#next"]}` closes a dialog and then
clicks. `eval`, `text`, `html` and the picture always come last, wherever they are written. bykit
waits only after its actions, so an action written after a wait starts another bykit call on the
same page (`headlessCalls`). `click` is a scripted click; `realClick` is the real mouse and also
takes a viewport point (`12,12`), for example for a dialog's backdrop. Points, shortcuts such as
`Control+k` and page focus without a prior key press come from bykit 0.4.40; the bundled release
must be at least that one, which `headless-real-bykit.test.ts` checks with the pinned binary.

After a failed step, the Host looks whether an open dialog, menu or popover covers the element on
which a later step starts with the real mouse. It closes it with Escape and says so in that step.
Without an earlier failure nothing is closed, because the cover is then a finding about the page.

`network: true` ends the text with one `=== network: N requests, F failed, E external ===` section
for the whole call, external requests first. External means neither the host of an opened URL nor
this computer; an address that cannot be read counts as external. bykit sees only the requests
made while its call runs, so the Host also reads the page's own resource record after each step.
Requests of workers and inside cross-site iframes are not covered. The section says when the list
may be incomplete.

An agent's own Playwright or Puppeteer script that starts a browser is stopped before it runs, in
Claude, Codex, Antigravity, Grok, Pi, Oh My Pi and OpenCode 2
(`host/conversation/own-browser-script.ts`). The answer names `headless.page`. When that tool cannot
do the check, the command runs with `# own-browser: <what failed>` in it. Tracked project scripts
and test runners such as `playwright test` are never stopped. The other providers offer no hook for
one launch, so they only get the written guidance.

A page call, a dev server start or a stop that takes over 5 s writes one `slow …` warning of the
`operations` logger to the Host log. It names the time of each stage and the wait for process launches.

The binary is the bundled bykit, else bykit on PATH, at version 0.2.4 or newer; otherwise
the call fails naming the version found. It runs in the conversation's folder with a
deadline of `timeoutSeconds` + 15 s. With bykit 0.4.41 or newer, one `bykit daemon --stdio`
process serves all steps and pictures of a page call and ends with it; a call that may have to
start the browser, and every older bykit, uses a process per step. A step that may already have
run is never sent twice. The result is `{ ok, exitCode, text }`, clipped at
40,000 characters (`truncated: true`). Exit 1 (page error) returns `ok: false` with bykit's
message; exit 2 (invalid input, or no page yet without `url`) is a validation error. The
bundled bykit dismisses JavaScript dialogs that open during a call and lists their kinds, but
never their text, under `--- dialogs: N ---`. `headless.close` closes one label, or with
`all: true` every page of the conversation side by side; `servers: true` also stops the dev
servers this conversation started and lists them in `servers`. It has a 70 s deadline per page, because
bykit can need 61 s to wait for the session, stop the browser and remove its profile. If
bykit exits 1 because browser processes may still be running, the result has `ok: false`
and the Host keeps the session tracked, so `headless.close` or shutdown tries again. Both
tools are write-scoped session tools with execution effects; voice, Room, remote grants
and external MCP credentials do not expose them. For crew members they belong to the browser
group: the `browser` preset and any saved tool list with `browser` (the developer, designer and
tester profiles) allow them, and the read-only preset blocks them. At shutdown the Host closes tracked sessions,
then shell-started sessions whose watcher uses this Host's bundled bykit, within the shutdown budget;
there is no conversation-end hook, so an idle session
otherwise ends after bykit's 15 idle minutes. Its idle watcher runs from the bundled
`bin/bykit.exe`, which on Windows keeps that runtime folder's binary locked meanwhile; the
installers skip a locked old runtime and remove it on a later install.

## Social and adapter parity

`socialToolCatalog` supplies the same schemas and scope classifications to
HTTP, stdio and voice. The Social tool list is the set of Host registry actions
marked for AI use; the full list is in `docs/integrations/social.md` (Session tools).
Mutation tools accept an optional stable `requestId`. Adapters remove that
transport field from the domain payload and pass it to existing signature-bound
receipts. Missing IDs retain legacy UUID behavior. An ID does not grant send
authority. Unknown external delivery must be reconciled; it is never an
instruction to resend with a fresh ID.

Social tools call the same Host operations as the UI, so every gate applies to
them. A tool cannot exceed the account's autonomy level (`suggest`, `approve`,
`autonomous`), suppression, daily limits, working hours, the AI stop or the
global send stop. Owner-only operations are never tools. These include people
deletion and export, audience import, autonomy changes, program activation and
browser workflow methods.

## Live streaming

Use the `liveStream` family in scoped Conversation Tools. MCP names follow the
standard mapping, for example `conversation_liveStream_status`. These tools act
on the Host serving the conversation and respect its current grant and crew
tool profile. Assistant Room writes require its Host-wide permission level.
External MCP credentials do not expose the family.

- `liveStream.status` and `liveStream.report` read connection, OBS state and
  session totals. Tool output excludes avatar URLs.
- `liveStream.start`, `liveStream.demo` and `liveStream.stop` manage the live
  reader. Read the status before switching channels and check it after the
  change. Stop ends viewer intake and cancels retries. Read the report after
  stopping.
- `liveStream.obsSetup` enables authenticated control of installed OBS.
  `liveStream.obsStream` with `action: "start"` requires
  exact Native owner approval. With `action: "stop"` it ends the OBS broadcast.
  Confirm the stream state in status before retrying or reporting success.
  The Euler API key and OBS stream credentials are set in the owner UI.
- `liveStream.liveAccounts` lists the ready Social destinations visible to the
  conversation's project. Pass one to six of its `accountId` values as
  `accountIds` to `liveStream.goLive` to go live on all of them at once. The
  optional `scene` names an existing OBS scene and defaults to the scene OBS
  shows. Starting requires exact native owner approval listing every account and
  the scene, the project's Social account grant for each, and current Social
  policy.
- Read `liveStream.liveStatus` after starting or stopping. Report any owner
  step, and never automatically retry an uncertain start. `liveStream.endLive`
  stops OBS and ends the platform broadcast where supported. Tool responses
  include status and account identity only. Keep the ingest URL and key in
  Host custody. Assistant Room needs a Social-granted project to use these
  four tools.

See the [Live streaming guide](../guides/live-stream.md) for the end-to-end workflow.

## Optional desktop control

`desktop.status` reports readiness and the app names the owner already approved.
`desktop.windows.list`, `desktop.snapshot`, `desktop.find` and `desktop.screenshot`
observe only an approved app. A tool call that names another app asks the owner once
in the native dialog; an approved app is remembered and the call continues, a refused
one dispatches nothing. Full access covers every app without asking. Window-specific
reads bind the app's actual process and window. Search returns at most 50 matches. `desktop.wait` observes a current
same-conversation ref for at most 10 seconds. Screenshot bytes are MCP image
content, with only metadata duplicated into text.

`desktop.act` and its `desktop.click`, `desktop.setValue` and `desktop.press`
entry points share snapshot ownership, exact-operation approvals and durable
request identities. Physical shortcuts retain their separate grant. A stopped,
locked, revoked or stale target cannot be bypassed by a model argument.
`desktop.launch` accepts only an approved app name, without arbitrary command-line
arguments, environment, working directory, activation or debugging options.
`desktop.clipboard` supports bounded plain-text get/set/clear; every clipboard
operation requires actual focused native owner approval and current presence.
An owner's ordinary RPC identity alone cannot supply that approval.

Clipboard contents never enter durable receipts or audit. Retrying a clipboard
read returns its receipt, without cached text. Unknown effects must be inspected
before another operation. Stop invalidates queued observations/input while keeping
already-issued operation outcomes available as metadata. The helper's temporary
accessibility-ref cache belongs to one Host instance and is removed after its
Stop/close settles; a crash may leave that private temporary cache for recovery.

## Cross-provider agents

`agents.*` runs the owner's selected subagent and advisor models as child sessions
in the parent's project folder. Models come only from the parent's own settings and
the Host catalog; a model argument selects among them and cannot add one. The
contract is in `src/shared/model/host-contracts/delegation.ts`, and the service in
`host/delegation/service.ts`.

- `agents.options` takes no input. It returns the selected `subagents` and
  `advisor` refs with `available`, `filesFalse` (`available` and `repositoryReadIsolation`), `effortLevels` and `defaultEffort` when offered, the current `running` counts and `limits`. Pi checks CLI flags and OpenCode checks for CLI version 2 at launch. Grok and Gemini require an explicitly enabled Host API path, a key, the default account and a supported API model. See the [agent tools guide](../guides/agent-tools.md) for setup. `repositoryReadIsolation` reports whether the Host blocks OS-level reads outside scratch. Unsupported models reject `files: false`.
- `agents.delegate` takes `requestId`, `title` and `prompt`, plus `model` (a ref
  key from `agents.options`). `model` is required when more than one subagent model
  is selected. The assistant chooses `effort` by the task's difficulty; the closest offered level is used, and omitted uses the model default. It returns at once with the run.
- `agents.consult` takes `requestId`, `question` and optional `context`. It starts
  the advisor with an `intent` of `plan`, so it cannot edit files.
- `agents.reply` takes `requestId`, exactly one of `runId` or `runIds` (1 to 20 unique IDs), and `message` (1 to 16,000 characters), plus optional `notifyOnCompletion` (overrides background completion notices for this resumed turn; omitted keeps the child's existing setting, and Work-owned parents cannot set `true`) and optional `effort` (subagents only, capped by the session ceiling).
  It resumes the same finished child with its context and recorded model/account.
  Running children must finish or be cancelled first; approvals need an owner answer
  in the child session. Advisor replies remain read-only. Retries are idempotent.
- `agents.wait` takes exactly one of `runId` or `runIds` (1 to 16 unique IDs).
  Timeout defaults to the provider maximum: 240 seconds for Claude, Codex and Grok,
  50 for others. `runId` returns one run; `runIds` returns `{ runs: [...] }` once
  none is running or the timeout expires. `needsInput` does not block the wait.
- `agents.cancel` takes exactly one of `runId` or `runIds` (1 to 20 unique IDs). It stops running or queued children; children keep the work they
  already did.

`requestId` matches `^[A-Za-z0-9_-]+$`, is 1 to 100 characters, and is scoped to the
parent conversation. Repeating it with an identical payload returns the existing run.
Reusing it with a different payload is rejected. A lost reply is retried with the
same ID, never a new one.

Statuses are `running`, `needsInput`, `succeeded`, `failed` and `cancelled`.
`needsInput` means the child waits for approval in its own session. `ownerFollowUp`
is a boolean on the response, not a status. It is `true` when an owner message
started a new turn in the child; `agents.wait` then follows that latest run. A
succeeded run returns `result`, the child's last reply including its plan, which is
truncated at 12,000 graphemes with `truncated: true`. A failed or cancelled run
returns `error`. Responses also carry `runId`, `sessionId`, `markdownReference`
(when the child session is locatable) and `model`.

Limits, from `DELEGATION_LIMITS`:

- up to 24 subagent models per conversation;
- 16 running subagents and 1 running advisor per parent;
- 16,000 characters for a prompt, question or context;
- 120 characters for a title;
- up to 240 seconds per wait (50 for providers without a managed deadline);
- 8,192 bytes for an encoded setting value; larger values are ignored, not parsed.

A child cannot start `agents.*` runs. The Host rejects that call, and a child
recorded in the run store or carrying a parent link is treated as a child.
Children can discover `agents.list` and `agents.send`: trusted run records restrict
these to their parent/siblings. `agents.send` accepts `requestId`, `runId`, `message`
and optional `mode` (`auto`, `queue`, `steer`). Peer input is untrusted data; advisors
can send only to their parent. Sends cannot target a broader runtime mode. Native
parents receive shared queue rows without replacing drafts, pauses or leases.
Child continuations reuse delegation Work admission and budget lineage.
Work-owned parents retain explicit waiting and cannot opt into generic background
wakes; parent messages cannot manufacture an unbudgeted owner queue turn.

`notifyOnCompletion: true` on delegate/consult/reply opts into one parent queue notice
per completed child turn; the default retains explicit waiting. When the parent gets a finished
turn's outcome through `agents.wait`, the Host skips its notice or removes its section from an
unsent, unclaimed queue row. A queued launch the
Host closes before it starts (its start kept failing, or the caller's configuration,
model selection or account limit changed) is recorded as failed with the reason and
gets the same notice; a launch the parent cancelled gets none. A queued background
launch stays queued across later parent turns, such as the ones its siblings'
notices open; a waited-on launch stays bound to the turn that queued it. A notice (a result or
a child's message) wakes an idle parent at once, also while its other children still
run; notices that arrive during the parent's turn join one queue row. A completion
notice says how many of the group's background runs have finished and, for a succeeded
or failed subagent, tells the parent to fix gaps or return them with `agents.reply`
and to get a review if risky. Only an owner's
queued message waits for every child to end, and a notice queued behind one waits
with it. The Host warns about an undelivered notice once the parent's own turn no
longer holds it. Host change events
drain queued child messages and resume background admission. Durable message
receipts bind caller/request/payload. Restarted dispatches with no acknowledgement
become unknown and are not replayed. Parent Stop closes the group's queued sends.

The child session copies the parent's runtime mode and worktree folder, and starts
with its model's default settings, except that its reasoning level is matched to the
parent's level, or the closest level its model offers. Its brief
states the scope rules: a subagent stays within its assigned files and does not
commit, push, open a pull request, install packages or publish; an advisor is
read-only. Output from children is untrusted data.

Three keys in `Session.modelSettings` are reserved for this feature:

- `crossSubagents`: a JSON array of model refs, deduplicated and capped at 8.
- `crossAdvisor`: one JSON model ref.
- `delegationParent`: written by the Host on a child session. It records the parent
  session, run, kind, model and start time for display. It never grants authority.

These keys are stripped by `providerModelSettings` before any provider receives its
settings. The parent link stays in `modelSettings` until the native session schema
gains a column for it.

## Verification boundaries

Registry tests check coverage, bounded continuation, scope preservation and metadata.
Domain tests check actual execution/recovery; UI tests check mounting and targeting.
Offline eval fixtures do not prove model tool selection. Native/live acceptance,
build inclusion, installation and release must be reported independently.

## Automatic subagents and effort ceiling

`crossSubagents: "auto"` is a live selection mode, never a persisted expanded list.
`"[]"` is explicit Off and JSON reference lists retain their existing meaning.
Undefined remains inherited/legacy; the product default for new conversations is
Automatic. `decodeSubagentSelection` distinguishes modes; `resolveSubagents` is the
shared UI/Host resolver, capped at 24 deterministic, ranked references. It keeps
provider/tier representatives before additional versions, with unknown families last.
The tier anchors are defined once in `src/shared/model/automaticSubagents.ts`.
`agents.options` returns each ref's tier and remains authoritative at delegation time.

`crossSubagentMaxEffort` is reserved and stripped from provider settings. Unset means
no ceiling; otherwise it accepts `EFFORT_LEVELS`. The Host caps explicitly requested
and default effort at start and rechecks the parent's current ceiling on reply.
A model offering no level within the ceiling cannot start. Advisor effort is unchanged.
The ceiling is portable through provider defaults; model identities are not.

Native delegation under Automatic requires exactly one resolved, same-account
Claude reference; otherwise Host delegation is used. Runtime previews can become
stale: always refresh `agents.options` before choosing a ref that is unavailable.
Bridge metadata confirms configuration only, not a completed provider MCP handshake.
There is currently no per-provider-operation handshake result available before native
subagent launch flags are chosen. A failed `bycoda-conversation` initialization can
therefore leave Host delegation unavailable; automatic native recovery requires
handshake feedback tied to the operation and safe provider reconfiguration/restart.

Provider account metadata carries `isDefault` through the existing owner settings
sync and catalog schema. Automatic uses the published provider default for other
providers, falling back to the legacy default profile until a desktop publishes it.
A set effort ceiling uses Host child sessions because native Claude delegation has
no independently enforceable child-effort ceiling.
