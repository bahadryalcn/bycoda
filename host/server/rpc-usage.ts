import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { localBykitUsage } from "../usage/bykit-audit";
import { costParams } from "../usage/cost-report";
import { readUsageCost } from "../usage/cost-read";
import {
  isQuotaProvider,
  isQuotaSource,
  readDesktopQuota,
  readUsageLimits,
} from "../usage/limits-report";
import { readUsageRows } from "../usage/rows-read";
import { readPlanShare } from "../usage/plan-share-read";
import {
  createUsageProjectResolver,
  queryUsageLedger,
  usageAccountLabel,
} from "../usage/ledger-store";
import { indexCliLogsIncremental } from "../usage/ledger-indexer";
import { indexUsageStores, piLogRoots, usageStoreRoots } from "../usage/ledger-stores";
import { backfillSessionsToLedger } from "../usage/ledger-turn-sync";
import { HOST_USAGE_PLAN_SHARE_METHOD } from "../../src/shared/model/host-contracts/usage-plan-share";
import { HOST_USAGE_ROWS_METHOD } from "../../src/shared/model/host-contracts/usage-rows";
import {
  HOST_USAGE_LEDGER_QUERY_METHOD,
  UsageLedgerQueryParamsSchema,
  type UsageAccountKind,
} from "../../src/shared/model/host-contracts/usage-ledger";
import {
  HOST_USAGE_QUOTA_HISTORY_IMPORT_METHOD,
  HOST_USAGE_QUOTA_HISTORY_METHOD,
  QuotaHistoryImportParamsSchema,
  QuotaHistoryReadParamsSchema,
} from "../../src/shared/model/host-contracts/usage-quota-history";
import { hostQuotaHistory } from "../usage/quota-history";
import { desktopDataDirs } from "../providers/desktop-data-dirs";
import {
  applyProviderAccountStyles,
  readProviderAccountStyles,
} from "../providers/provider-account-styles";
import { hostProviderAccounts, providerAccountDir } from "../providers/provider-accounts";
import { quotaBillingProvider, unavailableRateLimits } from "../../src/shared/model/provider-quota";
import type { HostStore } from "../store";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { hostUsageLimitsDeps, providerAccountConfigDir as accountDir } from "./usage-limits-deps";

export type ProviderAccountLogRoot = {
  provider: "claude" | "codex";
  accountId: string;
  label: string;
  kind: UsageAccountKind;
  roots: string[];
};

const ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_LOG_PROBE_DEPTH = 5;
const USAGE_LEDGER_REFRESH_COOLDOWN_MS = 15_000;
const USAGE_LEDGER_REFRESH_WAIT_MS = 2_500;

function isLogFileName(name: string): boolean {
  return name.endsWith(".jsonl") || name.endsWith(".jsonl.zst") || name.endsWith(".jsonl.gz");
}

function logRootsForProfile(provider: "claude" | "codex", dir: string): string[] {
  return provider === "claude"
    ? [join(dir, "projects")]
    : [join(dir, "sessions"), join(dir, "archived_sessions")];
}

async function dirHasLogFiles(dir: string, depth = 0): Promise<boolean> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isFile() && isLogFileName(entry.name)) return true;
  }
  if (depth >= MAX_LOG_PROBE_DEPTH) return false;
  for (const entry of entries) {
    if (entry.isDirectory() && (await dirHasLogFiles(join(dir, entry.name), depth + 1))) {
      return true;
    }
  }
  return false;
}

async function anyRootHasLogFiles(roots: readonly string[]): Promise<boolean> {
  for (const root of roots) {
    if (await dirHasLogFiles(root)) return true;
  }
  return false;
}

/** Log roots of every provider account profile on this Host (including historical signed-out
 * profiles that still hold log files on disk), with styled display labels and account kinds. */
