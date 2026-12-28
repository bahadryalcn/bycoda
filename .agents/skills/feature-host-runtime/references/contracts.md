# Host authority and recovery contracts

Read for the affected authority, persistence or delivery boundary;
[architecture](../../../../docs/reference/host-runtime.md) owns the full Host design.

## Authority and original identity

- One execution/history authority per environment/session. A socket or authenticated connection grants no new scope; credentials remain with their existing native/Host owners.

- Normal admission, accepted physical I/O lifetime, permission revocation, process retirement and provider protocol ACK are distinct. An observer timeout cannot settle work or certify cleanup.

- Original construction receipts, turn bindings, approval occurrences and pending identities must survive waits, retries and route replacement. Missing/ambiguous identity must not fall back to PID/current writer.

- A settled warm Host provider still owns its writer. Timeout or refusal of its retirement must retain unsent input rather than trigger any fallback execution; the Host is the only place a provider turn runs.

- A settled warm Host turn retains only its original provider, activity, operation context and authority needed for explicit retirement. Empty provider sets may be removed after exact retirement; warm or unknown owners remain fenced.

## Durable evidence and publication

- Corrupt stored session owners remain routing fences even when excluded from list rendering. Quarantined outbox evidence counts toward admission; preserve distinct original bytes and never resend uncertain commands.

- Missing/corrupt lifecycle metadata or an unreachable endpoint never proves a Host stopped. Probe the kernel lease; live legacy owners without verified identity remain unknown. Keep corrupt policy, tunnel and credential state until explicitly repaired.

- The Host takes the kernel owner lease before opening its database. A held lease that does not answer is a starting Host inside its boot grace, never a stopped one; it is neither repaired nor replaced, and a second starter loses before touching the database.

- Workspace saves retain expected-content checks, permission checks at publication, rooted target identity and original file permissions. Preserve uncertain replacement candidates; private-state atomic helpers do not preserve arbitrary workspace ACLs.

- Persist remote commands before dispatch; retain exact ID, payload and unknown outcomes. IndexedDB settlements and quarantine preserve reviewed raw evidence; legacy localStorage bytes remain until a qualified writer-cohort retirement proves safe. Storage failures hold dispatch and attachment cleanup.

- A session write extends the persisted-or-pending head by exactly one revision; the store refuses anything else before buffering. Store-owned session writes run through the engine's ordered session write. A refused live batch is rebased only when provably equal, otherwise preserved under `session-recovery/` while the turn settles interrupted. Refused constraints are never retried; transient failures back off.

- Keep drafts, queues, approvals, attachments, exact source bytes and recovery copies. Detach does not Stop; new migration/default authority requires its complete admission contract.

## Delivery and retirement

- Uncertain sends retain the original command ID and are never replayed because a socket closed. Pending/unknown ownership records cannot be evicted to admit fresh work.

- An existence or precondition failure raised before any effect is a typed refusal (`not-sent`); an unknown outcome is reserved for failures after admission. Refusal codes are a closed set for connected clients, so a new code needs client compatibility first.

- Only a refused connection to the Host on this computer is waited out, inside the request's original deadline; a request that may have been delivered is never sent again.

- Authentication/heartbeat admission stays separate from ordinary controls. Queue waits share the original monotonic deadline; cancelled observers do not release physical work. Reconnect retains only never-sent requests, never dispatched mutations.

- Subscription resume requires committed cursor proof bound to the exact live page, owner, target and resource. Unproven or changed membership takes a fresh snapshot; renderer cursor input alone grants no replay authority.

- Retire only proven settled receipts using monotonic time. Fence their original authority/request identity before removing exact records; a fence match refuses execution. Keep pending effects, failed cleanup and unknown physical completion retained. Resource retirement requires its own proof, not only a fulfilled request.

- Browser preview settlement includes verified presentation when requested. Read-only status failures can retire; uncertain claim/navigation/presentation work cannot. Token revocation removes disclosure authority, not evidence of an accepted effect. Recheck both original and current authority after delayed waits.

## Native delivery admission

