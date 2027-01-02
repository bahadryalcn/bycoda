# Failure log

Mistakes that already cost time in this repository, each with the rule that
prevents it. Read this before release, CI, test and migration work. When a CI
run, release, test or owner-reported regression fails for a new reason, add one
entry here in the same change as the fix. When it repeats a known reason,
sharpen the existing rule instead of adding another entry. Keep entries short: what
failed, why, and what to do. No session logs, SHAs or run IDs.

## Voice download progress under runner load

The slow-download test could report a stall when filesystem writes and polls
ran late. Append chunks and advance the monotonic clock only after each byte
count is observed. Keep the separate no-progress abort test.

## Windows multi-worker child_process.spawn handle leaks

Splitting `GitExecPool` into two concurrent `worker_threads` on Windows caused unrelated long-lived children to inherit stdio pipe handles from simultaneously spawned short-lived children (`CreateProcessW` with `bInheritHandles=TRUE`), hanging `close` until timeout. Keep `GitExecPool` on one worker thread with lane-based capacity isolation instead of spawning child processes concurrently from multiple worker threads in the same Windows process.

## "Call cancelled" from a Windows process query

Windows cancels `Get-CimInstance Win32_Process` (0x80041032) when a few run at once, so
stopping a dev server failed on a busy PC and agents retried for minutes. Dev server
scripts read the process table through `Read-Processes`, which asks again for that error only.

## Text that wraps differently on Linux

A scroll test needed paragraphs to take fewer lines in a wider pane. Its text fit
one line with the Windows fonts, but still wrapped with the wider Linux fallback
font once the reading column got narrower, so it failed only in CI. Leave a clear
margin when a check depends on line wrapping, and force `Verdana` locally to
measure with the Linux widths.

## Remote capability polling transitions

Subscribing `useEnvironmentCapabilities` or `useDelegatedMessageReceipts` to fire `loadRemoteCapabilities` on every `subscribeBackgroundPollingState` event re-triggered probes whenever a machine went unreachable. Track the previous suspended boolean and probe only on `true -> false` resumption transitions, and keep `remoteHealth` test mocks partial with `importOriginal`.

## Partial child_process mocks and Node TypeScript imports

Replacing direct `node:child_process` calls with `processExecution.node` broke a test that mocked `node:child_process` without preserving `execFile`, and an extensionless import broke Node's native TypeScript loader in script fixture tests. Keep `node:child_process` mocks partial with `importOriginal`, use explicit `.ts` extensions in modules loaded directly by Node scripts, and run `dev-native.test.mjs` alongside mocked child-process suites.

## Passive SSH requests

A missing tunnel was reported as automatic reconnect being switched off. A
passive request cannot start SSH while the recovery coordinator owns retries,
even with automatic reconnect enabled. Report the missing tunnel and check the
stored preference separately before attributing a disconnect to settings.

## Live preview test clocks

Replaying a live scene on the virtual clock through save, remove and reapply
made the software-rendered settings run exceed its deadline. Verify the loop
first, keep reduced motion on for those checks and retain a real-clock run
with motion enabled.

## Session status grouping

The browser fixture expected the newest status group first after the list
switched to action priority. Check the fixed heading order in both directions
and check date sorting within a group that contains several rows.

## Session refusal checks and model policy fixtures

Session refusal classifiers duplicated error conversion and failed the shared
feature check. Use `errorText` before matching native or JavaScript errors.
Moving model policy reads to the committed reader also broke a conversation
fixture that supplied only a writer. Exercise session start through the tool
dispatcher with a reader when changing model discovery.

## MCP program cursors

An automatic continuation reused an explicit read's request ID with a
different argument order. Build both payloads from canonical JSON. Charge
each follow-up against the program call budget before dispatch and check
page evidence even when the final answer looks correct.

## MCP benchmark availability

A provider quota refusal produced a full set of empty runs. Stop at the
first missing model usage record and keep incomplete reports out of scoring.
Use the offline reference pass to check data and adapter behavior independently.

## Idle polling and UI fixtures

The idle list test counted background usage hashes after a save. Isolate that
writer and verify both cache hits and invalidation. Inbox samples aged past
retention, so pin the test clock near the samples. Apply the theme before
checking scheme-specific rows. Enter drafts before disabling a relay and check
the visible reason separately from its accessible description.

## Linux desktop presence always reported an unknown session

A comma-separated property filter made `loginctl` return no fields with a
successful exit code. Pass one `--property` per field and test the actual
filter arguments before trusting a session fixture.

## A failed sibling left a partial worktree on Windows

When another repository had no commit, the Host could interrupt a concurrent
checkout before Git registered its directory. Stop scheduling new checkouts,
cancel pending fetches and join started adds before rolling back the journal.
Verify the directory, branch and registration are gone before retrying.

## MCP writes lost their dispatch state

Reserve before starting a write, but mark it dispatched only when the transport
is ready to send. Release both receipts on startup failure. A lost reply after
dispatch leaves the outcome unknown. Check recovery with the same operation ID
across workflow and direct calls, independent of app rendering.

## Sorting joined MCP counts failed on the shared key

Joined counts expose the common key under each source. Resolve a bare sort
key to the left field only when all join keys match and the row shape is
unchanged. Preserve the declared scalar type of grouped keys so valid string
sorts pass preflight and numeric keys still reject string methods.

## Printed questions waited for native attachment recovery

Reusing the provider form for printed choices triggered a native attachment lookup
and locked the local draft when no native result was available. Keep the local
path independent of provider delivery and attachment recovery. Exercise it from
the last streamed text through the editable draft in a browser.

## Delegation discovery and retries

A static optional model field led to rejected starts with multiple choices.
Use live selection for discovery, preserve unsupported entries without schemas,
and normalize misplaced request IDs only for actions that require them. Test
conflicts and restricted roles alongside successful retries.

## Transcript tests assumed collapsed subagents

The card tests passed while the full transcript still expected a closed group.
Exercise default visibility without retained state and supply a saved collapse
only for the closed case in both suites.

## Quick Composer left unused macOS imports

Windows Clippy skipped macOS imports after a panel refactor. When moving native
calls between modules, check each target's imports in the original module and
verify the matching platform job before tagging. A macOS launcher later called a
helper that only Windows exported, which again broke only the Unix jobs. When a
module gated to one platform calls another module, check that the callee's `cfg`
covers the same targets.

## Remote reveal test assumed a network share

An unmapped path now requests its containing folder before opening live access.
Provide a Host listing with an explicit access decision in mapping tests. Check
that a saved mapping still goes straight to the local file manager.

## Transcript and activity controls lost their direct targets

The pool reads blocks and visibility from its direct child. Put context providers
inside that transcript. Keep hoverable counts inside the disclosure button so
they cannot intercept its click on narrow screens. Check completed state badges
against their lifecycle and exercise the narrow header with real pointer input.

## Visual instructions exceeded the startup budget

Measure owner-only guidance separately when adding a capability. Check it occurs
once, stays bounded and never enters child or advisor prompts.

## Session context exceeded the React Compiler baseline

Wrapping a new context value in `useMemo` increased the manual memoization count
in `SessionPane`. Compute new values during render in compiler-managed code and
run `pnpm check:invariants --files <path>` before handoff.

## CLI discovery failed on Unix

The home helper returns a string. Convert it to a path before joining install
directories. Windows checks skip the macOS and Linux discovery branches.

