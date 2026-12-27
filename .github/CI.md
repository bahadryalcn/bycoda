# Continuous integration

`CI` runs on pull requests, pushes to `main`, and manual dispatches. The final
job is named **Check**. Individual job success, a dependency cache hit, a fixture
screenshot, or a package build is not full CI or installed-app acceptance.
CI has read-only repository access, nonpersisted checkout credentials, and actions
pinned to verified commit SHAs. It does not publish releases, install on developer
machines, or run paid providers.

## Selection and ownership

`scripts/checks/ci-changes.mjs` owns the shared local/CI decision. Git merge-base
and a NUL-delimited diff include deleted paths and both sides of renames. Local
selection also includes untracked, nonignored source. Unknown inputs or unavailable
history select full coverage. A main push diffs against the fetched tip before the
push (a new branch or force push has none and selects full coverage); manual CI
always selects full coverage. only explicitly irrelevant jobs may skip. New PR commits and routine `main` pushes cancel older runs on the same ref;
`release/**`, `merge_group`, `schedule` and manual runs retain independent non-cancelling runs.

| Job                | Scope and evidence                                                                                                                                                                    | Selection                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Changes            | Source SHA, boolean gates and shard matrices                                                                                                                                          | Always                                                        |
| Repository hygiene | Ignored-file policy, issue-label fixtures, format, locale, feature-skill, theme-color, UI-drift, code-structure and UI-catalog checks, and the baseline guard (full-history checkout) | Always                                                        |
| Lint baseline      | The lint debt and code invariants ratchets (`pnpm lint:baseline --invariants`) from one oxlint pass; a pull request lints its changed files, or everything when a lint input changed  | Always                                                        |
| Web                | Six shards: Vitest JSON, package boundaries, TypeScript and the test-file type ratchet                                                                                                | Shared source/native parity, fixtures, common inputs          |
| Web boot           | Production Vite build and mount of the web entry, with its boot receipt                                                                                                               | Same as Web                                                   |
| Host               | One file per core; Linux 4 all + macOS 2/Windows 8 platform-specific on PR/main, full integration (macOS 2/Windows 6) on release/merge_group/schedule/manual                          | Application/Host and common inputs                            |
| Native (`check`)   | Rust format, Clippy and tests on three OSes                                                                                                                                           | Native/shared embedded inputs and common inputs               |
| RPM                | Fedora/AlmaLinux build/Requires plus clean AlmaLinux install/loader check                                                                                                             | Native/package and common inputs                              |
| Scripts            | Maintained Node fixtures recursively under `scripts/` and `.github/scripts/`                                                                                                          | Shared source read by helpers, harness/tooling/support inputs |
| Python             | Local-update fixtures/logs on Linux and Windows                                                                                                                                       | Local updater or common inputs                                |
| Browser            | Complete fixture-owner inventory and isolated Chromium smoke, split over three runners on pull requests                                                                               | UI/assets/Host-dependent fixtures and common inputs           |
| Check              | All required jobs/variants and exact-source evidence                                                                                                                                  | Always, including failures/cancellation                       |

Changes touching only Web unit tests or desktop CSS under `src/app`,
feature `ui` folders, `src/shared/ui` or `src/styles` run Web, Browser and Scripts
(skipping Host). Changes touching only `host/**/*.test.ts` run Host; Host production
code runs Host and Scripts plus only the inventoried Web/Browser/Native consumers it affects.
Merge-queue, nightly `schedule`, `release/**` and manual runs retain full cross-OS and WebKit coverage. A repository graph check
covers transitive Host imports (including tests) and Rust embeds. Native and
RPM also run for inventoried native inputs. Mobile has its own CI.

On a pull request, the Web and Host shards run only the test files that the change can
affect. `scripts/checks/affected-tests.mjs` selects them from the quoted paths and imports
of every source file. Tests that find repository files at run time always run. Shared
configuration, tooling under `scripts/`, an unknown input or an unavailable base selects
every file. All shards, type checks and evidence stay required. Pushes to `main`, release
branches, the schedule and manual runs never use the selection and run every file, so
`main` finds a dependency that the selection missed. To run every test for a branch, start
CI manually on it.

The Scripts job runs `pnpm eval:check` and `pnpm eval:offline:bun`. Check
requires the resulting JUnit XML report. The offline evals use isolated modules
and randomized test order, and the reported seed can reproduce that order.
These are deterministic model-behavior grader/schema fixtures, with no provider
calls. Context/transport byte measurements and static usage remain advisory;
see [quality tooling](../docs/reference/quality.md).

## Dependency setup

