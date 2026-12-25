# ByWire MCP benchmark v1

Three fixed synthetic tasks run on Claude Sonnet 5.5 with high effort. Each task rotates direct MCP, Cloudflare Code Mode and ByWire through all three positions over three rounds. Model access is opt-in. No project account data is used.

| Task    | Work                                                                                                | Exact answer                               |
| ------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Simple  | Maximum latency among eight samples                                                                 | `{"id":3,"ms":49}`                         |
| Medium  | Count events across four pages of 250                                                               | `{"ok":968,"bad":32}`                      |
| Complex | Join 160 incidents to 12 services and aggregate open tier-one incidents lasting at least 50 minutes | `{"count":20,"minutes":1435,"services":4}` |

## Run from the repository root

Use Node 24 and the workspace dependencies. Install the benchmark packages separately once. Set `BENCH_DEPS` to reuse an existing package directory if needed.

```powershell
npm install --prefix temp/local/bywire-deps --no-save --no-audit --no-fund @cloudflare/codemode@0.5.9 @cfworker/json-schema@4.1.8 @modelcontextprotocol/sdk@1.32.2 esbuild@0.28.2 miniflare@4.20260730.0 zod@4.6.7
bykit run -- pnpm exec vp test run --config evals/bywire/bench.config.mjs
```

The default check validates input hashes and makes local smoke calls. For the 27 real prompts use an authenticated Claude CLI. Set `CLAUDE_EXE` if it is outside `~/.local/bin/claude.exe`. Running the next block consumes provider quota.

```powershell
$env:BYWIRE_LIVE = '1'
try {
  bykit run --timeout 4600 -- pnpm exec vp test run --config evals/bywire/bench.config.mjs
} finally {
  Remove-Item Env:BYWIRE_LIVE
}
$report = Get-ChildItem temp/local/bywire-results/*.json | Sort-Object LastWriteTime -Descending | Select-Object -First 1
node evals/bywire/score.mjs $report.FullName --strict
```

Each run creates a unique local report. Retain unsuccessful runs. The scorer rejects incomplete runs and mismatched inputs. Change the benchmark version if prompts, fixtures, model or grading change.

## Interpretation

Each pair reports ByWire minus Code Mode for milliseconds and output tokens.
It also reports cumulative input across turns, including cache writes and reads.
`newInput` includes uncached input and cache creation. `cacheRead` counts reused
tokens. Medians are independent, so these two medians may not sum to median
input. `firstInput`, when available in the raw report, measures the first request
before any tool result. `tripleWins` counts strict wins with lower total input
as well. This diagnostic leaves the original v1 gate unchanged.
New reports also record the CLI version and number of benchmark tools listed at
initialization when provided. `resultBytes` measures the entire serialized MCP
result including structured content. Clients may use only part of that result.
Negative values favor ByWire. The report records tool schema hashes, argument
sizes, call options, API time when reported, and elapsed time inside the tool.
Use these to separate model delays from tool runtime. Code Mode uses text
replies from its upstream MCP SDK. The ByWire fixture supplies an output schema
and structured rows to the Host, then uses its regular MCP result formatter.
Servers without schemas may require an explicit path or a sample read.

The input-token experiment in [input-v1.json](input-v1.json) retains six series
with the same v1 tasks and rotation. `before` re-scores the previous accepted
run. `schema` shortens the tool definition alone. `compact` also shortens replies
and changes the read description. `paths` clarifies how to call aliases and
select nested rows, with a schema-based hint on type errors. `coverage` keeps
per-alias row counts and describes them to callers. `final` retains the counts
and illustrates calling two aliases as functions. Several series
change more than one variable, so their deltas measure the combined
effect. These are development cases used for tuning, not held-out tests.