export async function providerAccountLogRoots(
  store: Pick<HostStore, "ready" | "db">,
  givenRoots?: string[],
): Promise<ProviderAccountLogRoot[]> {
  const [rawCatalog, styles] = await Promise.all([
    hostProviderAccounts(givenRoots, process.env, ["claude", "codex"]),
    readProviderAccountStyles(store),
  ]);
  const catalog = applyProviderAccountStyles(rawCatalog, styles);
  const dataDirs = givenRoots ?? (await desktopDataDirs());
  const accounts: ProviderAccountLogRoot[] = [];
  for (const provider of ["claude", "codex"] as const) {
    const seenIds = new Set<string>();
    for (const account of catalog[provider] ?? []) {
      const dir =
        givenRoots && account.id !== "default"
          ? await providerAccountDir(provider, account.id, givenRoots)
          : await accountDir(provider, account.id);
      if (!dir) continue;
      seenIds.add(account.id);
      const aliasStyle =
        account.id === "default" && account.duplicateOf
          ? styles[provider]?.[account.duplicateOf]
          : undefined;
      const kind: UsageAccountKind =
        account.kind ??
        account.derivedKind ??
        aliasStyle?.kind ??
        aliasStyle?.derivedKind ??
        "personal";
      accounts.push({
        provider,
        accountId: account.id,
        label: account.label,
        kind,
        roots: logRootsForProfile(provider, dir),
      });
    }
    // Include historical/signed-out profile directories that still hold log files on disk.
    for (const root of [...new Set(dataDirs)].slice(0, 16)) {
      const providerDir = join(root, "provider-accounts", provider);
      const entries = await readdir(providerDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (
          seenIds.has(entry.name) ||
          entry.name === "default" ||
          entry.name.startsWith("terminal-") ||
          !ACCOUNT_ID_RE.test(entry.name)
        ) {
          continue;
        }
        const profileDir = join(providerDir, entry.name);
        if (!entry.isDirectory() && !(await stat(profileDir).catch(() => null))?.isDirectory()) {
          continue;
        }
        const roots = logRootsForProfile(provider, profileDir);
        if (!(await anyRootHasLogFiles(roots))) continue;
        seenIds.add(entry.name);
        const style = styles[provider]?.[entry.name];
        const kind: UsageAccountKind = style?.kind ?? style?.derivedKind ?? "personal";
        accounts.push({
          provider,
          accountId: entry.name,
          label: usageAccountLabel(entry.name, style?.label),
          kind,
          roots,
        });
      }
    }
  }
  return accounts;
}

type LedgerRefreshState = {
  backfilled: boolean;
  lastRefreshedAt: number | null;
  inFlight: Promise<void> | null;
  /** Current account labels by `provider:accountId`, from the last refresh. */
  accountLabels: Map<string, string>;
};

const ledgerRefreshStates = new WeakMap<object, LedgerRefreshState>();

function getLedgerRefreshState(store: object): LedgerRefreshState {
  let state = ledgerRefreshStates.get(store);
  if (!state) {
    state = { backfilled: false, lastRefreshedAt: null, inFlight: null, accountLabels: new Map() };
    ledgerRefreshStates.set(store, state);
  }
  return state;
}