## Optional Git preview blocked the full index

The file preview could throw before returning a promise on a bridge without
that method. Handle both synchronous and asynchronous failures inside the
optional read. Start the full index independently and test conflict controls
with a bridge that only exposes the full index.

## Work attachments and older clients

New attachment fields changed the result schemas of several work methods.
Verify the Host strips them for older mobile peers before bulk encoding and
compare the projected results against the frozen hashes. Keep the original
hashes until a new mobile build ships.

The client hello flag `workAttachments` is a boolean. Advertising its name as a
Host capability broke WebSocket handshakes. Use the shared dotted capability
`work.attachments.v1` and verify it through both HTTP discovery and a real hello.

## Host integration checks

When adding work actions, include every dispatch literal in the diagnostics
allowlist. Measure the combined startup guidance for every role and provider
after adding tool routes. Keep specific pre-dispatch project errors visible
while retrying a job that never reached the planner.

## Browser recovery checks

A modal blocked the automation connection retry behind the draft. Keep the
notice inside an open creation dialog and exercise recovery with a real click.
Check loading states by their accessible names, including skeletons without
visible text. Populate the actual job arrays and Git file index in fixtures
before testing the surrounding controls.

The Room access test read a controlled checkbox before its section reported
the updated draft. Assert the initial state, click once, wait for the checked
state and verify each grant again after saving and reopening the dialog.

Commit fixture unmount and mount separately when checking pending Git actions.
A frame alone can let React batch both renders and keep an open dock. Hold a
simulated connection outage through screenshot capture until the recovery
action, so a background probe cannot restore the connection during the check.

## Composer alignment after integration

Read-only workspace labels kept their old size when the neighboring buttons
became compact. Apply the same scale to both, measure a started conversation
as well as a fresh draft, and test icon actions by their accessible names.

## Browser suite ownership

Adding settings tests to Playwright alone blocked all browser suites. Register
each new file in the suite, its browser project and the configuration inventory
in `tests/browser/suites.json` before running the owning suite.

## Session work

A workflow prompt looked like chat but only saved text. Test a real file through
the editor, Host storage and worker launch. Cover queued retries, recipe steps
and older clients that omit attachments when saving.

The Assistant access panel used checked boxes for restrictions and clearing
them granted access. Keep checked permissions positive in both full and
scoped views. Verify the saved native exceptions, computer mode and folder
permissions after toggling the whole list and reopening settings.

Workflow shortcut buttons contain both an illustration and an arrow. Test the
named button for keyboard access and target the SVG containing `use` for pointer
activation of the artwork. A generic SVG locator matches both.

The New automation dialog covered the page's assistant action. Place the
action inside the active dialog and verify a real click, then check that
returning from the assistant preserves the draft.

An interrupted planner reply let Resume submit the same job twice. Retry only
proven pre-dispatch failures. Reconcile unknown outcomes by job ID. Test both
paths across restart and verify that a lost follow receipt cannot rearm a
completed or unfollowed session.

An epic's children appeared as standalone chat tasks. SQL reads the stored field
`$.goalId` even though the task model exposes `epicId`. Test queries against a
persisted parent and child together.

Session fixtures with work controls enabled need a `QueryClientProvider` for
the session's work query. Exercise the visible row and notification together.

Older event runs can lack event metadata. Use the run's trigger before falling
back to current automation settings, or event rows can appear scheduled.

If Chromium reports `net::ERR_NO_BUFFER_SPACE` during fixture navigation, retry
the affected case with one worker before changing page readiness checks.

## Mail reader

Following the chat timeline to the bottom hid the sender and opening lines of tall
emails. Check the sender in a short viewport on first open and keep subsequent
scrolling under reader control.

## Releases

### Workspace changes missing from a release

- **What happened:** A local development build used a different checkout from the published desktop build. The release included the chat fixes but missed the workspace changes.
- **Rule:** Identify the checkout behind each requested surface, compare its working tree and branch with the release source, and verify the intended commits and representative files before tagging.

### A macOS update resets privacy grants

- **What happened:** The app and Host helpers were built with different
  signing identities. The Host cache could reuse the previous helper package
  after the signing configuration changed.
- **Rule:** Use one Developer ID identity for the app and helpers. Include the
  identity and signing script in the Host package cache key. Unlock a dedicated
  signing keychain on the worker with its private password file before packaging.

### A tag on a source whose package cannot start

- **What happened:** CI was green and the tag was pushed, but the packaged smoke
  found no proof. The packaged Host took over the old desktop data while it was
  only half converted, so the tagged version could never be published.
- **Rule:** When startup, data migration, the package smoke or the Host takeover
  changes, build locally and run `package-smoke.mjs --local-frozen` (see
  `releases.md`, "Local frozen-package acceptance") before tagging. CI does not
  run the packaged application.

### Host upgrade fails with "...ogram. Check the spelling of the name"

- **What happened:** A desktop started from PowerShell 7 passed its
  `PSModulePath` to the Windows PowerShell 5.1 Host installer, which then could
  not load `Microsoft.PowerShell.Utility`: `Get-FileHash` was "not recognized".
  The error record wrapped at the console width, so only its last fragment was
  shown.
- **Rule:** Start every `powershell.exe` with `PSModulePath` removed from its
  environment, and report a script's failure through a `try/catch` that writes
  `$_.Exception.Message` on one line instead of parsing the wrapped record.

### A stale candidate receipt

- **What happened:** `gh run download` into a folder that already held an older
  `candidate.json` failed with "file exists", and the folder still showed the
  previous version's receipt and digest.
- **Rule:** Download each candidate artifact into a new, empty folder, then
  check that `version` and `sha` in `candidate.json` match the tag before you
  copy `receiptSha256` into `release-publish`.

### One tag, the exact green source

- **Rule:** Tag only the full SHA of a CI run that is green as a whole. Never
  move or reuse a tag. If a newer commit carries only test fixes, tag the older
  green SHA rather than waiting for another run.

### A release package lost to a stalled download

- **What happened:** The macOS package job failed with "The operation was
  aborted due to timeout" because the Node runtime download from nodejs.org
  stalled for two minutes. The source was fine.
- **Rule:** Every network download in a packaging script retries a few times
  before it fails. When a package job fails on a download or timeout, read the
  log, then rerun only the failed job before you change the code.

### Host bundle exceeded the common-artifact file size cap

- **What happened:** Adding new UI locale catalogs pushed `bycoda-host.mjs` to
  54 MiB and `bycoda-host.mjs.map` to 76 MiB because `host/build.mjs` inlined
  every `src/shared/i18n/locales/*.json?raw` dynamic import, failing
  `release-common.mjs`'s 64 MiB per-file limit in `common-build`.
- **Rule:** Keep browser UI locale catalogs dead-code eliminated in
  `host/build.mjs` (`__BYCODA_HOST_BUNDLE__`) and guard `discoverHostInputs` and
  Host bundle output sizes under 64 MiB in `scripts/build/host-bundle-runtime.test.mjs`.

## CI

### A narrow activity dock loses the gap between counters on Linux

- **What happened:** The waiting count and outcome figures had only 1 px between them at 320 px with the Linux runner fonts.
- **Rule:** Reduce leading padding in the tightest docks. Measure the gap between the figures themselves on both themes, even when the page has no overflow.

### Message geometry still reserves space for the old action column

