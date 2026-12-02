# Failure log

Mistakes that already cost time in this repository, each with the rule that
prevents it. Read this before release, CI, test and migration work. When a CI
run, release, test or owner-reported regression fails for a new reason, add one
entry here in the same change as the fix. When it repeats a known reason,
sharpen the existing rule instead of adding another entry. Keep entries short: what
failed, why, and what to do. No session logs, SHAs or run IDs.

## Releases

### A tag on a source whose package cannot start

- **What happened:** CI was green and the tag was pushed, but the packaged smoke
  found no proof. The packaged Host took over the old desktop data while it was
  only half converted, so the tagged version could never be published.
- **Rule:** When startup, data migration, the package smoke or the Host takeover
  changes, build locally and run `package-smoke.mjs --local-frozen` (see
  `releases.md`, "Local frozen-package acceptance") before tagging. CI does not
  run the packaged application.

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

## CI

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

### Slow browser partitions

- **What happened:** A full run took 55 minutes. Browser partitions were
  balanced with month-old durations (26 to 44 minutes), and runners bound to a
  regional EC2 Ubuntu mirror spent 18 to 20 minutes downloading WebKit's system
  packages.
- **Rule:** When browser partitions differ by more than about 5 minutes,
  refresh `durationMs` in `tests/browser/ci-weights.json` from a green run's job
  logs. Keep the Azure mirror step in front of `playwright install --with-deps`.

## Tests

### A large commit on main without the integration gate

- **What happened:** A 540-file commit went to main without `check:preflight`
  or the affected tests. It added deep imports, a literal color, test type
  errors and unformatted files, and it left 32 web tests asserting the old
  behavior. The next release stopped until all of them were fixed.
- **Rule:** Run `pnpm check:preflight` and the tests of every changed feature
  before committing to main, as AGENTS.md "Integration" requires. When a change
  removes or renames behavior on purpose, update its tests in the same commit,
  including the browser specs and fixtures of that screen (`pnpm check:plan`
  lists them). Updating only the unit tests left 11 browser suites red in CI.
  A gate result printed through a pipe (`cmd | tail && git commit`) does not stop
  the commit; check the gate's own exit code.

### Asserting before background work finishes

- **What happened:** On slower macOS runners, tests checked state right after an
  `await` while the code under test still had work in flight. A steered message
  was still in the queue, and an MCP child was still listing its tools, so the
  hub evicted a different child.
- **Rule:** Wait for the observable state the assertion depends on, for example
  with `vi.waitFor` on a status, row or pending count. Never assume that
  background work, such as a handshake follow-up, a queue drain or a timer, ended
  with the call that started it. Do not fix these races with sleeps or longer
  timeouts.

### Repeated full local runs

- **Rule (owner):** Do not run the full local suites again and again. Run the
  focused test that reproduces the defect, push, and let CI supply the
  cross-platform result. Rerun only the jobs that failed.

## Local data and Git

### A repository Git refuses to trust

- **What happened:** "Could not record this turn's changes" appeared for a
  project that Git rejected as "dubious ownership".
- **Rule:** Report Git's ownership refusal as its own state with the trust
  action. Never run `git config --global --add safe.directory` for the owner;
  that is their decision.

## Sessions

### Local Host recovery hidden by a cached discovery failure

- **What happened:** After an update the Host answered on loopback, but the desktop could keep returning an earlier discovery failure for up to five minutes. Tab restore retried the layout file without rechecking the saved conversations on the Host.
- **Rule:** Discover the local Host through the authenticated lifecycle probe on each lookup. Before reloading a window whose session verification failed, verify the saved session references again.

### Work lost to a provider limit

- **What happened:** A weekly provider limit stopped the agents in the middle of
  a release.
- **Rule:** During long release or integration work, keep a short state file
  under `temp/local/<id>/` with the next step and the exact IDs it needs, so
  another session can continue without repeating work.