async function waitForPromiseWithBudget(promise: Promise<void>, budgetMs: number): Promise<void> {
  if (budgetMs <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, budgetMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function ensureUsageLedgerFresh(
  store: HostStore,
  waitMs = USAGE_LEDGER_REFRESH_WAIT_MS,
): Promise<void> {
  const state = getLedgerRefreshState(store);
  if (state.inFlight) {
    await waitForPromiseWithBudget(state.inFlight, waitMs);
    return;
  }
  if (
    state.backfilled &&
    state.lastRefreshedAt !== null &&
    elapsedSince(state.lastRefreshedAt) < USAGE_LEDGER_REFRESH_COOLDOWN_MS
  ) {
    return;
  }
  const run = (async () => {
    if (!state.backfilled) {
      await backfillSessionsToLedger(store);
      state.backfilled = true;
    }
    const [accounts, projects, styles, dataDirs] = await Promise.all([
      providerAccountLogRoots(store),
      store.projects(),
      readProviderAccountStyles(store),
      desktopDataDirs(),
    ]);
    const logs = [...accounts, ...piLogRoots()];
    const stores = await usageStoreRoots(dataDirs, styles);
    state.accountLabels = new Map(
      [...logs, ...stores].map((account) => [
        `${account.provider}:${account.accountId}`,
        account.label,
      ]),
    );
    const resolver = createUsageProjectResolver(projects.map((project) => project.cwd));
    await indexCliLogsIncremental(store.db, logs, Date.now(), resolver);
    await indexUsageStores(store.db, stores, resolver);
    state.lastRefreshedAt = monotonicNow();
  })();
  // Keep background scans from rejecting unhandled if the RPC returns after the wait budget.
  const settled = run
    .catch((error) => {
      console.warn("[usage-ledger] background refresh failed:", error);
    })
    .finally(() => {
      if (state.inFlight === settled) state.inFlight = null;
    });
  state.inFlight = settled;
  await waitForPromiseWithBudget(settled, waitMs);
}

/** Host-wide provider quota and cost reads for the phone; read-only, no provider session is started. */
export async function handleUsageRpc(
  dependencies: Pick<ServerBindings, "engine">,
  request: OwnerRpcRequest,
): Promise<void> {
  const environmentId = dependencies.engine.store.environmentId;
  switch (request.input.method) {
    case "usage.quota.read": {
      const { provider, accountId, intent, maxAgeMs } = request.params;
      if (
        !isQuotaSource(provider) ||
        typeof accountId !== "string" ||
        !/^[A-Za-z0-9_-]{1,80}$/.test(accountId) ||
        ((!isQuotaProvider(provider) || provider === "opencode") && accountId !== "default") ||
        (intent !== "read" &&
          intent !== "refresh" &&
          !(intent === "approved" && provider === "claude")) ||
        (maxAgeMs !== undefined &&
          (typeof maxAgeMs !== "number" ||
            !Number.isSafeInteger(maxAgeMs) ||
            maxAgeMs < 60_000 ||
            maxAgeMs > 900_000))
      ) {
        throw new Error("Invalid quota account");
      }
      const limits = hostUsageLimitsDeps(environmentId);
      if (accountId !== "default" && !(await providerAccountDir(provider, accountId))) {
        request.result = unavailableRateLimits(
          quotaBillingProvider(provider),
          "Quota account is unavailable",
        );
        break;
      }
      request.result = await readDesktopQuota(
        limits,
        { provider, accountId },
        intent,
        maxAgeMs,
        request.params.preview === true,
      );
      break;
    }
    case "usage.limits.read": {
      const limits = hostUsageLimitsDeps(environmentId);
      const refresh = request.params?.refresh === true;
      request.result = await readUsageLimits(
        {
          ...limits,
          accounts: async () => {
            const [accounts, styles] = await Promise.all([
              limits.accounts(),
              readProviderAccountStyles(dependencies.engine.store),
            ]);
            return applyProviderAccountStyles(accounts, styles);
          },
        },
        undefined,
        refresh ? "refresh" : "read",
      );
      break;
    }
    case HOST_USAGE_QUOTA_HISTORY_METHOD: {
      const params = QuotaHistoryReadParamsSchema.parse(request.params ?? {});
      const history = hostQuotaHistory();
      if (!history) throw new Error("Quota history is unavailable on this Host");
      request.result = { environmentId, ...(await history.read(params)) };
      break;
    }
    case HOST_USAGE_QUOTA_HISTORY_IMPORT_METHOD: {
      const { samples } = QuotaHistoryImportParamsSchema.parse(request.params);
      const history = hostQuotaHistory();
      if (!history) throw new Error("Quota history is unavailable on this Host");
      request.result = { imported: await history.merge(samples) };
      break;
    }
    case HOST_USAGE_PLAN_SHARE_METHOD:
      request.result = await readPlanShare(
        {
          environmentId,
          history: hostQuotaHistory(),
          accountRoots: async () => {
            const roots: Record<string, { provider: "claude" | "codex"; roots: string[] }> = {};
            for (const account of await providerAccountLogRoots(dependencies.engine.store))
              roots[`${account.provider}:${account.accountId}`] = {
                provider: account.provider,
                roots: account.roots,
              };
            return roots;
          },
        },
        request.params,
      );
      break;
    case HOST_USAGE_ROWS_METHOD:
      request.result = await readUsageRows(
        {
          environmentId,
          accounts: () => providerAccountLogRoots(dependencies.engine.store),
        },
        request.params,
      );
      break;
    case HOST_USAGE_LEDGER_QUERY_METHOD: {
      const params = UsageLedgerQueryParamsSchema.parse(request.params ?? {});
      const store = dependencies.engine.store;
      const state = getLedgerRefreshState(store);
      // A warm summary can paint immediately. A follow-up joins the in-flight scan
      // with the normal deadline. Cold starts still wait for the initial index.
      const preview =
        params.includeSessions === false &&
        !state.inFlight &&
        (state.lastRefreshedAt !== null ||
          !!(await store.db.readScope(() =>
            store.db.prepare("SELECT 1 FROM usage_ledger_meta WHERE key = 'last_indexed_at'").get(),
          )));
      await ensureUsageLedgerFresh(store, preview ? 0 : USAGE_LEDGER_REFRESH_WAIT_MS);
      const result = await queryUsageLedger(
        store.db,
        environmentId,
        params,
        Date.now(),
        state.accountLabels,
      );
      if (state.inFlight) result.coverage.refreshing = true;
      if (request.thisComputer && !params.sessionId && params.includeSessions === false) {
        const bykit = await localBykitUsage(
          request.thisComputer,
          params.bykitAudit === true,
          store.db,
        );
        if (bykit) result.bykit = bykit;
      }
      request.result = result;
      break;
    }
    case "usage.cost.read":
      request.result = await readUsageCost(
        {
          environmentId,
          roots: async () => {
            const catalog = await hostProviderAccounts(undefined, process.env, ["claude", "codex"]);
            const dirs = async (provider: "claude" | "codex") =>
              (
                await Promise.all(
                  (catalog[provider] ?? []).map((account) => accountDir(provider, account.id)),
                )
              ).filter((dir): dir is string => !!dir);
            return {
              claude: (await dirs("claude")).map((dir) => join(dir, "projects")),
              // Codex moves sessions the user archives out of `sessions`.
              codex: (await dirs("codex")).flatMap((dir) => [
                join(dir, "sessions"),
                join(dir, "archived_sessions"),
              ]),
            };
          },
        },
        costParams(request.params),
      );
      break;
  }
}