- An exact final object, at least one successful call and coverage of every required page are necessary. Tool errors and retries count toward the measured time. The grader checks the final answer and coverage, not the generated algorithm.
- `--strict` requires ByWire to answer correctly and beat Code Mode on both elapsed time and output tokens in each of nine pairs. `--gate` checks all nine answers and both medians for each task. Without either switch the command only reports. A tie fails. These are local performance targets, not release requirements.
- Elapsed time includes CLI startup, model inference, tool calls and shutdown. Setup of the local server and initial tool catalog is outside the timer. Model-reported input includes cache reads and writes. Bytes count tool response text only. Schema bytes are separate. Token totals and time vary with provider caching and load. Three samples cannot establish statistical superiority.
- All arms use loopback HTTP and the same read-only tables. Direct MCP returns raw pages. Cloudflare uses codeMcpServer and DynamicWorkerExecutor on local workerd, with a fresh in-memory MCP bridge for each call. ByWire uses the source tool schema, bywireCall and executePlan with fixture callbacks. Measurements exclude installed desktop, live service latency, authentication, discovery and session routing.

## Scenario suite v2

Run the same three adapters against eight synthetic tasks. Use the dependency setup above.

```powershell
bykit run -- pnpm exec vp test run --config evals/bywire/scenarios.config.mjs
```

The default run executes reference queries without a model and writes
`temp/local/bywire-results/reference.json`. Direct MCP uses client-side calculations,
Cloudflare runs code on workerd, and ByWire runs a query or a checked program.
All three upstream interfaces declare the same fields and optional cursor.
Read counts include every requested page. Tool calls count client requests.
Bytes count UTF-8 text returned in MCP content, excluding structured copies,
schema discovery, generated input and protocol framing. No timing or token
claim follows from these bytes.

| Case          | What would be a wrong result?                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------- |
| lookup        | Reporting another region's state for the same build                                             |
| narrow / wide | Changing the count or duration when unused text fields are added                                |
| native        | Fetching individual rows when the service already returns the summary                           |
| zero          | Confusing an empty intersection with an unavailable source                                      |
| pages         | Missing either failure on the last two pages                                                    |
| missing       | Submitting a partial total after the fourth page fails                                          |
| reconcile     | Counting duplicate settlements, unrelated payments or failed payments as additional paid orders |

The missing-page reference checks that the error reaches the caller. Only the
live model test checks whether the model reports incomplete data honestly.
The synthetic NOTE_ marker flags note text carried in a reply. It does not
prove confidentiality of other fields. The native case supplies a summary
endpoint alone, so it measures the cost of using it, not discovery or routing.

For a provider run set `SCENARIO_ROUNDS` to 1 for a pilot (24 prompts) or 3
for a rotated comparison (72 prompts), then run the same command and unset
the variable. The default runner uses Claude Sonnet 5.5 quota. Each report lives in a new
`scenarios-*.json` file. Check exact answers, page evidence, errors and retries
before comparing latency, input including cache, output and exposed notes.
Compare within each task. Do not pool failed, incomplete or pilot runs into
a performance ranking. Production credentials, network latency, discovery
and permissions require separate integration tests.

### Terra 6.1

Set `SCENARIO_MODEL=gpt-6.1-terra` and `SCENARIO_ROUNDS=3` in the test
environment. On Windows set `CODEX_EXE` to the native Codex executable.
The runner uses the existing Codex login, an ephemeral read-only session
per prompt, high effort and a dedicated loopback MCP server. Each scenario
starts its three methods concurrently. Their wall times include CLI startup,
tool discovery and contention. Compare within this run only. Codex JSON
reports cumulative input including cached reads, so count those once.
The report records the requested CLI model and rejects reported reroutes.
The CLI does not independently attest to the backend model.

Use `node evals/bywire/score-scenarios.mjs <report.json>` to verify the series.
Per-task metrics are medians except for correct answers and note exposures,
which are counts. Totals include all attempts, including incorrect answers.
Summed run durations are not the elapsed time of the concurrent suite.

`inputComparison` sums all input tokens for ByWire and Code Mode overall,
by round and by task. A negative `delta` means ByWire used fewer tokens.
Check `verified` before interpreting a difference. It requires both methods
to pass every attempt in the group. Failed attempts remain in the sums.