- **What happened:** A narrow message used the available width after actions began wrapping below it, but the test still subtracted 70 pixels.
- **Rule:** Assert both message insets and the chat reading width directly, alongside action alignment and horizontal overflow.

### The start of an end-anchored tab strip follows the font

- **What happened:** A test expected a code block's view switch to keep its start edge after changing tabs. The selected label is bold, so the strip's width changed by 0.86 px with the Linux runner font and passed on Windows.
- **Rule:** Compare the edge a control is anchored to. Its other edge moves with the font.

### A narrow session still expects Stop to disappear

- **What happened:** The integrated session test retained the earlier keyboard-only behavior after the compact composer made Stop visible.
- **Rule:** Check that Stop and Queue both fit with a draft at 320 px. Keep the separate Escape and draft recovery checks.

### Inbox badge fixtures age out of the seen history

- **What happened:** Fixed September records crossed the 90-day retention boundary. The badge test lost its baseline and failed even though muting still worked.
- **Rule:** Pin the test clock near the fixture dates when checking badge and mute behavior. Test expiry separately.

### A macOS stop checks the directory lease too early

- **What happened:** Shutdown removed `running.json` before the database closed. A single ownership check during that interval reported a failed stop.
- **Rule:** After an accepted stop, wait within the existing deadline for both the original record and the directory lease to be released before unloading the service. A replacement or unreadable record cannot confirm shutdown.

### A file test in the runner's temporary folder hits the link check first

- **What happened:** `tmpdir()` on macOS is behind the `/var` link, and on the Windows runner it holds a short `RUNNER~1` name. A computer-use test expected `EEXIST`, but the file command refused the redirected folder before it reached the disk. Linux and a local Windows computer passed.
- **Rule:** Resolve the temporary folder with the native `realpath` when a test passes its path to code that refuses links.

### A deadline passes between the scan and the next wake

- **What happened:** A summary retry was looked up with "later than now" after the pass had finished. A deadline that passed in between belonged to neither, so the thread never woke. A slow runner showed it as a missing second call.
- **Rule:** Look up the next deadline from the clock reading the last scan used, not from a new one. Read a rare timing failure as a possible lost wake before widening the test's timeout.

### A second tick arrived while the first one still held dispatch

- **What happened:** `publishing-tick.test.ts` started the next tick as soon as the first post was sent. On a slow runner the first tick had not released dispatch yet, so the next one was skipped and its post was never sent.
- **Rule:** Wait for the tick's `dispatched` callback, not for an effect in the middle of it.

### A best-effort write blocked every other write

- **What happened:** `command.test.ts` failed on different runners with "Host persistence is unavailable". Saving a device's last-seen time waits 200 ms for the lock. When a terminal command held it longer, that small failure put the whole database in the blocked state for three seconds.
- **Rule:** Run background writes through `withShortBusyTimeout`; its busy failures stay local. Do not label a failure that returns on another platform as a flake before the failing statement is known.

### A transaction that read first did not wait for the write lock

- **What happened:** `command.test.ts` kept failing with "Host persistence is unavailable" after the best-effort write was fixed. The usage ledger opened a `SAVEPOINT`, read, and then wrote. When a terminal command held the write lock, SQLite returned "database is locked" at once instead of waiting for `busy_timeout`, and every write was blocked for three seconds.
- **Rule:** Start a transaction that writes with `BEGIN IMMEDIATE` or, for a `SAVEPOINT` that may be nested, with a write. A longer `busy_timeout` does not help a transaction that has already read.

### A second desktop entry point duplicates the macOS property list

- **What happened:** The debug demo expanded `tauri::generate_context!` separately. Both expansions defined `_EMBED_INFO_PLIST` in the macOS test build.
- **Rule:** Use the shared `desktop_context()` function for each startup path. Check the macOS build even when Windows tests pass.

### A short composer test requires Send to be clipped

- **What happened:** The compact layout kept Send visible at 400 × 200, but the test required it to start outside the viewport. The notice stack had shrunk to a third of the Goal button, so keyboard focus could never reveal the whole button.
- **Rule:** Keep room for one row of controls in the notice stack. Focus Goal and Send in turn. Check full visibility, the preserved draft and the transcript position. Allow both controls to fit.

### Browser tests expect a disclosure for short errors

- **What happened:** The shared error notice began rendering short reasons directly, but several browser tests still waited for a Details button.
- **Rule:** Assert short reasons in the owning notice. Exercise the Details control with technical diagnostics that the notice actually discloses.

### A live scene loop depends on runner frame rate

- **What happened:** The scene rendered and collected lanterns in CI, but the lap assertion timed out. The scene caps the simulated time per rendered frame.
- **Rule:** Drive animation frames with the Playwright clock when asserting completion and reset. Keep the live rendering, reduced-motion and save/apply assertions.

### The scroll offset changes before the scroll event

- **What happened:** A browser test closed the Servers catalog after reading the new offset. On WebKit, it could close before the scroll event saved that offset.
- **Rule:** After setting a scroll position in a retention test, wait for its scroll event before leaving the view.

### Fixture timestamps make group order depend on the clock

- **What happened:** A voice work grouping test generated timestamps from the live clock, so the expected order changed when entries were created across millisecond boundaries.
- **Rule:** Use explicit timestamps and a fixed current time when asserting recency order.

### Mobile theme generation differs across platforms

- **What happened:** Windows and Linux emitted different final digits for
  some OKLCH color values. The committed CSS matched the Windows output
  and the Linux theme check failed.
- **Rule:** Round color channels consistently before writing the generated CSS.
  Keep the byte-for-byte check, and regenerate the CSS when theme inputs change.

### Staged lint timed out on the sidebar

- **What happened:** A broad UI change spent minutes reading indexed blobs on Windows.
  Then the staged lint subprocess hit its 30-second limit on the sidebar.
- **Rule:** Read staged blobs in bounded Git batches. Set lint's execution limit
  independently from formatting so a large file can finish on a busy machine.

### The UI folder alone is insufficient for CI selection

- **What happened:** A selector fixture found `.tsx` files in the Host's
  transitive import graph via feature entry points and lazy exports.
- **Rule:** Keep Host coverage for application TypeScript edits. Verify any
  narrower path rule against Host production and test imports and Rust embeds.

### macOS jobs that never get a runner

