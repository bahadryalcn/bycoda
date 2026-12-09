---
name: feature-pull-requests
description: "Use when changing the Host pull request service, links, watches, review guides, agent PR tools or the PR panel. Not for Inbox lists; see feature-inbox-github."
---

# Pull request tracking

The Host owns GitHub pull request data: one GitHub client, a shared read cache, session
links with watches, the watch engine that wakes sessions, review guide jobs and the agent's
`pullRequests.*` tools (`host/pull-requests/`). Clients read it through owner RPCs
`pullRequests.*` and the `pullRequests` refresh stream. The desktop feature
`src/features/pull-requests/` owns the client, queries and every PR component; Inbox composes
its panel parts. Mobile mirrors the client in `mobile/src/features/pull-requests/`. GitLab and
Azure DevOps keep their native Inbox reads.

## Source starts

- `host/pull-requests/pull-request-service.ts`: facade for reads, mutations, interest set and
  refresh ring; `pull-request-sweep.ts` the one poll; `read-cache.ts`, `pull-request-storage.ts`
  and `pull-request-links.ts` persistence.
- `host/pull-requests/github/`: token through `host/git/gh-runtime.ts`, HTTP, quota, GraphQL and
  REST parsing, checks and logs.
- `host/pull-requests/watch-evaluate.ts` (pure rules), `watch-engine.ts` (delivery, session
  decorations), `watch-text.ts` (summary and agent text).
- `host/pull-requests/pull-request-tools.ts`, `pull-request-tool-reads.ts`,
  `pull-request-tool-writes.ts`: agent tools, registered in `host/conversation/` and dispatched
  in `host/server/tools-conversation.ts`.
- `host/pull-requests/review-guide/`: guide job, throwaway checkout, prompt, normalize, store.
- `host/server/rpc-pull-requests.ts` and `src/shared/model/host-contracts/pull-requests.ts`:
  owner RPCs, capabilities, wake author schema and `readPrWatchWake`.
- `src/features/pull-requests/`: `model/` (client, queries, refresh stream, merge control,
  viewed files, review drafts), `hooks/`, `ui/` (`Pr*` components), `public/` entries declared in
  `index.ts`; the refresh hook is mounted once in the app shell.

## Workflow

1. Find the owning layer: GitHub read or write in `github/`, caching or cadence in the service
   and sweep, wake rules in `watch-evaluate.ts`, presentation in `src/features/pull-requests/ui/`.
2. Add or change a contract in `pull-requests.ts`, register methods in `HOST_RPC_METHODS` with
   their capability, regenerate the manifest with `pnpm check:host-contracts:write`.
3. Check mobile parity: the same method or field usually has a parser in
   `mobile/src/features/pull-requests/model/`.
4. Every mutation invalidates the pull request's cache keys and pushes a refresh change; clients
   re-read from the stream and never poll GitHub themselves.
5. Update the user guide and the agent tool docs when behavior or a tool changes.

## Preserve

- Released wire: installed phones parse every typed result, subscription payload and queue row
  with their own strict schema. Such a schema never gains a key or enum value; new data goes into
  a new capability-gated method or into open session or block JSON. `released-wire.test.ts`
  compares result hashes with `generated/released-results.json`; refresh that file only with
  `--freeze-released` when a mobile build with a new parent revision ships.
- Session rows carry no pull request list; clients read `pullRequests.links`. The Host stamps the
  released `linkedWorkItem` and `wakeSources` shapes so old clients still show the number.
- Wake messages keep author `kind: "automation"`, `reason: "pr-watch"`; the structured
  notifications ride on the transcript block's author and are read only through
  `readPrWatchWake`, so a malformed entry degrades to plain automation text.
- The legacy `pullRequests.link/unlink/linked` trio stays byte-compatible for installed phones.
- Merge, review and update-branch carry `expectedHeadSha` and fail with
  `PULL_REQUEST_HEAD_MOVED`; owner writes keep their confirm strings, agent merge and approving
  review keep native owner approval.
- Watches cannot start from delegated sessions or sessions the Host does not run; the session's
  own end never wakes it, the owner's only `merged` watches.
- The GitHub token comes from `gh` on demand, lives in memory and is never logged or persisted.
- Background reads respect the quota reserve and rate-limit pauses; interactive reads may use the
  remainder.
- Review guide checkouts run with hooks disabled, outside managed workspaces, and are removed
  in a finally block and swept at Host start. Checkouts are untrusted: agent config is
  stripped; the model runs read-only, user settings only, outside the shared prompt queue.
- An outdated Host (no `pullRequests.service.v1`) hides PR data and never blocks Create PR.
- Watches evaluate only fresh GitHub detail; transport or sign-in failures never end them.

## Focused checks

- Host: `pnpm exec vp test run --config host/vitest.config.ts host/pull-requests/` (or one file)
  and `host/server/rpc-pull-requests.test.ts`.
- Contracts: `pnpm exec vp test run src/shared/model/host-contracts/pull-requests.test.ts
  src/shared/model/host-contracts/released-wire.test.ts`.
- Desktop: `pnpm exec vp test run src/features/pull-requests/`; Inbox panel changes also
  `src/features/inbox/ui/InboxDetail.tabs.test.ts`.
- Mobile: `pnpm typecheck:fast` and `mobile/src/features/pull-requests/` tests inside `mobile/`.

## References

- [Pull request tracking guide](../../../docs/guides/pull-requests.md) for user-visible behavior.
- [Agent tools guide](../../../docs/guides/agent-tools.md#pull-request-tools) and
  [conversation agent tools](../../../docs/integrations/conversation-agent-tools.md) for tool
  names and gates.
- [Remote session protocol](../../../docs/reference/remote-session-protocol.md) for capability
  and compatibility rules.
- [GitHub Inbox](../feature-inbox-github/SKILL.md) for Inbox lists and native GitHub reads;
  [Source control](../feature-source-control/SKILL.md) when `UnifiedDiffView` changes.
