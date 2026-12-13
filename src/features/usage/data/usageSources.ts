import { remoteRequest } from "../../connections/public/connections";
import { localHostRequest } from "../../connections/public/localHost";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import type { RemoteMachine } from "../../connections/public/protocol";
import {
  HOST_USAGE_LEDGER_QUERY_METHOD,
  type UsageLedgerQueryResult,
} from "../../../shared/model/host-contracts/usage-ledger";
import {
  HOST_USAGE_ROWS_METHOD,
  type UsageRowsResult,
} from "../../../shared/model/host-contracts/usage-rows";
import { TimeoutError, withTimeout } from "../../../shared/lib/withTimeout";
import { t } from "../../../shared/i18n";
import {
  isProviderAccountKind,
  type ProviderAccount,
} from "../../providers/public/providerAccounts";
import {
  fetchModelPrices,
  fetchProviderUsage,
  type ModelPrices,
  type UsageRow,
} from "../../providers/public/providerUsage";
import type { UsageTurnReport } from "../model/usageAnalytics";

export type UsageAccountRead = { account: ProviderAccount; rows: UsageRow[]; failed: boolean };
export type UsageSources = {
  reports: Promise<UsageAccountRead[]>;
  /** Null when the recorded-turn read failed. */
  turns: Promise<UsageTurnReport | null>;
  /** Null when the price list is unavailable. */
  prices: Promise<ModelPrices | null>;
  /** Null when the Host does not support `usage.ledger.query` or the read failed. */
  ledger: Promise<UsageLedgerQueryResult | null>;
};

/** Recorded turns of this computer's sessions, read from its Host. Rejects when the read fails. */
export function readRecordedTurns(sinceMs: number, untilMs: number): Promise<UsageTurnReport> {
  return localHostRequest<UsageTurnReport>("usage.turns.read", { sinceMs, untilMs });
}

/** Only requested by the local desktop button. Never merged into provider spend. */
export async function checkBykitUsage() {
  const untilMs = Date.now();
  const result = await localHostRequest<UsageLedgerQueryResult>(HOST_USAGE_LEDGER_QUERY_METHOD, {
    sinceMs: untilMs - 86400000,
    untilMs,
    includeSessions: false,
    bykitAudit: true,
  });
  return result.bykit?.report;
}

/**
 * Usage ledger of this computer across all providers, accounts, and agent roles, read from its Host.
 * Returns null when the Host does not support `usage.ledger.query` yet or the read fails.
 */
export async function readLocalUsageLedger(
  sinceMs: number,
  untilMs: number,
  includeSessions = true,
): Promise<UsageLedgerQueryResult | null> {
  try {
    const ledger = await localHostRequest<UsageLedgerQueryResult>(HOST_USAGE_LEDGER_QUERY_METHOD, {
      ...(!includeSessions && { includeSessions: false }),
      sinceMs: Math.max(0, Math.floor(sinceMs)),
      ...(Number.isFinite(untilMs) && untilMs > 0 ? { untilMs: Math.floor(untilMs) } : {}),
    });
    return Array.isArray(ledger?.rollups) && Array.isArray(ledger.sessions) && ledger.coverage
      ? ledger
      : null;
  } catch {
    return null;
  }
}

/**
 * The reads behind every Usage figure: provider logs per account, recorded turns, prices, and ledger.
 * The dashboard and the voice report share it so both see the same sources for one interval.
 */
export function loadUsageSources(
  accounts: readonly ProviderAccount[],
  sinceMs: number,
  untilMs: number,
  dashboard?: { includeSessions: boolean; preview: (result: UsageLedgerQueryResult) => boolean },
): UsageSources {
  // Voice reports consume raw turns. The dashboard only needs them on legacy Hosts.
  const ledger = dashboard
    ? readLocalUsageLedger(sinceMs, untilMs, dashboard.includeSessions).then(async (result) => {
        if (!result?.coverage.refreshing || !dashboard.preview(result)) return result;
        return (await readLocalUsageLedger(sinceMs, untilMs, dashboard.includeSessions)) ?? result;
      })
    : Promise.resolve(null);
  return {
    reports: ledger.then((result) =>
      result
        ? []
        : Promise.all(
            accounts.map(async (account): Promise<UsageAccountRead> => {
              try {
                const report = await fetchProviderUsage(
                  account.provider,
                  account.id,
                  Math.floor(sinceMs / 900_000) * 900_000,
                );
                return { account, rows: report.rows, failed: false };
              } catch {
                return { account, rows: [], failed: true };
              }
            }),
          ),
    ),
    turns: ledger.then((result) =>
      result
        ? { turns: [], truncated: false }
        : readRecordedTurns(sinceMs, untilMs).catch(() => null),
    ),
    prices: fetchModelPrices().catch(() => null),
    ledger,
  };
}

/** A remote read waits this long; the Host scans up to 90 days of logs on a cold cache. */
export const MACHINE_USAGE_TIMEOUT_MS = 30_000;