- **What happened:** GitHub's hosted macOS arm64 pool sometimes never assigns a
  runner. Such a job stays queued and is cancelled after 15 minutes ("job was not
  acquired by Runner"). Waiting cost hours, while a cancelled and re-requested job
  got a runner within seconds.
- **Rule:** If a macOS job has no runner after about 3 minutes, cancel the run
  and rerun only the failed jobs. Treat "the hosted runner lost communication"
  the same way and rerun once before investigating the code.

### A late failure blocks the whole rerun

- **What happened:** GitHub allows rerunning failed jobs only after the whole run
  has finished, so one flaky test late in a job delayed every retry until the
  longest partition ended.
- **Rule:** Fix a flaky test as soon as it fails once; do not rely on reruns.
  Rerun only failed jobs, never the full run.
  `ci-rerun.yml` does this once by itself and Check names the job that needed it.

### Failures hidden behind the first failed suite

- **What happened:** A browser partition runs several suites. Only the first
  failed suite of a job log was read, so 17 failures in two later suites stayed
  red for three more runs.
- **Rule:** List every failure of a failed job before fixing: search the whole
  log for numbered failures and for each "N failed" line, one per suite.

### Slow browser partitions

- **What happened:** A full run took 55 minutes. Browser partitions were
  balanced with month-old durations (26 to 44 minutes), and runners bound to a
  regional EC2 Ubuntu mirror spent 18 to 20 minutes downloading WebKit's system
  packages.
- **Rule:** When browser partitions differ by more than about 5 minutes,
  refresh `durationMs` in `tests/browser/ci-weights.json` from a green run's job
  logs. Keep the Azure mirror step in front of `playwright install --with-deps`.

## Tests

### Browser tests that read the page at a lucky moment

- **What happened:** Running four browser tests at a time exposed two old races.
  A test measured a server row after its click, but the details pane opens 240 ms
  later and narrows the row. Another read the composer draft with `toHaveValue`,
  which throws when the rich editor has replaced the textarea; that one had
  already failed four times in a month.
- **Rule:** Measure in the task that follows the event, not in the next Playwright
  call. Read a composer draft from the textarea or the rich editor, whichever is
  shown.

### A dead process id that is alive again

- **What happened:** A test killed a process and expected its lock to be free at
  once. Windows had already given the pid to a Git command of another test file,
  so the owner still looked alive.
- **Rule:** After killing a process, retry the step that needs its pid to be dead
  instead of running it once.

### Tests that only hang when a step is slow

- **What happened:** One test released a branch switch before the switch had
  started, so nothing ended it. Another froze the clock while an attachment scan
  ran; a scan slower than one slice pauses on a timer, which never fired. Both
  passed for months and timed out on busy Windows runners.
- **Rule:** Wait for the "started" signal before you release a step. When a test
  fakes `setTimeout` around real database or file work, set `shouldAdvanceTime`.

### A stop request that arrives when the run has just ended

- **What happened:** Stopping a work item failed with "This request belongs to a
  finished or replaced turn" when its run ended between the check and the cancel.
- **Rule:** After a refused cancel, read the run again and accept the stop when
  the run is already over.

### A derived directory cache lost stable views across shallow array copies

- **What happened:** Scoping a derived view by the project array rebuilt equal
  list snapshots when a consumer supplied shallow copies of that array.
- **Rule:** Key scoped caches by stable source objects and compare array contents
  by identity. Cover shallow copies, empty scopes and multiple computers; preserve
  the previous derived view when its rows have not changed.

### A transcript image test waits for images outside the viewport

- **What happened:** A browser fixture counted decoded images before their lazy loaders ran.
  Jumping to the last image left an intermediate placeholder outside the loading margin.
- **Rule:** Scroll each media frame into view and wait for its decoded image before taking
  a full-page capture or checking gallery navigation.

### A write made without waiting broke exact write and order assertions

- **What happened:** Authentication stopped waiting for the device presence
  write and moved to the read pool. Tests that snapshot `dataMutationVersion`
  saw that write (or an idle retention `DELETE`) land late, and a load test
  assumed that concurrent calls are admitted in the order they were sent.
- **Rule:** A write that matches no row does not move `dataMutationVersion`.
  Drain the writer with an empty `storeScope` before snapshotting it, and never
  assert which of two concurrent identical calls wins. A drain is not enough with a
  running Host server: its startup maintenance writes in several steps (social
  retention landed 2 ms after a snapshot). Compare the rows of the table under test.

### A parser time budget made a unit test depend on machine load

- **What happened:** CodeMirror stops parsing after a few milliseconds. On a busy
  runner the lint test read a partial tree, whose recovery just before the cut
  reported an error in valid code. The editor could show the same false error.
- **Rule:** Finish the parse in a fixture before asserting on its tree. Cover
  partial trees with a fake clock, never with real time.

### A verification that was finishing overwrote a Stop

- **What happened:** The verification read its task, then wrote the review state in a
  separate step. A Stop between the two was lost. Its older test also failed when the
  verification finished before the Stop reached the task.
- **Rule:** Recheck the stored status in the same transaction as a final task write.
  Hold the job in the test until the competing Stop has settled.

### UI and rendering changes reached `main` without their browser specs

- **What happened:** The plus button, inline media, advisor labels and the
  floating voice stage changed with updated unit tests only, so browser specs
  failed on `main`. Spreading return-to-window refreshes four per frame also
  broke the Sidebar `windowFocus` render budget, and a version bump without a
  changelog section failed the release notes tests.
- **Rule:** When a control, label or rendering schedule changes, search
  `tests/browser/` for its old name and run the owning suites, including
  `render-budget`. Add the version's changelog section in the bump commit.

### Work left uncommitted across sessions broke every repository gate

- **What happened:** Several sessions finished on the shared checkout and left
  their changes uncommitted, so ratchet regressions (compiler skips, test types,
  missing locale sources, UI drift, a stale Host contract manifest) piled up
  unseen until release. An ACP test also mocked `save`, which the install path
  no longer called, so the injected failure never happened.
- **Rule:** Before a session reports done, run the repository gates on its own
  change (`pnpm check:rules`, `check:types:tests`, `check:locales`,
  `check:host-contracts`) and regenerate the contract manifest with
  `check:host-contracts:write`. Inject failures at an I/O boundary
  (`writeFileAtomic`), never by mocking a method of the unit under test. A
  deliberate default or timing change (an error quiet window, ungrouped All
  sessions, a renamed fixture) updates the unit tests and browser specs that
  pinned the old behavior in the same change.

### A browser assertion expected icon metadata on a glyph

- **What happened:** The compact project button showed its waiting clock, but a
  test looked for `data-icon` on the shared `Clock` SVG.
- **Rule:** Assert the control's accessible state. When a test also needs to
  verify the glyph, use its rendered selector unless the caller supplies explicit
  metadata.

### A deadline timer appears after the fake clock moved

- **What happened:** A test advanced fake timers once, then waited for a second
  model call. The worker set its deadline after real database work, so on a slow
  runner the timer was created after the clock had already moved.
- **Rule:** When a fake timer follows real I/O, advance the clock inside the
  bounded wait for the outcome, with a short real delay in each turn.

### Settings layout sweep timed out

- **What happened:** The row wrapping test sent two Playwright calls for each
  sampled width and hit the test timeout on a busy machine.
- **Rule:** Sweep CSS layout widths inside one browser callback. Read geometry
  after each change to preserve the full range and precision of the assertions.

### A settled permission test missed a Settings re-entry flash

- **What happened:** The shared OS status store cleared its report when the last row closed. Reopening Settings rendered Unknown before the next native read resolved.
- **Rule:** Keep a confirmed report across subscriptions. In the regression test, inspect the first render after remount and count native reads.

### A file without an index baseline showed no hunks after the review layout wait

- **What happened:** Once the editor waited for the automatic review layout, it was built after the Git original had arrived. Construction applied the original only when it was truthy, so an untracked file's empty original never reached the inline diff.
- **Rule:** Treat an empty Git original as a real baseline (every line added); test for `null`, never truthiness.

### Automatic review layout builds two editors on open

- **What happened:** The automatic layout briefly selected an inline editor before measuring a wide review pane, then tore it down to construct the side-by-side editor.
- **Rule:** Resolve the first automatic width before constructing a review editor that can switch to split. Test that opening a wide review builds the pair without destroying an inline editor.

### A chat fixture skipped workspace status discovery

`paneHostFixture` renders the remote pane. To exercise workspace status for an
existing chat, set `remoteSessionStarted` and seed the session store with its
workspace identity or retained worktree path. The draft path reads creation
policy before a workspace has been selected.

### Live background checks

Changing every cell at once exceeded the reply pixel budget. Keep the grid
fixed and light only local groups. Group picker reload checks by scene family
so adding options keeps full persistence coverage within the test timeout.

### A transcript fixture had the wrong subagent approval and window state

A pending approval on a parent tool call renders an approval card. Model a
waiting subagent with a delegated child that holds the pending approval.
Return boolean native window state in animated fixtures. A generic mock array
is truthy for `is_minimized` and causes the real motion policy to pause.

### A source-only Host test started a build

- **What happened:** The Host test script ran its pretest hook and wrote a new local bundle before running the selected tests.
- **Rule:** When builds are outside the task, use `pnpm exec vp test run --config host/vitest.config.ts` with the source files. Run packaged smoke only with separate build authority.

### Standalone transcript export failed on a regular expression in its bundle

Preserve the JavaScript bytes when exporting a browser fixture as HTML. Raw script
text can contain a NUL in a regular expression, which the HTML parser replaces.
The standalone export decodes the compressed bundle before mounting its module.

### A standalone browser fixture could not start after the Vite+ migration

Use `pnpm exec vp build` and `pnpm exec vp preview` in standalone fixture servers.
The workspace exposes the `vp` executable, so `pnpm exec vite` fails before the browser starts.
Set Playwright's `webServer.cwd` to the checkout root when the server command uses
repository-relative fixture paths.

### The production boot check overrode the application root

The checkout root override prevented Vite from resolving scripts in the desktop
HTML entry points. Let the application Vite config set its root and override
only the output directory for the smoke build.

### Two browser fixture runs shared a port and an output directory

Wait for the previous run to exit before starting the same fixed-port fixture.
Give separate runs their own `--output` directory when keeping both sets of results.

### A transcript scroll check measured the initial history window

The transcript mounts a small window before expanding earlier history. Give the
expected turn count time to settle before asserting the reader's scroll position.
A streamed reply also renders after its Markdown is parsed off the main thread:
wait for the streamed text itself before taking a scroll position as the start.

### Inline code ran into the surrounding transcript text

The copy button forced italic and bold and its contents had no horizontal padding.
Code inside a link used a fixed caption size. Use the shared code chip with inherited
size and weight and an upright face. Check user and assistant Markdown in both themes.

### A layout check measured during a transition

The heading and refresh button were measured on different animation frames.
Wait for the control to become stable with Playwright's trial click before
comparing bounding boxes. Transcript scroll adjustments also moved a summary
between measuring its arrow and clicking it. Hit-test in one frame and use
locator-relative clicks so the target follows the row.

### A model-credit refusal fell through to generic failure

- Older summaries and the provider result both represented a model credit refusal as Failed.
- Exercise provider events and saved summaries with the same refusal. Show a usage warning and offer an available model through the existing picker.

### A tooltip name passed as visible status text

- **What happened:** A browser test found the accessible name of the stop icon while the status text was only visible on hover.
- **Rule:** When status copy must stay visible, assert the text in its intended region without opening a tooltip.

### Compact conversation rows lost their model details

- **What happened:** Stacked provider icons replaced a row's model label, and
  the new provider history preview omitted the model from the submitted turn.
- **Rule:** When moving row metadata into details, test the displayed model
  against the submitted turn and check the details from keyboard focus.

### Chat link parsing pulled in provider initialization

- **Symptom:** Link preview tests failed with `Cannot access 'recoveredListeners' before initialization`.
- **Cause:** The transcript URL parser imported an Inbox entry point that also loads authenticated
  providers and remote recovery.
- **Rule:** Keep link identity parsing in a dependency-free shared module. Resolve authenticated
  work-item details after activation through the Inbox model.

### Windows MCP fixture cleanup races a child exit

- **What happened:** An MCP integration test started a child in its temporary project.
  The Host closed its HTTP listener without releasing Hub children, so Windows
  held the working directory when cleanup ran.
- **Rule:** Drain Hub children in Host resource shutdown and release isolated
  probes in `finally`. Use bounded cleanup retries while Windows closes the child.
  The same holds for any test temp folder a finished job may still hold open:
  remove it with `rm(..., { maxRetries, retryDelay })`.

### A large commit on main without the integration gate

- **What happened:** A 540-file commit went to main without `check:preflight`
  or the affected tests. It added deep imports, a literal color, test type
  errors and unformatted files, and it left 32 web tests asserting the old
  behavior. The next release stopped until all of them were fixed.
- **Rule:** Let a PR's CI run the gates and all three systems before the change
  reaches main, and run the tests of every changed feature. When a change
  removes or renames behavior on purpose, update its tests in the same commit,
  including the browser specs and fixtures of that screen (`pnpm check:plan`
  lists them). Updating only the unit tests left 11 browser suites red in CI.
  A product fix made for a failing unit test is such a change too: restoring the
  model name in the row tooltip left the browser spec of that row red.
  A gate result printed through a pipe (`cmd | tail && git commit`) does not stop
  the commit; check the gate's own exit code.
  When a shared component's public JSDoc changes, regenerate the UI component
  catalog in that commit with `pnpm check:ui-catalog --write`.

### A new store read broke a hand-built fixture in a neighbouring test

- **What happened:** The environment snapshot started reading the provider
  defaults revision. Only the new test ran before the push. The subscriptions
  test builds its own partial store without a read scope, so every snapshot load
  failed in CI.
- **Rule:** When a runtime gains a store call or a dependency, run the test file
  next to each changed source file and give its hand-built fixtures the new call.

### Shared tool guidance changed without checking per-action contracts

- **What happened:** Host tests still expected startup to list MCP servers after
  it moved to Hub discovery. Removing the shared output warning also left
  `headless.close` without an untrusted-output warning.
- **Rule:** Assert the current discovery commands on the runtime channel that
  carries them. When removing shared guidance, check affected action descriptions
  for warnings that still apply. Keep new action descriptions specific enough to
  pass the catalog's 100-character minimum, including the action name.

### Coding-session inventory compared with the general catalog

- **What happened:** The advisor discovery test used the general catalog as its
  expected passive tool set. It omitted the new coding-session project list.
- **Rule:** Build expected discovery from the caller's catalog and role. Cover
  the coding-session and Room inventories separately when adding scoped tools.

### Asserting before background work finishes

- **What happened:** On slower macOS runners, tests checked state right after an
  `await` while the code under test still had work in flight. A steered message
  was still in the queue, and an MCP child was still listing its tools, so the
  hub evicted a different child.
- **Rule:** Wait for the observable state the assertion depends on, for example
  with `vi.waitFor` on a status, row or pending count. Never assume that
  background work, such as a handshake follow-up, a queue drain or a timer, ended
  with the call that started it. A UI test also waits for a control that appears
  only after a Host read resolves before it looks the control up. Do not fix
  these races with sleeps or longer timeouts.

Host startup rejection, Stop and real provider process tests can exceed their
polling windows while the turn settles. Use `engine.waitForRun` with the accepted
run ID before checking the settled status or transcript. Keep assertions about
immediate command acceptance before releasing any held startup work.
In queue lease tests, wait for the accepted run to settle before moving the
fake clock and wait for the fixture's next provider start after advancing it.
Polling with the same fake clock can time out before real checkpoint I/O finishes.
Account for the virtual time jump in the fixture's database watchdog too.
The SQLite worker answers on real time while the lease clock skips ahead.

### Task title typing exceeded the render budget

- **What happened:** The worker model and account picker received the whole
  draft and rendered again on every title edit.
- **Rule:** Pass the picker and description field stable props for their own
  fields and merge changes into the current draft. Verify title typing against
  the existing render budget.

### Host tests that failed only on a loaded runner

- **What happened:** Six Host tests failed on hosted runners and passed on a
  rerun. One read a job's activity as soon as the error report arrived, before
  the activity was written. One asserted that a database request waited less
  than 500 ms. One seeded 399 rows with one durable commit each. Two gave real
  work (a PowerShell process walk, a store commit) the default one-second or
  eight-second budget. One parked a child process on a promise that nothing
  referenced, so the parked call and its open file handle were collected and the
  child ended before the test killed it.
  Later a script test gave a Node child ten seconds to start, load the package
  script and exit; beside the other gates on a busy machine it timed out and
  blocked every push. The pre-push gate's own five-minute cap then cut off three
  ratchets that take almost that long beside other sessions' work.
- **Rule:** Assert order or count, never an absolute duration. Seed bulk fixture
  rows in one transaction. When a wait covers a real process or a durable
  commit, give that wait its own deadline and say why next to it. A deadline on
  a spawned process only guards against a hang, so size it for a loaded gate,
  not for the idle run. A child that
  must stay parked keeps its pending promise reachable, for example by holding
  the resolver in a timer callback.

### A killed process tree reported as still owned on macOS

- **What happened:** Host startup recovery killed an earlier command's process
  tree and then probed it. On macOS a process group that holds only unreaped
  zombies answers the probe with a permission error until the parent reaps
  them, and the recovery treated that first answer as final. The row stayed
  blocked although the tree was dead; Linux reports such a group as gone, so
  the test passed there.
- **Rule:** After a kill signal was accepted, a permission error from a liveness
  probe is not a result. Keep probing until the process is reported gone or the
  termination deadline passes, and report the permission error only then.

### Repeated full local runs

- **Rule (owner):** Do not run the full local suites again and again. Run the
  focused test that reproduces the defect, push, and let CI supply the
  cross-platform result. Rerun only the jobs that failed.

### Staged checks report existing violations in a touched file

- **What happened:** Staged lint checked an entire changed file and found
  existing effects without sync reasons and a direct date formatter call.
- **Rule:** Name the external state each existing effect keeps in sync. Read
  timezone metadata through the shared `dateTimeFormat` helper.

### Project scope fixture registered a missing directory

- **What happened:** The MCP Settings scope test registered a second project without
  creating its directory. The owner RPC rejected the scope before checking attachment data.
- **Rule:** Create each registered fixture directory used for project-scoped MCP
  Settings requests. Keep the missing-directory rejection in its own test case.

### Wired HTTP calls skipped scoped approval

- **What happened:** The wired route sent a write directly upstream. The owner
  never saw the approval prompt.
- **Rule:** Send wired HTTP tool calls through the scoped conversation gateway.
  A denial test must assert zero upstream writes.

### Sibling tools shared one React key

- **What happened:** Four LinkedIn tools in the Social account details used the
  same `key`. When the account refreshed, React mounted new copies and left the
  old rows on screen without updates. Browser tests clicked a dead copy and
  failed only on a loaded runner, where the refresh arrived after the dialog opened.
- **Rule:** Start each sibling's key with its own name. Read React's
  "two children with the same key" warning in a test log as a defect, and rerender
  with a refreshed object in the test of a component that keys its children.

## Local data and Git

### Long branch list covered the creation actions

- **What happened:** A virtualized picker applied the total row height to its scroll viewport, so branch rows painted over the footer.
- **Rule:** Reserve virtual row height inside the scrolling content. Check the picker and its footer with a list above the virtualization threshold.

### Default-branch distance shown as outgoing commits

- **What happened:** An untracked branch showed hundreds of outgoing commits. The Git index was comparing it with the remote default branch for pull request eligibility.
- **Rule:** Render incoming, outgoing, and upstream divergence only for an index with an upstream. Keep the default-branch comparison available to pull request checks.

### A repository Git refuses to trust

- **What happened:** "Could not record this turn's changes" appeared for a
  project that Git rejected as "dubious ownership".
- **Rule:** Report Git's ownership refusal as its own state with the trust
  action. Never run `git config --global --add safe.directory` for the owner;
  that is their decision.

## Sessions

### Antigravity dropped counters on partial updates

A final response with only an output count erased the earlier input and cache
counts or triggered a redundant local read. Merge reported fields within each
ACP turn or stream step, reset at the next turn, and test a partial final update.

### Multiple inline file arguments became one transcript link

- **What happened:** A test command formatted as one inline code span got one
  file link for the whole command. Only its final file could be opened.
- **Rule:** Detect separate file arguments before rendering inline file links.
  Test each click target and preserve standalone paths containing spaces.

### Browser input rejected after the page changed

- **What happened:** The Host rejected input tied to an old document. The desktop
  preview stayed locked even after it received a frame from the new document.
- **Rule:** Refresh the frame after an explicit stale-input rejection and discard
  queued input from the old frame. A timeout still requires explicit recovery.

### Device video outlived its control connection

- **What happened:** The Devices panel kept displaying video after an input
  request failed with a Host connection error. Control stayed disabled because
  video playback prevented the capture that could verify recovery.
- **Rule:** While Live view is on, check the Host control connection with a
  fresh still capture after a connection failure. Keep the lease gate and leave
  decisions about repeating failed actions to the user. Use fake timers in tests
  that assert the manual-capture state before the next live refresh.

### Live views treated silence and new input as a lost picture

- **What happened:** The Devices panel restarted its video when no picture followed
  an input within 500 ms, although an unchanged screen sends none. It then showed
  **Last frame** over still captures that took up to six seconds. The Browser panel
  dropped frames whose `navigationId` was older than the latest input, and the Host
  read frames that it could not send, so a page could stay on an old picture.
- **Rule:** Ask the source whether it has a newer picture before restarting a quiet
  stream. Match live frames by document, not by input state. Never advance past a
  frame that was not shown or sent.

### A Host update left an open conversation on a project alias

- **What happened:** The local index listed the same conversation from two
  registered spellings of one Windows folder. A late alias list supplied the
  wrong project ID, and the conversation refresh compared the saved folder's
  spelling literally before asking the Host to verify it.
- **Rule:** Keep the Host summary's project ID across equivalent list scopes.
  Compare path spelling with the shared project path helper and require the
  owning Host to confirm that both registered folders resolve to one project.

### Startup read pressure after a local Host upgrade

- **What happened:** A local session list was refused as busy after the
  restarted Host answered. Local recovery also woke views for other machines.
- **Rule:** Retry temporary index read failures within their own scope, keep
  existing rows after a partial refresh and wake only the recovered Host's
  views. A lifecycle probe cannot verify the authenticated transport or data.

### An idle Host kept a database thread busy

- **What happened:** The desktop's lifecycle status probe, about once a second,
  counted running sessions in `sessions`. Its status columns sit after the full
  snapshot, so every probe read every snapshot's overflow pages: one reader thread
  at 10â€“20% of a core while nobody used the app. A session-search index of one long
  conversation also held the writer queue for 2.5 s after start.
- **Rule:** Frequent or periodic reads use `session_state` (or another narrow table)
  and an index, never columns of `sessions` beside its snapshot. One queued writer
  operation stays near 50 ms: split bulk index or cleanup work into short
  transactions and keep the visible state consistent between them. To find such a
  read, sample per-thread CPU of the Host and trace the store workers' statements.
  Exercise committed reads with a writer deliberately held. Keep filesystem
  checks outside that writer. Mirror only changed turns and batch small CLI logs
  with their scan offsets so that a failed transaction remains replayable.

### A reattached window exhausted the live subscription limit

The same window label could become active again before the worker observed
its removal. Bind each subscription to the consumer lifetime, retire stale
members before admitting replacements and count pending closes against capacity.
Test immediate reattachment and late open replies with all slots occupied.

### Existing conversation lost its account marker

- **What happened:** A conversation on the Host's original CLI profile had no
  checked account after the owner set a named default.
- **Rule:** When filtering account offers, keep the existing provider thread's
  ready CLI profile visible. If its profile is missing from the available list,
  show that state and let the owner choose an available account. New drafts
  without a selected profile show the Host's offers with no selected row when
  the implicit account is absent.

### Local Host recovery hidden by a cached discovery failure

- **What happened:** After an update the Host answered on loopback, but the desktop could keep returning an earlier discovery failure for up to five minutes. Tab restore retried the layout file without rechecking the saved conversations on the Host.
- **Rule:** Discover the local Host through the authenticated lifecycle probe on each lookup. Before reloading a window whose session verification failed, verify the saved session references again.

### Work lost to a provider limit

- **What happened:** A weekly provider limit stopped the agents in the middle of
  a release.
- **Rule:** During long release or integration work, keep a short state file
  under `temp/local/<id>/` with the next step and the exact IDs it needs, so
  another session can continue without repeating work.

### Advisor failure reason lost in the transcript

- **What happened:** The Claude Advisor row showed a failure without its cause. Claude can return the reason in `content.error_code` without any result text.
- **Rule:** Carry a structured Advisor failure through to the saved tool result and show its reason on the row. Keep a failed consultation distinct from a call that returned no answer.

### MCP profile fixture cleanup on Windows

- **What happened:** A stdio fixture used the selected project as its working
  directory. Synchronous removal blocked the event loop while the child was
  stopping, then failed with `EPERM`.
- **Rule:** Stop the Hub and await retryable asynchronous removal of the
  isolated fixture directory so process cleanup can finish.

### Bundled tool tests used retired entry points

- **What happened:** Release CI sent `/rpc` to an MCP-only child relay and
  passed action names directly to the bundled CLI. The relay returned 404 and
  the CLI refused the commands before dispatching their inputs.
- **Rule:** Exercise session child grants on their MCP routes. Test bundled CLI
  actions with `call` and a Hub action ID, including forged identity inputs, so
  the test reaches the intended authority check.

### A new optional field on session rows broke installed phones

- **What happened:** Linked pull request summaries were added as an optional key
  of the `sessions.list` row. Installed mobile builds parse every typed result
  with the strict schema of the desktop revision they are pinned to, so one
  linked pull request made the whole project list unreadable (`unrecognized_keys`).
- **Rule:** A schema a released client parses strictly (a method result, a
  subscription payload, a queue row) never gains a key or an enum value. Put new
  data in a new capability-gated method, or in the open JSON of a session or
  block, and let the client derive what it shows. `released-wire.test.ts`
  compares every result with `generated/released-results.json`; refresh that
  file with `check-host-contracts.mjs --freeze-released <revision>` only when a
  mobile build with a new parent revision ships.

### File identity checks collapsed 64-bit Windows NTFS inode numbers

- **What happened:** `browser-upload.test.ts` failed on Windows CI because `stat()` returns
  `ino` as a JS `number`, rounding adjacent 64-bit NTFS `FileIndex` values above
  `Number.MAX_SAFE_INTEGER` to the same float so `sameFile(a, b)` returned `true`.
- **Rule:** Pass `{ bigint: true }` to `stat` / `lstat` / `handle.stat` whenever comparing
  `dev` and `ino` for file identity.

### Cold Windows `ssh -G` timed out before resolving the primary host-key alias

- **What happened:** `remote_ssh::tests::a_machine_with_two_addresses_dials_the_one_that_answers_first`
  failed on `windows-latest` because the first `ssh.exe -G` lookup hit the 5 s cap under parallel
  test load, leaving `host_key_alias` as `None` while the subsequent warm reachability probes passed.
- **Rule:** Reuse the primary target's `ssh -G` config dump between candidate alias resolution and
  reachability probing, and give unbounded Windows `ssh -G` lookups a 10 s default cap while still
  honoring any explicit reconnect deadline.

### The streaming render budget depended on the speed of the runner

- **What happened:** The fixture sent text on a 15 ms timer, so a runner that drew more
  frames in the same time counted more renders. `streaming` measured 12,257 against a bound
  of 12,141 on one run and 10,677 on another with identical UI code.
- **Rule:** In a render budget, count a fixed number of updates. Send the next one after the
  previous one was applied instead of after a delay. Do not raise the bound.

### A strict browser locator met the previous draft's buttons

- **What happened:** `attachment-cards.spec.ts` replaced a draft that names one skill twice.
  The action layer follows the field one frame later, so the locator still matched two
  buttons. Playwright reports a strict mode violation at once instead of retrying.
- **Rule:** When a change removes duplicates that the locator matches, first wait with
  `toHaveCount(1)`, which retries, and then assert on the element.

### A second Start paused the crew that the first one had just launched

- **What happened:** `crew-lifecycle.test.ts` failed on slow Windows runners with the task
  `running` and its run `paused` without an error. The second Start wrote the queued task, the
  launcher read the new `updatedAt` as a changed task and stopped the crew, and the next pass
  adopted the stopped run. Longer waits in the test only hid it.
- **Rule:** After an awaited launch, compare what the launch depends on, not `updatedAt`. When a
  launched execution is stopped, drop its identity so that it cannot be adopted again. A test
  that stays stuck for its whole deadline is a product bug, not a slow runner.

### WebKit and timing checks failed every scheduled run

- **What happened:** Pull requests run Chromium only, so three WebKit assertions stayed red in the
  scheduled run: a half-pixel tile height, a classic scrollbar's width and the harmless
  `ResizeObserver loop` notice. `ledger-perf.test.ts` counted a one-time migration as scan time,
  and `runtime.test.ts` counted unrelated settings reads as queue polling.
- **Rule:** Allow for the scrollbar and for half pixels in layout checks, measure each phase of a
  benchmark on its own, and match the statements that a polling check is about. Read the
  scheduled run's failures; a green push does not cover them.

### An agent that started held the output of a finished Git command

- **What happened:** Agents and Git commands were created on two worker threads. On Windows a
  child inherits every inheritable handle that is open at that moment, so an agent kept the pipe
  of a `git status` that another thread was creating. The command had ended, but the checkpoint
  waited for its 15 second deadline, and agents started 10 to 65 seconds late on a busy PC.
- **Rule:** Every worker that creates processes uses `launchQueue` with `launchWorkerData`, so
  that only one is created at a time. When a command "hangs", compare its `exit` with its `close`.

### The launch lock did not cover the main thread

- **What happened:** The fix above covered the two worker threads only. MCP servers, started
  beside an agent on the Host's main thread, and three desktop helper workers still created
  processes without the lock. A child that got the pipe of a finished `git config` this way made a
  turn wait 51 seconds for its checkpoint, which then failed, and nothing told the owner that the
  turn ran without an undo point.
- **Rule:** A lock against handle inheritance covers every thread of the process, the main one
  included. A finished Git command never waits long for a pipe that somebody else holds. Whatever
  a turn waits for has one bound and says so in the conversation when it failed.

### A process that was exiting made the Windows job lose its proof

- **What happened:** `exited_members_release_their_handles_and_retirement_stays_verified` failed
  now and then with `member capture incomplete before resume`. While a member exits, Windows still
  counts it as assigned but no longer lists its PID. The supervisor took that short state for a
  lost member for the rest of the job, and a real start could be refused for the same reason.
  Pinning the test to two cores failed 2 of 25 runs.
- **Rule:** Read a snapshot whose counts disagree again, within a bound, before calling it lost
  coverage. Reproduce a flaky process test on two cores before changing the test.

### A test that wanted two commands to overlap failed on the fast runner

- **What happened:** `checkpoint-git-files.test.ts` was written on a PC where Git needs a second to
  start. On Linux `git add` ended before `git status` had begun, so the two never overlapped. In
  `launch-queue.test.ts` a worker posted its result just before it released the lock that the test
  then read.
- **Rule:** Assert the order that matters ("the add does not wait for the status"), not an overlap.
  Hold the other step until the event the test is about, and send a result after its cleanup.

### Two browser listings gave the same test different line numbers

- **What happened:** `browser-ci.test.mjs` started several Playwright listings at once. On an empty
  transform cache one of them reported the line of the compiled code (1075 instead of 844), so the
  comparison of the slices failed on some runs.
- **Rule:** Compare cases of listings that run together by file, title and project, not by line.

### Host tests that hit a time limit on a slow Windows runner

- **What happened:** One shard ran two to four times slower than the others. Tests hit the 30
  second limit, the one second of `vi.waitFor` and a 15 second product limit, though nothing hung.
- **Rule:** On CI a limit only ends a hang: 120 seconds for a test and 20 for `vi.waitFor`, both set
  in `host/vitest.config.ts`. Do not raise limits per test; pass a product limit in as an option.

### Git reported success without output on a busy PC

- **What happened:** `build-info.test.mjs` failed with "Git identity is unavailable" only beside
  other gates. Git took 12 seconds to start, and at the 15 second limit Node closed its output just
  as Git ended by itself, so `execFile` resolved with an empty string. An empty `git status` would
  have recorded a changed checkout as clean.
- **Rule:** Where an empty answer has a meaning, treat one that reached the time limit as failed.
  Give Git a limit that only ends a hang.

### A path below a file has another error code on Unix

- **What happened:** Windows reports `ENOENT` for `folder/inner.txt` after a file took the place of
  `folder`; macOS and Linux report `ENOTDIR`. The checkpoint handled only the first, so such a turn
  failed there, and the new test passed on the PC where it was written.
- **Rule:** Use `isMissing` from `host/workspaces/workspace.ts` when a path from Git may be gone.

### A layout check measured a slider that was still moving

- **What happened:** `presented-catalog.e2e.ts` read `scrollWidth` right after the first paint. On a
  slow runner the slider thumb was still on its way, and Chromium kept the wider scroll area.
- **Rule:** Measure layout with reduced motion, or after the movement has ended.

### The HTTP answer lost the code of a refusal

- **What happened:** The terminal command queues its message when a turn starts just before the
  send. It checks for `COMMAND_BUSY`, but only the live channel sent that code, so over HTTP the
  command ended with "This session is already running". A nightly test hit this race once.
- **Rule:** A caller that checks a refusal code needs a test through its real transport. Force the
  race by starting the turn between the two reads instead of waiting for a slow runner.

### WebKit missed a confirmation that shows for two seconds

- **What happened:** `transcript-attachments.spec.ts` first checked that the error was gone and only
  then looked for "Copied". On a slow runner the label had already changed back.
- **Rule:** Start waiting for a short-lived state before the action that shows it.

### New desktop tests passed on Windows and failed on the other systems

- **What happened:** One test let the real macOS tell it the bundle IDs of its made-up app list.
  Another mocked the native foreground query, which Linux answers from the window list instead.
- **Rule:** A test of system code sets the platform and passes every system call in. For a new
  branch per platform, add a case that forces each one.

### Two first reads of a state file dropped a new row

- **What happened:** `DelegationStore` read its file whenever its rows were still unset. Two callers
  at once read it twice, and the second answer replaced the rows, including one just added. A test
  failed once on a fast runner; 200 repeats showed it every time.
- **Rule:** Keep the promise of the first load and share it. Before rerunning a job, repeat the
  failed test with `--repeats 200`.

### A fixture said it was ready before its child had started

- **What happened:** The inherited-pipe test in `fs.rs` read "ready" from the process that starts
  the pipe holder, not from the holder. On a slow Windows runner the holder's first output came
  after the deadline, so the reader stopped early and the test failed.
- **Rule:** The process a test depends on reports ready itself, after its last other output.

### A frozen clock fell behind the real time of a file

- **What happened:** An attachment test froze its clock, wrote 1,000 claims and then uploaded a
  file. The file got the real time. When the claims took over ten seconds, the file was still too
  young to be removed and the test failed.
- **Rule:** When a test compares its own clock with a file time, set the clock from the real time
  after the file is written.

### One open request or model probe held an update until the forced exit

- **What happened:** A stopping Host waited without a limit for open HTTP requests and for proof
  that a model probe had ended. Several updates took the full 45 seconds, ended without closing the
  database, and the log said only "requests".
- **Rule:** Every wait in the shutdown path has its own limit below `HOST_SHUTDOWN_DEADLINE_MS` and
  names what it waited for. Only processes that run no conversation may be given up.

### Two computers updated the same Host at once

- **What happened:** The app on a Windows PC and a Mac connected to it over SSH installed the same
  release there. The second installer gave up after 30 seconds and showed a failed update, although
  the first had finished it.
- **Rule:** Losing an installer lock is a wait, not a failure. After the wait, look at the installed
  version again before replacing anything.

### A changed limit was tested only in the file with the same name

- **What happened:** The number of background Git reads per machine fell from four to two. The test
  next to the hook was updated, but a second test file of the same hook still expected four, and
  only CI ran it.
- **Rule:** After changing a limit or default, run every test file that imports the module, not only
  the one with its name.

### A test compared the order of messages from two ports

- **What happened:** A test expected a cancelled child to report before five others had started.
  Each child reports on its own `MessagePort`. On a fast Mac all reports arrived at once and the
  main thread read them in another order.
- **Rule:** Messages keep their order within one port only. Check order where it is decided, here in
  the launch queue, and check only the outcome across ports.

### A test counted on every job packet from Windows

- **What happened:** The guardian publishes a receipt only for a verified retirement, which needs
  every process packet of the Windows job. Windows documents these as best-effort. One parent-death
  run on CI got no receipt within 15 seconds and failed, and the second try passed. A dropped packet
  is the likely cause; the run kept no proof of it.
- **Rule:** A test of a best-effort signal repeats the whole scenario up to three times and fails
  only when every run misses it. A wrong receipt still fails at once.
