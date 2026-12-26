# Usage surfaces

Paths are repository-relative. Read the affected subsection only; reports and rule gates are not interchangeable.

Quota history belongs to the Host that reads the quotas. `host/usage/quota-history.ts` records every new good reading from `readAccountQuota` and `observeCodexQuota` (never `pi-*`) into one atomic file with 90-day retention, a stored cap and five-minute unchanged-reading dedup; it never writes before its file was read, and recording never fails or delays a quota read. `usage.quotaHistory.read`/`.import` (`usage.quotaHistory.v1`) serve it; `usage.planShare.read` uses it when no observations are sent. `src/features/providers/model/rateLimitHistory.ts` reads it from this computer's Host, reports `unavailable`/`error`/`loading` apart from empty, and hands an older build's `bycoda.quotaHistory.v1` keys to the Host once, removing them only after the Host accepted them. Do not store quota history in localStorage again. See [decisions](decisions.md).

## Host usage ledger (sessions and subagents)

- Contract: `src/shared/model/host-contracts/usage-ledger.ts` defines `usage.ledger.query` (`usage.ledger.v1` capability, advertised by the Host environment), its strict params, rollup and session row types, retention and row caps. Change the contract there and in its Host and client callers together.
- Schema: `host/usage/ledger-schema.ts` creates the ledger tables inside the Host store (`host/store.ts`). Tables are the only owner of ledger state; the desktop keeps none.
- Store: `host/usage/ledger-store.ts` upserts events into 15-minute slots, prunes past retention and serves `queryUsageLedger` for `usage.ledger.query` (`host/server/rpc-usage.ts`). Totals come from the stored rollups, never recomputed in the client.
- Indexer: `host/usage/ledger-indexer.ts` incrementally reads the append-only logs of Claude, Codex, Pi and Oh My Pi per account root from saved checkpoints; a file that disappears is skipped, not failed.
- Stores: `host/usage/ledger-stores.ts` reads providers that rewrite a store instead (Grok `usage.json`, Antigravity conversation databases, OpenCode's database), again only when a file changed; SQLite and protobuf reads run in `host/providers/antigravity-usage-worker.mjs`. Cursor and Hermes keep no token counts locally.
- One session, one count: a provider's own record wins over the app's turn tokens for the same provider session, while title and agent time stay the turn's (`TOKEN_SOURCE` in `ledger-store.ts`). A new reader must set the provider session id the app stores.
- Model ids differ between app turns (`claude:opus`) and provider records; `usageModelId` in `src/features/providers/model/usagePricing.ts` joins them before grouping.
- Turn sync: `host/usage/ledger-turn-sync.ts` backfills recorded sessions and their subagents into the ledger once, then records new usage events from session records. Parent rows include subagent totals; own agent time excludes them.
- Client: `src/features/usage/data/usageSources.ts` loads the ledger through the Host; `UsageSessionTree.tsx` shows sessions as an expandable Parent to Subagent tree with agent-role labels.
- Preserve: parent totals include subagents, own time excludes them, roles stay Main/Provider subagent/Delegated, and a missing or unavailable Host shows an unavailable state rather than zero usage. Focused tests: `host/usage/ledger-*.test.ts`, `host/usage/rpc-usage-ledger.test.ts`, `src/features/usage/ui/UsageSessionTree.test.ts`.

## Analytics and visualization

- UI: `src/features/usage/ui/UsageOverview.tsx`, `UsageCharts.tsx`, `UsageVisualizations.tsx`, `UsageAnalytics.css`, `UsagePage.tsx`; preserve Overview/Projects/Time analysis grouping and drilldown identity.
- Models: `src/features/usage/model/usageAnalytics.ts`, `usageColors.ts`, `railGroups.ts`; `src/features/providers/model/providerUsage.ts`.
- Report owners: `src-tauri/src/provider_usage.rs` (provider-log report, command `provider_usage_report`, registered in `src-tauri/src/lib.rs`) and the Host's recorded turns, `host/usage/turns-read.ts` behind `usage.turns.read` (`host/server/rpc-single-owner.ts`), loaded by `readRecordedTurns` in `src/features/usage/data/usageSources.ts`. The desktop keeps no usage database.
- Reports retain source/truncation/estimate provenance. Keep exact intervals, zero-hour rows, local sort/search/page semantics, dynamic chart accessible names and session coverage.
- CSV exports the actual selected export scope, not every displayed drilldown by implication; preserve formula-safe cells and privacy before options/aggregation/export.

## Read-only report and dashboard intent

- `model/usageReport.ts` builds the bounded report with the dashboard's own sample, filter, lock and duration functions; `data/usageSources.ts` is the one loader both the dashboard and the report use; `model/usageWindows.ts` owns the preset, month-to-date and calendar-month windows.
- `model/usageViewIntent.ts` carries window, filters, metric and granularity to the dashboard, which applies it on mount or while open. `ui/UsageReportView.tsx` draws a report as OpenUI charts (months, providers, models, bounded tail) with a reopen button.
- Voice tools `workspace.usage.report` and `workspace.usage.open` live in `src/features/voice/model/voiceWorkspaceUsage.ts`; their ports are in `src/app/workspace/bridges/voiceInspectPorts.ts`. Tests: `usageReport.test.ts`, `usageViewIntent.test.ts`, `UsageReportView.test.ts`, `voiceUsage.test.ts`.

## Quotas and local rules

- Footer details: `src/app/shell/UsageProviderChip.tsx` shares compact, unframed quota-window groups across providers. Keep both used/remaining values, countdown/exact-date tooltips and freshness/source labels. Codex banked-reset rows retain per-credit confirmation, disabled/loading/error/outcome states and expiry tooltips; mascot geometry must not enlarge the section header.
- Footer checks: `src/app/shell/UsageProviderChip.test.ts` and `UsageFooterAuth.test.ts` cover quota semantics, reset outcomes and authentication/account boundaries.
- Account source/cache/history: `src/features/providers/model/rateLimits.ts`, `rateLimitsFetch.ts`, `rateLimitsCache.ts`, `rateLimitHistory.ts`, `providerAccounts.ts`.
- UI: `src/features/usage/ui/UsageDisplaySettings.tsx`, `UsageQuotaHistory.tsx`, `UsageBudgets.tsx`; direct section/reveal in `src/features/settings/model/settings.ts` and `src/features/settings/ui/SettingsView.tsx`.
- Rules/readings/store: `src/features/usage/model/usageBudgets.ts`, `usageBudgetReadings.ts`, `usageBudgetStore.ts`. The desktop submit path no longer reads these rules: the former pre-dispatch gate went away with native turn submission, and every local turn now starts on the Host. Today the rules only drive the readings in the Usage page; a `block` rule stops nothing until a Host-side pre-dispatch gate exists. Host task budgets (`host/tasks/task-budgets.ts`) are a separate policy and must not be inferred from these rules.
- Quota observations are the Host's recorded history (top of this page); preserve retention/dedup/reset/current timestamp semantics. Observed history is not provider historical truth; no gap interpolation or invented points.
- Keep v1 rule compatibility and token-threshold versus account-percent semantics. Common machine scope excludes remote cwd and cannot silently extend to other machines/Host tasks.
- Native quota reads include `fetch_claude_usage`, `fetch_claude_usage_once`, `fetch_opencode_go_usage`; Codex quota uses provider account rate-limit reads. Confirm actual current transport before adding refresh behavior.
- Banked resets are spent only from a confirmed click in `src/app/shell/UsageProviderChip.tsx`: Codex through `account/rateLimitResetCredit/consume`, Claude through `consume_claude_limit_reset` (the `/limit-reset` request of Claude Code). Neither renews credentials, and an unconfirmed answer is never shown as a used reset.
- Grok quota uses `src/features/providers/model/grokRateLimitsFetch.ts`: managed CLI ACP `_x.ai/billing`, cached-token authentication only, with no session or prompt. `src/features/usage/ui/GrokLimits.tsx` shows its single CLI login separately from isolated account profiles. Preserve provider-reported credit percentage, billing period and unavailable-data truth.

## Host/mobile boundaries

- Host task budget/limit/report owners: `host/tasks/task-budgets.ts`, `tasks.ts`, `limits.ts`, `usage-report.ts`; local desktop rule gates do not enforce all of these.
- `usage.sessions.read` is a bounded Host reader in `host/conversation/conversation-project-tools.ts`; mobile `mobile/src/features/tools/usage-screen.tsx` uses its own report/paging contract.
- Mobile has no provider account or quota screens; provider accounts and quota refresh are managed on the computer.
- Verify current route and capability support before claiming local-budget management parity.

## Focused checks

Analytics: colocated usageAnalytics/usageOverview/usageColors and UsageOverview.refresh tests. Rules/gating: UsageQuotaHistory/UsageBudgets, usageBudgets/usageBudgetReadings/usageBudgetStore tests; provider cache/history tests when affected.

Browser: `tests/browser/usage/usage-analytics.spec.ts`, `usage-budgets.spec.ts` and current usage-budgets fixture/config. Include one bucket/day, multi-period series distinction, DST/half-hour windows, missing cost, unknown shares, truncated turns, All time quota extent, retained last-good meters, rule draft lifetime, scope identity, overlap, privacy and block/monitor/unknown dispatch. Native/installed/Host/mobile evidence remains boundary-specific.