export type MachineUsageRead =
  | {
      machine: { id: string; label: string };
      status: "ok";
      accounts: UsageAccountRead[];
      /** Start the Host actually read, later than requested when it clamped the window. */
      sinceMs: number;
      truncated: boolean;
      /** Present when the remote Host answered `usage.ledger.query`. */
      ledger?: UsageLedgerQueryResult;
    }
  | { machine: { id: string; label: string }; status: "unavailable" };

/** Saved machines other than this computer, one entry per Host (equal environment id). */
export function otherUsageMachines(
  machines: readonly RemoteMachine[],
): { id: string; label: string }[] {
  const seen = new Set<string>();
  const result: { id: string; label: string }[] = [];
  for (const machine of machines) {
    if (isLocalSyncMachine(machine)) continue;
    const key = machine.environmentId || machine.id;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ id: machine.id, label: machine.name });
  }
  return result;
}

type ReadRows = (machineId: string, sinceMs: number) => Promise<UsageRowsResult>;
type ReadLedger = (
  machineId: string,
  sinceMs: number,
  untilMs?: number,
  includeSessions?: boolean,
) => Promise<UsageLedgerQueryResult>;
export type MachineUsageReadOptions = {
  includeSessions?: boolean;
  untilMs?: number;
  readRows?: ReadRows;
  readLedger?: ReadLedger;
};

const defaultReadRows: ReadRows = (machineId, sinceMs) =>
  withTimeout(
    remoteRequest<UsageRowsResult>(machineId, HOST_USAGE_ROWS_METHOD, { sinceMs }),
    MACHINE_USAGE_TIMEOUT_MS,
    HOST_USAGE_ROWS_METHOD,
  );

const defaultReadLedger: ReadLedger = (machineId, sinceMs, untilMs, includeSessions) =>
  withTimeout(
    remoteRequest<UsageLedgerQueryResult>(machineId, HOST_USAGE_LEDGER_QUERY_METHOD, {
      ...(includeSessions === false && { includeSessions: false }),
      sinceMs,
      ...(untilMs != null && Number.isFinite(untilMs) && untilMs > 0
        ? { untilMs: Math.floor(untilMs) }
        : {}),
    }),
    MACHINE_USAGE_TIMEOUT_MS,
    HOST_USAGE_LEDGER_QUERY_METHOD,
  );

/**
 * Usage of every other machine, read in parallel through its Host. Prefers `usage.ledger.query`
 * and falls back to legacy `usage.rows.read` when the remote Host does not support the ledger yet.
 * A machine that fails or answers late is `unavailable` and never holds back the others or this computer.
 * Legacy rows become dashboard accounts (`<machine id>/<account id>`), named after the machine, so two
 * machines' default accounts stay apart.
 */
export function loadMachineUsage(
  machines: readonly { id: string; label: string }[],
  sinceMs: number,
  readRowsOrOptions: ReadRows | number | MachineUsageReadOptions = {},
): Promise<MachineUsageRead[]> {
  const options: MachineUsageReadOptions =
    typeof readRowsOrOptions === "function"
      ? { readRows: readRowsOrOptions }
      : typeof readRowsOrOptions === "number"
        ? { untilMs: readRowsOrOptions, readLedger: defaultReadLedger }
        : { readLedger: defaultReadLedger, ...readRowsOrOptions };
  const readRows = options.readRows ?? defaultReadRows;
  const readLedger = options.readLedger;
  const clampedSince = Math.max(0, Math.floor(sinceMs));

  return Promise.all(
    machines.map(async (machine): Promise<MachineUsageRead> => {
      if (readLedger) {
        try {
          let ledger = await readLedger(
            machine.id,
            clampedSince,
            options.untilMs,
            options.includeSessions,
          );
          if (ledger.coverage.refreshing) {
            ledger = await readLedger(
              machine.id,
              clampedSince,
              options.untilMs,
              options.includeSessions,
            ).catch(() => ledger);
          }
          return {
            machine,
            status: "ok",
            sinceMs: ledger.sinceMs,
            truncated: ledger.coverage.truncatedRollups,
            accounts: [],
            ledger,
          };
        } catch (error) {
          if (error instanceof TimeoutError) return { machine, status: "unavailable" };
        }
      }
      try {
        const result = await readRows(machine.id, clampedSince);
        return {
          machine,
          status: "ok",
          sinceMs: result.sinceMs,
          truncated: result.coverage.truncated,
          accounts: result.accounts.map((entry) => ({
            account: {
              id: `${machine.id}/${entry.accountId}`,
              provider: entry.provider,
              label: `${machine.label} · ${
                entry.accountId === "default" ? t("Default account") : entry.label
              }`,
              ...(isProviderAccountKind(entry.kind) ? { kind: entry.kind } : {}),
            },
            rows: entry.rows,
            failed: false,
          })),
        };
      } catch {
        return { machine, status: "unavailable" };
      }
    }),
  );
}