`.github/actions/setup-deps` takes explicit `node-version`, reads exact pnpm from
`package.json#packageManager`, and installs with `--frozen-lockfile --prefer-offline`.
`install: "false"` supplies Node without installing pnpm/JavaScript dependencies.
The pnpm store key includes namespace, OS, architecture, Node, pnpm, manifest/lock/
workspace files, `.npmrc`, `.pnpmfile.cjs`, and patches. Fallback cache restores
reusable downloads; installation still validates the lockfile. Checkouts do not
share whole `node_modules` or mutable build output. Every job uses Node 26.13.1, matching `.nvmrc`. Cargo caches remain separate, with native/RPM
cache writes restricted to main. No remote test-result cache is enabled.

## Local entry points

Heavy trusted Windows jobs can opt in to a dedicated isolated runner with
`BYCODA_WINDOWS_SELF_HOSTED=true`; PRs remain hosted. Provisioning, machine-owned
admission, shared queue semantics, warm cache paths, manual preflight and fallback
are defined in [Windows runners](../docs/reference/windows-runners.md). Source
implementation does not establish that a registered online runner exists.

| Current entry                                                            | Contract                                                                                          |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `node scripts/checks/check-local.mjs`                                    | Plan only; starts no tests, builds or services.                                                   |
| `node scripts/checks/check-local.mjs --run`                              | Changed-file format/lint and changed/adjacent tests; default 12 test files, 120 seconds per step. |
| `node scripts/checks/check-local.mjs --base <ref> --max-tests 8 --run`   | Explicit merge-base and bounded local test selection.                                             |
| `node scripts/checks/check-local.mjs --scripts --run`                    | All maintained Node script fixtures, with no app build/install or paid provider.                  |
| `node scripts/checks/check-host-test-shards.mjs 6`                       | Complete/disjoint Vitest partition discovery; does not execute modules.                           |
| `pnpm test:host --shard=1/6`                                             | One Host shard, including its existing typecheck/build prehook; not full Host acceptance.         |
| `node scripts/checks/browser-test-inventory.mjs --check`                 | Verify every browser spec has one documented owner.                                               |
| `node scripts/checks/browser-tests.mjs --suite smoke --project chromium` | Isolated browser-fixture smoke with explicit evidence.                                            |

The bounded runner uses installed tool binaries and never installs dependencies.
Adjacent Host tests omit the prebuild hook; missing fixture artifacts cause an
honest failure. Deleted files still select CI dependents. Failed Git detection
selects full CI requirements, but bounded local success does not mean those suites
ran. Each local step has a deadline and stops only its owned process tree on timeout.
Optional reports use `--report temp/verification/<id>/local.json`.
See [the testing guide](../docs/reference/testing.md) for legacy command scopes and separate
acceptance lanes. Do not repeat a successful suite/typecheck via another alias
without a relevant change or unresolved failure.

## Evidence and the final Check

Each attempt of a selected job uploads a bounded JSON manifest in a unique `ci-evidence-*`
artifact: source SHA, GitHub run/attempt, job/variant, result and required report
files. Raw test JSON, Python logs, browser traces/screenshots stay in separate
artifacts. Browser receipts explicitly say `browser-fixture`; source, completion
time and exit code are validated.

`scripts/checks/ci-results.mjs` reads manifests as regular JSON data, never code.
Check rejects failed/cancelled/missing jobs, unexpected skips, missing successful
variants, duplicates, invalid metadata and foreign/stale SHA/run/attempt evidence.
Skip passes only with an explicit false change gate. Docs-only PRs still receive
Changes, Repository hygiene, Lint baseline and Check. A download error cannot turn missing required
evidence into success. Branch protection/rulesets must separately require the
intended Check after delivery; YAML alone does not configure repository policy.

`ci-rerun.yml` gives failed test jobs one second try. It acts when the first attempt of
a push or pull request run of this repository ends with one or two failed test jobs and
no failed static gate, and only while that commit is still the tip of its branch. It
runs default-branch code and names the failed jobs in its summary. Check then prints a
warning for every job that passed only on the later try: fix that test. A second failure
stays red.

Merge queue candidates run CI on `merge_group.checks_requested` with every
change gate enabled, including the full browser matrix. Check rejects any
disabled gate on that event, even if the selector and test jobs agree to skip it.
The repository merge queue must require the aggregate Check before selective PR
tests can become the only feedback on the pull request.

CI uses the workspace-pinned tsrs for application, package, Host, evaluation
and browser types, including the test type ratchet. Web checks application
and portable core types before running Vitest. The offline eval test runner
uses Bun 1.4.5, pinned in `.github/actions/setup-bun`.