- Queue time counts against the transport's ingress deadline. `HostDomainContext.ingressAt` is the transport receipt instant; `StoreDatabase.scope`/`HostStore.transaction` take `admitBefore` and refuse an expired request with `StoreAdmissionExpiredError` before it enters, selects durability or runs BEGIN. The deadline bounds admission only: an admitted original's effect and record run on the Host's continuation and are never cut by it or by a lost observer.
- Service targets may send `acknowledge: "admission"` (`native.services.delivery.admission.v1`). Durable admission answers `accepted`; `native.services.delivery.status` with the same field reports `accepted` only while this Host process still runs the effect, otherwise the legacy `unknown`/`recorded`. The caller reads the typed result by original id; no business result is invented, nothing is reapplied and there is no worker retry. Buffers and upload commits stay synchronous, and a Host without the capability keeps the synchronous reply.
- Early admission replies reserve a Host-wide and per-principal physical slot through effect settlement. When that budget is busy, the original caller keeps the synchronous reply path.
- Delivery epoch recovery uses `native.delivery.epochs.gaps.v1` for an exact original allocated by a retired desktop runtime. The Host serializes the terminal no-admission fence with receipt insertion. The desktop persists the authenticated proof before advancing through the gap. A retained Host receipt stays on the ordinary result recovery path.
- Slow DB scopes log queue wait, guard, worker execution, round trip and COMMIT milliseconds, never SQL, parameters or payloads.

## Evidence boundaries

- Snapshot/unit evidence does not prove crash/power-loss durability, all-actor closure, native sandbox enforcement or installed source inclusion.

## Process creation and agent start

- Workers create Host processes through `host/execution/launch-queue.ts`. Give a new one `launchWorkerData`: on Windows two threads that create a process at the same moment leak pipes into each other's children, and a finished Git command then waits for a long-lived agent. The lock costs a dead worker's peers one bounded wait, never the launch.
- The serving Host's main thread takes the same lock for every `spawn` and `execFile` (`guardMainThreadLaunches`), but goes on without it after a second. As a second line, the command pool gives up a pipe that stays open and silent after the command's exit; a warning names the command.
- A turn's baseline has one bound for all its Git work (`withGitDeadline`), and only reads run again after a deadline (`readGit`). A turn without a complete baseline still runs, after a notice in the conversation (`host/sessions/unprotected-turn.ts`). Never send the prompt while the baseline is still being read: it would record the agent's edits as the earlier state.
- `urgent` is for what a turn or a kill waits for and waits for at most the launch in progress. `background` is for what nobody waits for. Lower priorities keep moving. A provider process without a chat (model probe, title, other text job) is `normal`, so it never goes before a turn's agent.
- The checkpoint runs beside the agent's start. A provider with `awaitsBeforePrompt` opens its process meanwhile and awaits `beforePrompt` right before it sends the prompt; any other provider, and a thread with an active goal, starts after the checkpoint. Compaction and crews wait too. The agent's own start hooks and MCP servers can therefore run before the baseline is complete. A stop or failure in between closes the process and sends nothing.
- `providerEntered` means that a process may run and needs a stop. `promptReleased` means that the agent may have got work: only that decides whether the message, its handoff context and the folder count as used. The admission checks run before the process starts and again before the prompt.
- One info line, `agent start`, reports the stages of every new agent process (`src/integrations/harness/core/agentStartup.ts`). A wait has its own name (`timeAgentStartupWait`) and counts in no stage; time a new wait on that path the same way.
- A turn start and a tool list never wait for a provider. Whatever starts or runs an agent reads the model catalog with `waitFor`, which names only the provider that agent runs on. Quota and sign-in of other providers come from the last known answer; the agents action checks the chosen one again.
- A checkpoint begins with one Git process, `git status`. `host/checkpoints/checkpoint-tree.ts` stores the changed files and trees itself, but only after it rebuilt `HEAD`'s tree id from the index. Whatever it cannot store exactly like Git (converted line endings, content attributes, links, staged or sparse state) goes to `git add` and `git write-tree`. Add new cases to that list, never an approximation.

## Liveness, subscription lane and queue claims

- Desktop window liveness (`DesktopLive`, the desktop relay) ages heartbeats on `AwakeClock`, which skips Host machine sleep; it grants no authority, and a window silent a full window after waking still expires.
- Subscription open/ack/close use the per-socket lane in `host/transport/ws/control-lane.ts`: bounded FIFO queue, request deadline from ingress, effects in arrival order. A full queue or admission timeout is a retryable `not-sent` overload; clients treat it as "later", never as a broken socket.
- `sessions.queue.claimDispatch` admits an existing desktop queue claim only for its exact row, client, token and drain epoch. Recheck the queue revision inside the command receipt transaction and settle the claim there; older Hosts defer the handoff.