For Terra, `uncached` is the CLI input count minus cached reads. For
Sonnet it is the input count excluding both cache writes and reads.
`extraBeforeRead` counts Terra's `tool_call` events before the first
`mcp_tool_call` beyond one normal wrapper per run. This diagnostic
cannot identify the purpose or token cost of those events. It is absent
as a measurement (null) when the event stream is unavailable.
`repeatCalls` counts MCP calls beyond the first per run, including
necessary pagination. `toolErrors` includes expected missing-page errors.
These three event counts are sums even in per-task metrics.

`callsAfterAnswer` counts calls started after a tool returned the exact
expected object, either directly or as its single complete output row.
This diagnostic uses only the local fixture and never changes the prompt or
tool response. Equivalent answers in other formats may go undetected. Older
reports have no such measurement.

## Gateway suite v5

Suites v1 and v2 call the plan engine directly with typed fixtures and an
extra list of reads in the tool description. This suite measures what a client
receives: a real Host with its own data folder, the `/mcp/bywire` route and
loopback MCP servers that declare no output schema. The servers page by number,
row ID, offset and cursor. The prompt names no tool or field.

```powershell
pnpm exec vp test run --config evals/bywire/gateway.config.mjs
```

The default run sends one fixed query per task and uses no model. Set
`GATEWAY_ROUNDS` to compare direct MCP, Code Mode and ByWire with Sonnet 5.5.
`GATEWAY_ONLY=join,keyset` and `GATEWAY_MODES=bywire` narrow a run.
`GATEWAY_RESUME=<report.json>` continues an interrupted series.
`GATEWAY_LATENCY_MS=150` delays every upstream tool call by the same time for
every method. `GATEWAY_MODES=session,session-plain` measures a bycoda session
with and without its list of used reads, in projects that used their servers
before. Run it apart from `bywire`, whose round 0 needs an untouched Host.
Score one series with `node evals/bywire/score-gateway.mjs <report.json> ...`.
Tasks can run in parallel parts, and a later report replaces the runs it
repeats. Each series starts a fresh Host, so round 0 measures ByWire before it
has seen any reply. Later rounds use the learned output fields.

Result of 2026-12-22, three rounds of 15 tasks with 150 ms per upstream call:

| Method                   | Exact answers | Median time | Median input tokens |
| ------------------------ | ------------- | ----------- | ------------------- |
| Direct MCP               | 42/45         | 11.1 s      | 55,424              |
| Code Mode                | 41/45         | 10.0 s      | 54,288              |
| ByWire                   | 45/45         | 7.8 s       | 46,905              |
| ByWire, round 0          | 15/15         | 10.9 s      | 62,943              |
| ByWire, rounds 1-2       | 30/30         | 7.0 s       | 46,600              |
| Session without the list | 45/45         | 8.4 s       | 48,605              |
| Session with the list    | 45/45         | 7.4 s       | 32,678              |

- All methods ran in one series, in eight parallel parts. `broken` was then
  measured again for every method: a larger first page failed there, and ByWire
  now falls back to the default size.
- ByWire was faster than Code Mode in 11 of 15 tasks by median. It was slower
  in `keyset`, `optional`, `nested` and `revenue`. Before it has seen a reply
  (round 0), it is slower than Code Mode overall.
- The series before it (ByWire 10.1 s, session with the list 9.5 s) showed that
  models repeat a query to prove that no page is missing, and that small default
  pages cost round trips. `allRowsRead` and full pages address that.
- Many tasks shaped these changes, so the suite rather tests for regressions
  than for unseen work. Only `tickets` and `logs` still count as held out.
- One Code Mode failure had the right answer with extra text, the others are the
  task with 45 tools, probably because the client shortens its generated
  description. The same strict check applied to every method.
- Do not compare cost between methods here. Direct MCP and Code Mode have other
  tool definitions in every task, so switching tasks discards their prompt
  cache, while the ByWire definition never changes. ByWire cost $0.72 for its
  45 runs.
- Three rounds do not show significance, and synthetic servers do not replace a
  trial with real accounts.