With the same Bun version on PATH, local equivalents include
`pnpm host:build:bun`, `pnpm eval:offline:bun`, `pnpm eval:check:bun` and
`pnpm test:packages:bun`. The core, account contracts, and desktop packages also
expose `typecheck:bun` through their pnpm filters.

`pnpm format:bun` and `pnpm format:check:bun` share the repository formatter
configuration with Vite+. Repository hygiene and Lint baseline still use Vite+
for the required formatter and lint ratchet.

## Release performance and retained coverage

The required Changes job only selects work, because every other job waits for it.
Repository hygiene checks shared schemas, headless boundaries and Rust formatting
in parallel with the test jobs, and Lint baseline runs beside it. Check requires all
three to pass even if all downstream evidence is available.

Web Vitest runs as six jobs. All must publish exact-source test evidence.
Shards also own static checks, so none of them waits for another: shard 1
workspace boundaries, shard 3 application and package types, shard 4 the test
type ratchet. The production web build and mount run in
the Web boot job, and the final Check requires its boot receipt.

The pull-request Browser smoke is one spec file, so three jobs each run one
Playwright slice of its test cases (`--case-shard`, which sets `--shard` and
`--fully-parallel`). Fixture ownership and browser config types run on the first.
Check requires the receipt of every slice.

On CI a browser suite runs four tests at a time, also from one spec file, with twice
the local time limits. A spec must not depend on another test of its file. The
`render-budget` suites stay at one test at a time because they measure the page.

Host Linux runs the complete scope. macOS/Windows run
`BYCODA_HOST_TEST_SCOPE=integration`: only unchanged, explicitly reviewed portable
runtime graphs are omitted there. The LF-normalized source hashes in
`scripts/checks/host-portable-tests.json` make any changed/missing graph fall back
to all-OS integration coverage. New tests also default to integration. The shard
checker proves disjoint/full selection and isolated files. On CI each core of the
runner takes one Host file at a time, longest first (`hostRunnerCores`).
`host-test-environment.mjs` uses the installed Vitest sequencer to install Chromium
only for shards containing real Playwright consumers. Runtime caches never cache
test success. The Windows self-hosted heavy lane remains serial by design.

CI assigns Vitest files to shards using measured durations for Web and each
Host OS. The heaviest files carry their own weight and the remaining files use
a positive fallback, the group's `fallbackMs`. A Host file has its own process, so
each also costs its group's `perFileMs` to load, and the first Host shard of each
OS reserves the time of `node host/package.mjs`. New files are included
automatically. Both the Web and
Host discovery checks use the same sequencer as execution and verify that every
eligible file belongs to exactly one shard. Local runs keep normal Vitest
ordering unless `BYCODA_CI_TEST_BALANCE=1` is set.

To refresh `scripts/checks/vitest-ci-timings.json`, download `host-tests-*` and
`web-test-results*` from complete successful CI runs into separate directories.
Use runs of every file (a `main` push or a manual run, not a pull request).
Run `node scripts/checks/import-vitest-ci-timings.mjs <dir> [<dir> ...]` to emit
updated weights; redirect to a temporary file first, because the tool reads the
current weights and keeps those of files these runs did not execute. Runner names
come from the Host matrix and shard counts from the run, and a missing shard,
mixed counts or a repeated file is refused. Review the diff and rerun the shard
coverage checks.

Each Host CI shard runs `pnpm host:build` once before Vitest. tsrs checks types
and the Node build emits the existing Host and worker bundles in one esbuild
call. Vitest uses the same scope, isolation, shard arguments, and JSON result.

Release packaging consumes a single exact-candidate web/Host JS artifact from
`desktop-package.yml`'s common producer. Desktop jobs still package their own
platform runtime/native output, and stable builds retain all six standalone Host
targets. Candidate/source/byte identity, signing, old-database package smoke and
publication receipts remain required. Phase timings and Rust cache hits appear in
job summaries; source/fixture checks do not establish hosted speed improvements.

## Acceptance boundaries

Browser smoke uses controlled fixtures, not packaged Tauri, live Host/provider,
native permissions or physical devices. Ordinary Cargo tests exclude explicitly
ignored SSH/native acceptance cases. Python updater fixtures do not perform live
updates. Frozen release source/asset validation, native helper environments,
existing-DB migration/rollback, installed app/Host identity, mobile devices and
paid evals retain separate owners and checks. CI grants no publish/install authority.
Local helper tests, workflow linting and partition discovery do not demonstrate
hosted timing, an installed build, or publication; verify those after delivery.
