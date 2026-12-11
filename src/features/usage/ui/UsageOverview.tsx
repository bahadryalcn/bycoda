import { Text } from "../../../shared/ui/Text";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { Disclosure } from "../../../shared/ui/Disclosure";
import {
  Activity,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from "react";
import { dateTimeFormat, formatDate, t, useLocale } from "../../../shared/i18n";
import { Alert } from "../../../shared/ui/Alert";
import { Badge } from "../../../shared/ui/Badge";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError } from "../../../shared/ui/InlineError";
import { Button } from "../../../shared/ui/Button";
import { CountBadge } from "../../../shared/ui/CountBadge";
import { Popover } from "../../../shared/ui/Popover";
import { TabStrip } from "../../../shared/ui/Tabs";
import { Select } from "../../../shared/ui/Select";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { DateTimeRangePicker } from "../../../shared/ui/DateTimeRangePicker";
import { ArrowDownCircle, Calendar, ListFilter, RefreshCw } from "../../../shared/ui/icons";
import {
  PROVIDER_ACCOUNT_PROVIDERS,
  accountDisplayLabel,
  providerAccounts,
  subscribeProviderAccounts,
} from "../../providers/model/providerAccounts";
import {
  createUsagePricing,
  type AccountUsage,
  type ModelPrices,
} from "../../providers/model/providerUsage";
import { loadUsageSources } from "../data/usageSources";
import { useMachineUsage } from "../hooks/useMachineUsage";
import { usagePresetWindow } from "../model/usageWindows";
import { subscribeUsageViewIntent, takeUsageViewIntent } from "../model/usageViewIntent";
import { useLockSnapshot } from "../../group-lock/hooks/useGroupLock";
import { isProjectLockedIn } from "../../group-lock/model/lockState";
import { RevealedSetting } from "../../../shared/ui/settings";
import { SettingsPageLoading } from "../../settings/public/settingsPageLoading";
import { recallUsageLoad, rememberUsageLoad } from "../model/usageLoadCache";
import { railGroupLookup } from "../model/railGroups";
import { ModelLabel } from "../../sessions/public/ModelLabel";
import { modelDisplayName } from "../../sessions/public/modelDisplayName";
import { searchRows, usageSampleStats } from "./usageOverviewStats";
import { subscribeProjectPathsChanged } from "../../projects/model/recents";
import {
  accountKindLabel,
  actorKindLabel,
  buildSessionTree,
  durationSamples,
  effectiveResolution,
  emptyUsageFilters,
  LOCAL_USAGE_MACHINE,
  filterUsage,
  ledgerRollupSamples,
  previousUsageWindow,
  sessionUsage,
  usageBreakdown,
  usageBuckets,
  usageCsv,
  usageSamples,
  usageTotals,
  type UsageDimension,
  type UsageFilters,
  type UsageMetric,
  type UsageResolution,
  type UsageSample,
  type UsageSessionTreeNode,
  type UsageTurnReport,
  type UsageWindow,
} from "../model/usageAnalytics";
import type {
  UsageLedgerQueryResult,
  UsageLedgerSessionRow,
} from "../../../shared/model/host-contracts/usage-ledger";
import {
  ContinuousUsageTable,
  formatMetric,
  formatUsagePercent,
  metricName,
  UsageDataNotes,
} from "./UsageCharts";
import { Contribution, TimeDistribution, UsageShare, UsageTrend } from "./UsageVisualizations";
import { usageColorMap } from "../model/usageColors";
import { QuotaHistory } from "./UsageQuotaHistory";
import { UsageRecordedSessions } from "./UsageRecordedSessions";
import {
  usageAccountLabel,
  usageLabel,
  usageProviderLabel,
  UsageProviderIdentity,
} from "./UsageProviderIdentity";
import { useRateLimitHistory } from "../../providers/model/rateLimitHistory";
import "./UsageAnalytics.css";

type Preset = "today" | "yesterday" | "7d" | "30d" | "90d" | "all" | "custom";
const presets: Preset[] = ["today", "yesterday", "7d", "30d", "90d", "all", "custom"];
function presetLabel(preset: Preset): string {
  switch (preset) {
    case "today":
      return t("Today");
    case "yesterday":
      return t("Yesterday");
    case "7d":
      return t("7 days");
    case "30d":
      return t("30 days");
    case "90d":
      return t("90 days");
    case "all":
      return t("All time");
    case "custom":
      return t("Custom date and time");
  }
}
const metricKeys: UsageMetric[] = [
  "cost",
  "tokens",
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "duration",
];
type Load = {
  queryKey: string;
  reportsKey: string;
  turnsKey: string;
  prices?: ModelPrices | null;
  usage: AccountUsage[];
  turns: UsageTurnReport | null;
  /** This machine's Host usage ledger; null when the Host has none, so the provider logs and turns stand in. */
  ledger: UsageLedgerQueryResult | null;
  ledgerKey: string;
  failed: number;
  turnsFailed: boolean;
  reportsStale: boolean;
  turnsStale: boolean;
  refreshedAt: number;
  error: string | null;
};
const initialLoad: Load = {
  queryKey: "",
  reportsKey: "",
  turnsKey: "",
  usage: [],
  turns: null,
  ledger: null,
  ledgerKey: "",
  failed: 0,
  turnsFailed: false,
  reportsStale: false,
  turnsStale: false,
  refreshedAt: 0,
  error: null,
};
/** A Host answer is used as a ledger only when it carries the ledger's lists. */
function validLedger(ledger: UsageLedgerQueryResult | null | undefined) {
  return ledger && Array.isArray(ledger.rollups) && Array.isArray(ledger.sessions) ? ledger : null;
}
/** The key a sample groups under; legacy samples have no account type or agent role yet. */
function dimensionKey(sample: UsageSample, dimension: UsageDimension): string {
  if (dimension === "accountKind") return sample.accountKind ?? "personal";
  if (dimension === "actorKind") return sample.actorKind ?? "main";
  return sample[dimension];
}
/** Sessions active inside the window; the ledger is read from the previous window's start for the comparison. */
// shortcut: a session overlapping the window edge keeps its whole-window totals; upgrade with a per-window session query.
const sessionsInWindow = (sessions: readonly UsageLedgerSessionRow[], window: UsageWindow) =>
  sessions.filter((row) => row.lastActivityAt >= window.start && row.startedAt < window.end);
/** Keeps the tree roots whose own session or any subagent matches the search. */
function searchTree(
  nodes: UsageSessionTreeNode[],
  query: string,
  locale: string,
): UsageSessionTreeNode[] {
  const needle = query.trim().toLocaleLowerCase(locale);
  if (!needle) return nodes;
  const matches = (node: UsageSessionTreeNode): boolean =>
    `${node.title} ${node.subagentLabel ?? ""} ${node.project} ${node.accountLabel}`
      .toLocaleLowerCase(locale)
      .includes(needle) || node.children.some(matches);
  return nodes.filter(matches);
}
// A custom range keeps its own window; relative presets share their calendar math with the voice report.
const presetWindow = (preset: Preset, now: number): UsageWindow =>
  usagePresetWindow(preset === "custom" ? "today" : preset, now);

/** Compact label for a custom or drilled-down date/time window. */
function formatCustomWindow(window: UsageWindow): string {
  const start = new Date(window.start);
  const end = new Date(window.end);
  const singleDay =
    start.getHours() === 0 &&
    start.getMinutes() === 0 &&
    end.getHours() === 0 &&
    end.getMinutes() === 0 &&
    window.end - window.start <= 86_400_000;
  if (singleDay) {
    return formatDate(window.start, { month: "short", day: "numeric" });
  }
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();
  if (sameDay) {
    return `${formatDate(window.start, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })} – ${formatDate(window.end, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })}`;
  }
  const hasTime =
    start.getHours() !== 0 ||
    start.getMinutes() !== 0 ||
    end.getHours() !== 0 ||
    end.getMinutes() !== 0;
  const options = hasTime
    ? ({
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      } as const)
    : ({ month: "short", day: "numeric" } as const);
  return `${formatDate(window.start, options)} – ${formatDate(window.end, options)}`;
}

function viewForSetting(revealed: string | null, fallback: string) {
  switch (revealed) {
    case "account-limits":
    case "usage-budgets":
    case "show-remaining-usage":
      return "limits";
    case "provider-usage":
      return "projects";
    case "cost-overview":
      return "overview";
    default:
      return fallback;
  }
}

export function UsageOverview({
  refresh = 0,
  limits,
  limitsOnly = false,
  onRefresh,
}: {
  refresh?: number;
  /** Page-level reload; the toolbar refresh calls it on every tab. Without it the page reloads its own usage. */
  onRefresh?: () => void;
  limits?: (filters: UsageFilters) => ReactNode;
  limitsOnly?: boolean;
}) {
  const locale = useLocale();
  const revealed = useContext(RevealedSetting);
  const [selection, setSelection] = useState(() => ({
    view: viewForSetting(revealed, "overview"),
    revealed,
  }));
  const view = limitsOnly ? "limits" : selection.view;
  const [limitsVisited, setLimitsVisited] = useState(view === "limits");
  if (view === "limits" && !limitsVisited) setLimitsVisited(true);
  const setView = (next: string) => {
    setSelection({ view: next, revealed });
  };
  if (selection.revealed !== revealed) {
    setSelection({ revealed, view: viewForSetting(revealed, view) });
  }
  const [preset, setPreset] = useState<Preset>("30d");
  const [lastStandardPreset, setLastStandardPreset] = useState<Exclude<Preset, "custom">>("30d");
  const [interval, setInterval] = useState<UsageWindow>(() => presetWindow("30d", Date.now()));
  const [appliedRefresh, setAppliedRefresh] = useState(refresh);
  // Update before committing effects, so a workspace refresh never queries the
  // expired interval before moving a relative preset forward.
  if (appliedRefresh !== refresh) {
    setAppliedRefresh(refresh);
    if (preset !== "custom") setInterval(presetWindow(preset, Date.now()));
  }
  const [filters, setFilters] = useState<UsageFilters>(emptyUsageFilters);
  const [metric, setMetric] = useState<UsageMetric>("cost");
  const [overviewDimension, setOverviewDimension] = useState<UsageDimension>("provider");
  const [projectDimension, setProjectDimension] = useState<UsageDimension>("project");
  const dimension = view === "projects" ? projectDimension : overviewDimension;
  const setDimension = view === "projects" ? setProjectDimension : setOverviewDimension;
  const [resolution, setResolution] = useState<UsageResolution>("day");
  const [openFilters, setOpenFilters] = useState(false);
  // The date range has one owner: the preset Select. Its picker opens from there.
  const [openDateRange, setOpenDateRange] = useState(false);
  const dateAnchor = useRef<HTMLDivElement>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [showProjectTable, setShowProjectTable] = useState(false);
  const [reload, setReload] = useState(0);
  const [version, setVersion] = useState(0);
  const [load, setLoad] = useState<Load>(() => recallUsageLoad(interval, initialLoad));
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the shared usage cache in sync with complete interval snapshots for reopening the page
  useEffect(() => {
    if (load.reportsKey === load.queryKey && load.turnsKey === load.queryKey)
      rememberUsageLoad(load);
  }, [load]);
  const { prices } = load;
  const [search, setSearch] = useState("");
  const [selectedSession, setSelectedSession] = useState<string | null>(null);
  const filterAnchor = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listens to provider account changes while the usage dashboard is mounted
  useEffect(() => subscribeProviderAccounts(() => setVersion((v) => v + 1)), []);
  // A requested view (for example from a voice report) applies the report's exact window, filters and metric.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listens to the usage view request store while the dashboard is mounted
  useEffect(() => {
    if (limitsOnly) return;
    const apply = () => {
      const intent = takeUsageViewIntent();
      if (!intent) return;
      setPreset(intent.preset);
      if (intent.preset !== "custom") setLastStandardPreset(intent.preset);
      setInterval(intent.window);
      setFilters(intent.filters);
      setMetric(intent.metric);
      setResolution(intent.resolution);
      setSelectedSession(null);
      setSelection({ view: "overview", revealed });
    };
    apply();
    return subscribeUsageViewIntent(apply);
  }, [limitsOnly, revealed]);
  const accounts = useMemo(() => PROVIDER_ACCOUNT_PROVIDERS.flatMap(providerAccounts), [version]);
  const quotaHistory = useRateLimitHistory(view === "limits" && preset === "all");
  const pricing = useMemo(() => createUsagePricing(prices?.models), [prices]);
  const since = preset === "all" ? 0 : Math.max(0, previousUsageWindow(interval).start);
  const queryKey = `${since}:${interval.end}:${reload}:${refresh}:${version}`;
  const machineUsage = useMachineUsage(
    since,
    `${interval.end}:${reload}:${refresh}`,
    !limitsOnly && view !== "limits",
    interval.end,
  );
  const otherMachines = machineUsage.machines;
  const localReady =
    load.reportsKey === queryKey && load.turnsKey === queryKey && load.ledgerKey === queryKey;
  const ledger = validLedger(load.ledger);
  const refreshing = !limitsOnly && (!localReady || machineUsage.loading);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- synchronizes external account reports with the selected interval and ignores superseded results
  useEffect(() => {
    if (limitsOnly) return;
    let cancelled = false;
    const sources = loadUsageSources(accounts, since, interval.end);
    void sources.prices.then((nextPrices) => {
      if (!cancelled) setLoad((previous) => ({ ...previous, prices: nextPrices }));
    });
    void sources.reports.then((reports) => {
      if (cancelled) return;
      const failed = reports.filter((r) => r.failed).length;
      setLoad((previousLoad) => ({
        ...previousLoad,
        queryKey: previousLoad.turnsKey === queryKey ? queryKey : previousLoad.queryKey,
        reportsKey: queryKey,
        usage: reports.map(({ account, rows, failed: unavailable }) => ({
          account,
          rows: unavailable
            ? (previousLoad.usage.find(
                (r) => r.account.id === account.id && r.account.provider === account.provider,
              )?.rows ?? [])
            : rows,
        })),
        failed,
        reportsStale: reports.some(
          ({ account, failed }) =>
            failed &&
            previousLoad.usage.some(
              (report) =>
                report.account.id === account.id &&
                report.account.provider === account.provider &&
                report.rows.length > 0,
            ),
        ),
        refreshedAt: previousLoad.turnsKey === queryKey ? Date.now() : previousLoad.refreshedAt,
        error:
          accounts.length > 0 && failed === accounts.length
            ? "Usage could not be read for the selected accounts. Reload usage to try again."
            : null,
      }));
    });
    void sources.turns.then((turns) => {
      if (cancelled) return;
      setLoad((previous) => ({
        ...previous,
        queryKey: previous.reportsKey === queryKey ? queryKey : previous.queryKey,
        turnsKey: queryKey,
        turns: turns ?? previous.turns,
        turnsFailed: turns === null,
        turnsStale: turns === null && previous.turns !== null,
        refreshedAt: previous.reportsKey === queryKey ? Date.now() : previous.refreshedAt,
      }));
    });
    void sources.ledger.then((nextLedger) => {
      if (cancelled) return;
      setLoad((previous) => ({
        ...previous,
        ledger: validLedger(nextLedger),
        ledgerKey: queryKey,
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [accounts, since, interval.end, queryKey, limitsOnly]);
  const lock = useLockSnapshot();
  const [groupRevision, setGroupRevision] = useState(0);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listens for external project path changes to refresh usage grouping
  useEffect(() => subscribeProjectPathsChanged(() => setGroupRevision((value) => value + 1)), []);
  const groupFor = useMemo(() => railGroupLookup(), [load, lock, groupRevision]);
  // The Host ledger carries tokens, cost and agent time for every provider, account and role. Without
  // it this machine falls back to the provider logs plus recorded turns; older remote Hosts send rows.
  const samples = useMemo(() => {
    const visible = (project: string) => !project || !isProjectLockedIn(lock, project);
    const ledgers = [
      ...(ledger ? [{ machine: LOCAL_USAGE_MACHINE, ledger }] : []),
      ...machineUsage.ledgerResults,
    ];
    return [
      ...usageSamples(
        [...(ledger ? [] : load.usage), ...machineUsage.usage].map(
          ({ account, rows, machine }) => ({
            account,
            machine,
            rows: rows.filter((row) => visible(row.project)),
          }),
        ),
        pricing,
        groupFor,
      ),
      ...ledgers.flatMap((entry) =>
        ledgerRollupSamples(
          entry.ledger.rollups.filter((row) => visible(row.project)),
          pricing,
          groupFor,
          entry.machine,
        ),
      ),
    ];
  }, [ledger, load.usage, machineUsage.usage, machineUsage.ledgerResults, lock, pricing, groupFor]);
  const turns = useMemo(
    () =>
      load.turns?.turns.filter((turn) => !turn.project || !isProjectLockedIn(lock, turn.project)) ??
      [],
    [load.turns, lock],
  );
  const window = useMemo(
    () =>
      preset === "all"
        ? {
            start:
              view === "limits"
                ? quotaHistory.samples.reduce(
                    (first, sample) => Math.min(first, sample.at),
                    interval.end - 86_400_000,
                  )
                : samples.reduce(
                    (n, s) => Math.min(n, s.at),
                    turns.reduce(
                      (n, turn) => Math.min(n, turn.startedAt),
                      interval.end - 86_400_000,
                    ),
                  ),
            end: interval.end,
          }
        : interval,
    [interval, preset, samples, turns, quotaHistory, view],
  );
  const filtered = useMemo(() => filterUsage(samples, filters, window), [samples, filters, window]);
  const previous = useMemo(
    () => filterUsage(samples, filters, previousUsageWindow(window)),
    [samples, filters, window],
  );
  // Ledger rollups already carry agent time; recorded turns add it only without a ledger.
  const runtime = useMemo(
    () =>
      (ledger ? [] : durationSamples(turns, window, filters, groupFor)).map((sample) => ({
        ...sample,
        accountLabel:
          accounts.find((account) => `${account.provider}:${account.id}` === sample.account)
            ?.label ?? sample.accountLabel,
      })),
    [ledger, turns, window, filters, groupFor, accounts],
  );
  const sessions = useMemo(
    () => sessionUsage(turns, window, filters, pricing, groupFor),
    [turns, window, filters, pricing, groupFor],
  );
  // Parent -> subagent sessions of every machine whose Host has a ledger; null keeps the turn-based table.
  // When only a remote machine has a ledger, local legacy turns are converted into top-level tree nodes so nothing disappears.
  const ledgerSessionTree = useMemo(() => {
    const ledgers = [
      ...(ledger ? [{ machine: LOCAL_USAGE_MACHINE, ledger }] : []),
      ...machineUsage.ledgerResults,
    ];
    if (!ledgers.length) return null;
    const fromLedgers = ledgers.flatMap((entry) =>
      buildSessionTree(
        sessionsInWindow(entry.ledger.sessions, window).filter(
          (row) => !row.project || !isProjectLockedIn(lock, row.project),
        ),
        filters,
        pricing,
        groupFor,
        entry.machine,
      ),
    );
    if (ledger || !sessions.length) return fromLedgers;
    const localFallback = buildSessionTree(
      sessions.map((row) => ({
        sessionId: row.key,
        parentSessionId: null,
        title: row.title,
        project: row.project,
        provider: row.provider,
        accountId: "default",
        accountLabel: "Default account",
        accountKind: "personal" as const,
        actorKind: "main" as const,
        subagentLabel: null,
        model: "",
        turns: row.turns,
        timedTurns: row.timedTurns,
        meteredTurns: row.meteredTurns,
        durationMs: row.duration,
        input: row.input,
        output: row.output,
        cacheRead: row.cacheRead,
        cacheWrite5m: row.cacheWrite,
        cacheWrite1h: 0,
        startedAt: window.start,
        lastActivityAt: window.end,
      })),
      filters,
      pricing,
      groupFor,
      LOCAL_USAGE_MACHINE,
    );
    return [...localFallback, ...fromLedgers];
  }, [ledger, machineUsage.ledgerResults, sessions, window, lock, filters, pricing, groupFor]);
  const chartSamples = useMemo(() => [...filtered, ...runtime], [filtered, runtime]);
  const actualResolution = effectiveResolution(window, resolution);
  const chart = useMemo(
    () => usageBuckets(chartSamples, window, actualResolution, dimension, metric),
    [chartSamples, window, actualResolution, dimension, metric],
  );
  // Provider-log samples carry no agent time, so the sum over both lists counts each figure once.
  const totals = useMemo(() => usageTotals(chartSamples), [chartSamples]);
  const previousTotals = useMemo(() => usageTotals(previous), [previous]);
  const breakdown = useMemo(
    () => usageBreakdown(chartSamples, dimension, metric),
    [chartSamples, dimension, metric],
  );
  const providers = useMemo(
    () => usageBreakdown(chartSamples, "provider", metric),
    [chartSamples, metric],
  );
  const projects = useMemo(
    () => usageBreakdown(chartSamples, "project", metric),
    [chartSamples, metric],
  );
  const models = useMemo(
    () =>
      usageBreakdown(chartSamples, "model", metric).map((row) => ({
        ...row,
        providers: row.provider ? [row.provider] : [],
      })),
    [chartSamples, metric],
  );
  const colors = useMemo(
    () => usageColorMap(accounts, chartSamples, dimension),
    [accounts, chartSamples, dimension],
  );
  const providerColors = useMemo(
    () => usageColorMap(accounts, chartSamples, "provider"),
    [accounts, chartSamples],
  );
  const projectColors = useMemo(
    () => usageColorMap(accounts, chartSamples, "project"),
    [accounts, chartSamples],
  );
  const modelColors = useMemo(
    () => usageColorMap(accounts, chartSamples, "model"),
    [accounts, chartSamples],
  );
  const { baseOptions, modelProviders } = useMemo(() => {
    const result = Object.fromEntries(
      (Object.keys(emptyUsageFilters()) as (keyof UsageFilters)[]).map((key) => [
        key,
        new Map<string, string>(),
      ]),
    ) as Record<keyof UsageFilters, Map<string, string>>;
    const modelProviders = new Map<string, (typeof samples)[number]["provider"]>();
    for (const s of [...samples, ...runtime]) {
      result.provider.set(s.provider, usageProviderLabel(s.provider));
      result.account.set(
        s.account,
        `${usageProviderLabel(s.provider)} · ${usageAccountLabel(s.accountLabel)}`,
      );
      const accountKind = s.accountKind ?? "personal";
      result.accountKind.set(accountKind, s.accountKindLabel ?? accountKindLabel(accountKind));
      const actorKind = s.actorKind ?? "main";
      result.actorKind.set(actorKind, s.actorKindLabel ?? actorKindLabel(actorKind));
      modelProviders.set(s.model, s.provider);
      result.project.set(s.project, s.projectLabel);
      result.group.set(s.group, s.groupLabel);
      result.machine.set(s.machine, usageLabel(s.machineLabel));
    }
    for (const [model, provider] of modelProviders) {
      result.model.set(model, modelDisplayName(model, provider));
    }
    return { baseOptions: result, modelProviders };
  }, [samples, runtime, locale]);
  const options = useMemo(() => {
    const result = {
      ...baseOptions,
      provider: new Map(view === "limits" ? undefined : baseOptions.provider),
      account: new Map(view === "limits" ? undefined : baseOptions.account),
    };
    for (const account of accounts) {
      if (view === "limits" && account.provider !== "codex" && account.provider !== "claude")
        continue;
      result.provider.set(account.provider, usageProviderLabel(account.provider));
      result.account.set(
        `${account.provider}:${account.id}`,
        `${usageProviderLabel(account.provider)} · ${accountDisplayLabel(account, accounts)}`,
      );
    }
    if (view === "limits") {
      result.provider.set("grok", usageProviderLabel("grok"));
      result.account.set("grok:default", usageProviderLabel("grok"));
      result.provider.set("antigravity", usageProviderLabel("antigravity"));
      result.account.set("antigravity:default", usageProviderLabel("antigravity"));
    }
    return result;
  }, [baseOptions, accounts, view]);
  const quotaFilters = {
    ...emptyUsageFilters(),
    provider: filters.provider.filter(
      (provider) =>
        provider === "grok" ||
        provider === "antigravity" ||
        accounts.some(
          (account) =>
            account.provider === provider && (provider === "codex" || provider === "claude"),
        ),
    ),
    account: filters.account.filter(
      (key) =>
        key === "grok:default" ||
        key === "antigravity:default" ||
        accounts.some(
          (account) =>
            `${account.provider}:${account.id}` === key &&
            (account.provider === "codex" || account.provider === "claude"),
        ),
    ),
  };
  const effectiveFilters = view === "limits" ? quotaFilters : filters;
  const filterKeys: (keyof UsageFilters)[] =
    view === "limits" ? ["provider", "account"] : (Object.keys(filters) as (keyof UsageFilters)[]);
  const activeFilterCount = filterKeys.filter((key) => effectiveFilters[key].length > 0).length;
  const activeFilters = Object.entries(effectiveFilters)
    .filter(([key]) => filterKeys.includes(key as keyof UsageFilters))
    .flatMap(([key, values]) =>
      values.map((value: string) => ({ key: key as keyof UsageFilters, value })),
    );
  const names: Record<keyof UsageFilters, string> = {
    provider: t("Provider"),
    account: t("Account"),
    accountKind: t("Account type"),
    actorKind: t("Agent role"),
    project: t("Project"),
    model: t("Model"),
    group: t("Workspace"),
    machine: t("Machine"),
  };
  const chooseFilter = (key: keyof UsageFilters, value: string) => {
    setFilters((f) => ({ ...f, [key]: [value] }));
    setSelectedSession(null);
  };
  const chooseInterval = (next: UsageWindow) => {
    setPreset("custom");
    setInterval({ start: next.start, end: next.end });
    setSelectedSession(null);
  };
  const resetDateRange = () => {
    setOpenDateRange(false);
    setPreset(lastStandardPreset);
    setInterval(presetWindow(lastStandardPreset, Date.now()));
    setSelectedSession(null);
  };
  const removeFilter = (key: keyof UsageFilters, value: string) => {
    setFilters((current) => ({
      ...current,
      [key]: current[key].filter((entry) => entry !== value),
    }));
    setSelectedSession(null);
  };
  const clearActiveBar = () => {
    setFilters((current) =>
      view === "limits" ? { ...current, provider: [], account: [] } : emptyUsageFilters(),
    );
    setSelectedSession(null);
    if (preset === "custom") {
      setOpenDateRange(false);
      setPreset(lastStandardPreset);
      setInterval(presetWindow(lastStandardPreset, Date.now()));
    }
  };
  const showActiveBar = activeFilters.length > 0 || preset === "custom";
  const { unpriced, pricedTokens, activeDays, cacheSavings } = useMemo(
    () => usageSampleStats(filtered, pricing),
    [filtered, pricing],
  );
  const inputTotal = totals.input + totals.cacheRead + totals.cacheWrite;
  // The search box stays responsive; the rows filter in a later render.
  const deferredSearch = useDeferredValue(search);
  const matchedRows = useMemo(() => {
    const providersByRow = new Map<string, Set<string>>();
    for (const sample of chartSamples) {
      const key = dimensionKey(sample, dimension);
      const providers = providersByRow.get(key) ?? new Set<string>();
      providers.add(sample.provider);
      providersByRow.set(key, providers);
    }
    return searchRows(
      breakdown,
      // A model is found by its readable name and by its raw id.
      (row) => (dimension === "model" ? `${row.label} ${row.key}` : row.label),
      deferredSearch,
      locale,
    ).map((row) => ({
      ...row,
      providers: [...(providersByRow.get(row.key) ?? [])],
    }));
  }, [breakdown, chartSamples, dimension, deferredSearch, locale]);
  const sessionRows = useMemo(
    () =>
      searchRows(sessions, (row) => `${row.title} ${row.project}`, deferredSearch, locale).filter(
        (row) => !selectedSession || row.key === selectedSession,
      ),
    [sessions, deferredSearch, locale, selectedSession],
  );
  const sessionTree = useMemo(
    () => (ledgerSessionTree ? searchTree(ledgerSessionTree, deferredSearch, locale) : undefined),
    [ledgerSessionTree, deferredSearch, locale],
  );
  const turnRows = useMemo(
    () =>
      selectedSession
        ? turns
            .filter((turn) => turn.sessionId === selectedSession)
            .flatMap((turn, index) => {
              const row = sessionUsage([turn], window, filters, pricing, groupFor)[0];
              return row
                ? [
                    {
                      ...row,
                      key: `${row.key}:${turn.startedAt}:${index}`,
                      label: dateTimeFormat(locale, {
                        dateStyle: "short",
                        timeStyle: "medium",
                      }).format(turn.startedAt),
                      duration: row.timedTurns ? row.duration : null,
                      cost: row.meteredTurns > row.unpricedTurns ? row.cost : null,
                      tokens: row.meteredTurns ? row.tokens : null,
                      input: row.meteredTurns ? row.input : null,
                      output: row.meteredTurns ? row.output : null,
                      cacheRead: row.meteredTurns ? row.cacheRead : null,
                      cacheWrite: row.meteredTurns ? row.cacheWrite : null,
                    },
                  ]
                : [];
            })
        : [],
    [selectedSession, turns, window, filters, pricing, groupFor, locale],
  );
  const hasCachedUsage = load.usage.some(({ rows }) => rows.length > 0) || !!ledger?.rollups.length;
  const firstLoad = !load.refreshedAt && !hasCachedUsage && !load.turns?.turns.length;
  // With a ledger the provider logs and recorded turns only back the legacy views, so their failures do not hide it.
  const unavailable =
    !firstLoad &&
    !ledger &&
    ((!!load.error && !hasCachedUsage && !load.turns?.turns.length) ||
      (!accounts.length && load.turnsFailed && !load.turns));
  const stale = !ledger && (load.reportsStale || load.turnsStale);
  const partial =
    !unavailable &&
    (ledger
      ? ledger.coverage.truncatedRollups || ledger.coverage.truncatedSessions
      : load.failed > 0 || load.turnsFailed || !!load.turns?.truncated);
  const hasFilteredData = filtered.length > 0 || runtime.length > 0;
  const hasMeteredSamples = filtered.some((s) => s.source === "logs");
  const showAnalytics = !firstLoad && !unavailable;
  // True zero usage or an empty filter result: one empty state stands in for every panel.
  const isEmptyPeriod = showAnalytics && !refreshing && !hasFilteredData && !partial;
  const durationUnavailable = !ledger && load.turns === null;
  const metricUnavailable = metric === "duration" && durationUnavailable;
  const refreshData = () => {
    if (refreshing) return;
    if (preset !== "custom") setInterval(presetWindow(preset, Date.now()));
    setReload((v) => v + 1);
  };
  const exportCsv = () => {
    const url = URL.createObjectURL(
      new Blob(["\uFEFF", usageCsv(matchedRows)], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "bycoda-usage.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const metricTile = (key: UsageMetric) => {
    const previousValue = previousTotals[key];
    const change =
      key !== "duration" &&
      preset !== "all" &&
      previousValue > 0 &&
      !load.failed &&
      (key !== "cost" || (!unpriced.length && previous.every((s) => s.priced)))
        ? ((totals[key] - previousValue) / previousValue) * 100
        : null;
    const subline =
      key === "cost" && (!totals.tokens || pricedTokens < totals.tokens)
        ? `${t("Priced token coverage")}: ${
            totals.tokens ? formatUsagePercent((pricedTokens / totals.tokens) * 100) : "—"
          }`
        : change != null
          ? t("{p0} vs previous period", {
              p0: `${change >= 0 ? "+" : ""}${formatUsagePercent(change)}`,
            })
          : null;
    return (
      <Button
        key={key}
        variant="item"
        layout="stacked"
        align="start"
        className="usage-metric-tile"
        pressed={metric === key}
        onClick={() => setMetric(key)}
      >
        <Text size="caption" tone="muted" leading="inherit">
          {metricName(key)}
        </Text>
        <Text as="strong" size="heading" tone="primary" weight="medium" leading="inherit">
          {!(ledger ? load.ledgerKey : key === "duration" ? load.turnsKey : load.reportsKey) ||
          (!ledger && key !== "duration" && !!load.error && !filtered.length) ||
          (key === "duration" && durationUnavailable) ||
          (key !== "duration" && hasFilteredData && !hasMeteredSamples) ||
          (key === "cost" && unpriced.length > 0 && pricedTokens === 0)
            ? "—"
            : `${key === "cost" && unpriced.length ? "≥ " : ""}${formatMetric(totals[key], key)}`}
        </Text>
        {/* One subline at most, always one line tall so tiles keep equal heights. What the numbers
        are ("API-equivalent, not billed", elapsed time) is stated in the data notes. */}
        <Text as="small" size="caption" tone="muted" leading="inherit">
          {subline ?? " "}
        </Text>
      </Button>
    );
  };
  return (
    <section
      id="setting-cost-overview"
      data-setting-id="cost-overview"
      className="usage-analytics bycoda-chart-colors"
      style={
        {
          "--ui-chart-color": providerColors.get(providers[0]?.key ?? "") ?? "var(--color-accent)",
        } as CSSProperties
      }
      aria-busy={refreshing}
    >
      {view === "projects" && (!showAnalytics || metricUnavailable || isEmptyPeriod) && (
        <div id="setting-provider-usage" data-setting-id="provider-usage" />
      )}
      <div className="usage-band">
        {!limitsOnly && (
          <TabStrip
            label={t("Usage views")}
            appearance="track"
            size="md"
            value={view}
            onValueChange={setView}
            items={[
              { value: "overview", label: t("Overview") },
              { value: "projects", label: t("Projects") },
              { value: "time", label: t("Time analysis") },
              ...(limits ? [{ value: "limits", label: t("Limits") }] : []),
            ]}
          />
        )}
        <div className="usage-analytics-actions">
          <div className="usage-controls" ref={dateAnchor}>
            {otherMachines.length > 0 && view !== "limits" ? (
              <SearchableSelect
                multiple
                hideLabel
                label={t("Machine")}
                placeholder={t("All machines")}
                value={filters.machine}
                options={[
                  { value: LOCAL_USAGE_MACHINE.id, label: t("This machine") },
                  ...otherMachines.map((machine) => ({ value: machine.id, label: machine.label })),
                ]}
                onChange={(values) => {
                  // Every machine chosen is the same as no machine filter.
                  setFilters((current) => ({
                    ...current,
                    machine: values.length > otherMachines.length ? [] : values,
                  }));
                  setSelectedSession(null);
                }}
              />
            ) : null}
            <Select
              hideLabel
              controlWidth="compact"
              label={t("Date range")}
              value={preset}
              options={presets.map((value) => ({
                value,
                label: presetLabel(value),
              }))}
              onValueChange={(v) => {
                if (v === "custom") {
                  // Keeps the current interval; the picker edits it.
                  setPreset("custom");
                  setOpenDateRange(true);
                  return;
                }
                setOpenDateRange(false);
                const nextPreset = v as Exclude<Preset, "custom">;
                setPreset(nextPreset);
                setLastStandardPreset(nextPreset);
                setInterval(presetWindow(nextPreset, Date.now()));
              }}
            />
            {preset === "custom" && (
              <Button
                variant="ghost"
                iconOnly
                label={t("Edit date range")}
                selected={openDateRange}
                aria-haspopup="dialog"
                aria-expanded={openDateRange}
                onClick={() => setOpenDateRange(!openDateRange)}
              >
                <Calendar aria-hidden className="icon-sm" strokeWidth={1.75} />
              </Button>
            )}
          </div>
          <Button
            ref={filterAnchor}
            variant="ghost"
            iconOnly
            label={`${t("Filters")}${activeFilterCount ? ` (${activeFilterCount})` : ""}`}
            badge={activeFilterCount > 0 ? <CountBadge count={activeFilterCount} /> : undefined}
            selected={!!activeFilters.length}
            aria-haspopup="dialog"
            aria-expanded={openFilters}
            onClick={() => setOpenFilters(!openFilters)}
          >
            <ListFilter aria-hidden className="icon-sm" strokeWidth={1.75} />
          </Button>
          <Button
            variant="ghost"
            iconOnly
            label={t("Refresh usage")}
            disabled={refreshing}
            disabledReason={t("Wait for the current operation to finish")}
            loading={refreshing && !(view !== "limits" && (firstLoad || unavailable))}
            onClick={onRefresh ?? refreshData}
          >
            <RefreshCw aria-hidden className="icon-sm" strokeWidth={1.75} />
          </Button>
          <div className="usage-band-scope">
            <InfoPopover label={t("Data sources and coverage")}>
              <p>{limitsOnly ? t("This machine") : t("This machine · Local session logs")}</p>
              {view !== "limits" && otherMachines.length > 0 ? (
                <p>
                  {t("Other machines · Provider logs read through their Host: {p0}", {
                    p0: otherMachines.map((machine) => machine.label).join(", "),
                  })}
                </p>
              ) : null}
              <p>{dateTimeFormat().resolvedOptions().timeZone}</p>
              {view !== "limits" &&
                localReady &&
                load.refreshedAt > 0 &&
                !partial &&
                !unavailable && (
                  <p>
                    {t("Updated")}{" "}
                    {formatDate(load.refreshedAt, {
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    })}
                  </p>
                )}
              {view === "limits" ? (
                <p>
                  {t(
                    "Provider and account filters apply to account limits and history. Local budget rules keep their own scope.",
                  )}
                </p>
              ) : null}
            </InfoPopover>
          </div>
        </div>
      </div>
      {showActiveBar && (
        <div role="region" aria-label={t("Filters")} className="usage-filter-chips">
          {preset === "custom" && (
            <Badge
              size="xs"
              icon={<Calendar aria-hidden strokeWidth={1.75} />}
              onRemove={resetDateRange}
              removeLabel={t("Remove {p0}", { p0: t("Date range") })}
            >
              {formatCustomWindow(window)}
            </Badge>
          )}
          {activeFilters.map(({ key, value }) => {
            const rawLabel =
              key === "model"
                ? modelDisplayName(value, modelProviders.get(value))
                : key === "provider"
                  ? usageProviderLabel(value)
                  : usageLabel(options[key].get(value) ?? value);
            const chipText = `${names[key]}: ${rawLabel}`;
            const chipIcon =
              key === "provider" || key === "account" ? (
                <UsageProviderIdentity
                  provider={key === "provider" ? value : value.split(":")[0]}
                  label=""
                />
              ) : key === "model" ? (
                <ModelLabel model={value} harness={modelProviders.get(value)} iconOnly size="xs" />
              ) : undefined;
            return (
              <Badge
                key={`${key}:${value}`}
                size="xs"
                truncate
                icon={chipIcon}
                onRemove={() => removeFilter(key, value)}
                removeLabel={t("Remove {p0}", { p0: chipText })}
              >
                {chipText}
              </Badge>
            );
          })}
          <Button variant="ghost" size="xs" onClick={clearActiveBar}>
            {t("Clear")}
          </Button>
        </div>
      )}
      {openDateRange && preset === "custom" && (
        <Popover
          anchor={dateAnchor}
          align="start"
          width={350}
          kind="dialog"
          aria-label={t("Custom date and time")}
          variant="panel"
          onDismiss={() => setOpenDateRange(false)}
        >
          <div className="usage-filter-panel">
            <DateTimeRangePicker
              required
              minuteStep={15}
              min={new Date(0)}
              max={new Date(new Date().setHours(24, 0, 0, 0))}
              value={{ start: new Date(window.start), end: new Date(window.end) }}
              onChange={(range) => {
                setPreset("custom");
                setInterval({ start: range.start.getTime(), end: range.end.getTime() });
                setSelectedSession(null);
              }}
            />
          </div>
        </Popover>
      )}
      {openFilters && (
        <Popover
          anchor={filterAnchor}
          align="end"
          width={350}
          kind="dialog"
          aria-label={t("Filters")}
          variant="panel"
          onDismiss={() => setOpenFilters(false)}
        >
          <div className="usage-filter-panel">
            <SectionLabel>{t("Filters")}</SectionLabel>
            {filterKeys.map((key) => (
              <SearchableSelect
                key={key}
                multiple
                label={names[key]}
                placeholder={t("All")}
                value={effectiveFilters[key]}
                options={[...options[key]].map(([value, label]) => ({
                  value,
                  label: key === "model" ? label : usageLabel(label),
                  ...(key === "provider" || key === "account"
                    ? {
                        icon: (
                          <UsageProviderIdentity
                            provider={key === "provider" ? value : value.split(":")[0]}
                            label=""
                          />
                        ),
                      }
                    : {}),
                  ...(key === "model"
                    ? {
                        icon: (
                          <ModelLabel model={value} harness={modelProviders.get(value)} iconOnly />
                        ),
                        keywords: value,
                      }
                    : {}),
                }))}
                onChange={(values) => {
                  setFilters((f) => ({ ...f, [key]: values }));
                  setSelectedSession(null);
                }}
              />
            ))}
            <Button
              variant="ghost"
              onClick={() => {
                setFilters((current) =>
                  view === "limits"
                    ? { ...current, provider: [], account: [] }
                    : emptyUsageFilters(),
                );
                setSelectedSession(null);
              }}
            >
              {t("Reset filters")}
            </Button>
          </div>
        </Popover>
      )}
      {view !== "limits" && firstLoad && (
        // Reserves the height the tiles and panels take, so the content does not jump in below it.
        <div className="usage-first-load">
          <SettingsPageLoading label={t("Loading usage…")} />
        </div>
      )}
      {view !== "limits" && unavailable && (
        <InlineError retry={{ onRetry: refreshData, pending: refreshing }}>
          {load.error
            ? t("Usage could not be read for the selected accounts. Reload usage to try again.")
            : t(
                "Recorded session logs could not be read. Duration and session totals may be incomplete.",
              )}
        </InlineError>
      )}
      {view !== "limits" && machineUsage.unavailable.length > 0 && (
        <Alert tone="warning">
          {t("Usage of {p0} could not be read. It is not included.", {
            p0: machineUsage.unavailable.map((machine) => machine.label).join(", "),
          })}
        </Alert>
      )}
      {view !== "limits" &&
        otherMachines.length > 0 &&
        ((machineUsage.coveredSince !== null && machineUsage.coveredSince > since) ||
          machineUsage.truncated) && (
          <Text as="p" size="caption" tone="muted" leading="inherit">
            {machineUsage.truncated
              ? t("Other machines' usage is limited to its newest rows. Select a shorter interval.")
              : t("Other machines show at most their last 90 days of usage.")}
          </Text>
        )}
      {view !== "limits" && partial && (
        <Alert tone="warning">
          {!ledger &&
            (load.failed > 0 || stale) &&
            (stale
              ? t("Previous usage remains visible. Some sources could not be refreshed.")
              : t("Some account logs could not be read. Totals are partial."))}
          {ledger && (ledger.coverage.truncatedRollups || ledger.coverage.truncatedSessions) && (
            <p>{t("Usage is limited to its newest records. Select a shorter interval.")}</p>
          )}
          {!ledger && load.turnsFailed && (
            <p>
              {t(
                "Recorded session logs could not be read. Duration and session totals may be incomplete.",
              )}
            </p>
          )}
          {!ledger && load.turns?.truncated ? (
            <p>
              {t("Session data is limited to the latest 50,000 turns. Select a shorter interval.")}
            </p>
          ) : null}
        </Alert>
      )}
      {view !== "limits" && showAnalytics && (
        <>
          {prices === undefined && !isEmptyPeriod && (
            <Text as="p" size="caption" tone="muted" leading="inherit">
              {t("Using built-in prices while model prices load.")}
            </Text>
          )}
          {/* One empty state replaces every tile, chart and panel; refreshing is shown by aria-busy. */}
          {isEmptyPeriod ? (
            <EmptyState
              context="panel"
              kind={activeFilters.length || preset === "custom" ? "filtered" : "empty"}
              illustration={activeFilters.length ? "search-empty" : "no-data"}
              description={
                activeFilters.length
                  ? t("No usage matches these filters.")
                  : t("No usage recorded in this period.")
              }
              {...(activeFilters.length
                ? {
                    onReset: () => {
                      setFilters(emptyUsageFilters());
                      setSelectedSession(null);
                    },
                    resetLabel: t("Reset filters"),
                  }
                : preset === "custom"
                  ? {
                      onReset: resetDateRange,
                      resetLabel: t("Reset"),
                    }
                  : {})}
            />
          ) : null}
          {isEmptyPeriod
            ? null
            : view === "overview" && (
                <div className="usage-kpi-section">
                  <div role="group" aria-label={t("Chart metric")} className="usage-metrics">
                    {(["cost", "tokens", "duration"] as UsageMetric[]).map(metricTile)}
                  </div>
                  <Disclosure
                    size="sm"
                    tone="muted"
                    className="usage-details-disclosure"
                    summary={t("Usage details")}
                    open={showDetails}
                    onOpenChange={setShowDetails}
                  >
                    {showDetails ? (
                      <>
                        <div role="group" aria-label={t("Chart metric")} className="usage-metrics">
                          {(["input", "output", "cacheRead", "cacheWrite"] as UsageMetric[]).map(
                            metricTile,
                          )}
                        </div>
                        <Text
                          as="div"
                          size="caption"
                          tone="muted"
                          leading="inherit"
                          className="usage-facts"
                        >
                          <span>
                            {t("Cache hit rate")}{" "}
                            <Text as="b" size="inherit" tone="primary" weight="medium">
                              {inputTotal
                                ? formatUsagePercent((totals.cacheRead / inputTotal) * 100)
                                : "—"}
                            </Text>
                          </span>
                          <span>
                            {t("Cache savings")}{" "}
                            <Text as="b" size="inherit" tone="primary" weight="medium">
                              {unpriced.length ? "≥ " : ""}
                              {formatMetric(cacheSavings, "cost")}
                            </Text>
                          </span>
                          <span>
                            {t("Active days")}{" "}
                            <Text as="b" size="inherit" tone="primary" weight="medium">
                              {activeDays}
                            </Text>
                          </span>
                          <span>
                            {t("Cost per active day")}{" "}
                            <Text as="b" size="inherit" tone="primary" weight="medium">
                              {activeDays
                                ? `${unpriced.length ? "≥ " : ""}${formatMetric(totals.cost / activeDays, "cost")}`
                                : "—"}
                            </Text>
                          </span>
                        </Text>
                      </>
                    ) : null}
                  </Disclosure>
                </div>
              )}
          {!isEmptyPeriod && view === "overview" && actualResolution !== resolution && (
            <Text as="p" size="caption" tone="muted" leading="inherit">
              {t(
                "The chart uses a coarser resolution to show the entire interval. Select a shorter range for more detail.",
              )}
            </Text>
          )}
          {!isEmptyPeriod && !limitsOnly && view !== "limits" && view !== "projects" && (
            <div
              role="group"
              aria-label={t("Chart options")}
              className="usage-controls usage-chart-options"
            >
              {/* The metric tiles choose the metric on Overview; Time analysis chooses it here. */}
              {view !== "overview" && (
                <Select
                  hideLabel
                  controlWidth="compact"
                  label={t("Chart metric")}
                  value={metric}
                  onValueChange={(v) => setMetric(v as UsageMetric)}
                  options={metricKeys.map((value) => ({
                    value,
                    label: metricName(value),
                  }))}
                />
              )}
              {view === "overview" && (
                <>
                  <Select
                    hideLabel
                    controlWidth="compact"
                    label={t("Group by")}
                    value={dimension}
                    onValueChange={(v) => setDimension(v as UsageDimension)}
                    options={(
                      [
                        "provider",
                        "account",
                        "accountKind",
                        "actorKind",
                        "model",
                        "project",
                        ...(otherMachines.length ? (["machine"] as const) : []),
                      ] as const
                    ).map((value) => ({
                      value,
                      label: names[value],
                    }))}
                  />
                  <Select
                    hideLabel
                    controlWidth="compact"
                    label={t("Resolution")}
                    value={resolution}
                    onValueChange={(v) => setResolution(v as UsageResolution)}
                    options={[
                      { value: "15m", label: t("15 minutes") },
                      { value: "hour", label: t("Hourly") },
                      { value: "day", label: t("Daily") },
                      { value: "week", label: t("Weekly") },
                    ]}
                  />
                </>
              )}
            </div>
          )}
          {!isEmptyPeriod && view === "overview" && !metricUnavailable && (
            <>
              <div className="usage-overview-main">
                <UsageTrend
                  {...chart}
                  metric={metric}
                  resolution={actualResolution}
                  percent={false}
                  onSelect={chooseInterval}
                  colors={colors}
                  dimension={dimension}
                />
                <UsageShare
                  rows={providers}
                  metric={metric}
                  colors={providerColors}
                  onSelect={(value) => chooseFilter("provider", value)}
                  activeKey={filters.provider.length === 1 ? filters.provider[0] : null}
                  onClear={() => setFilters((f) => ({ ...f, provider: [] }))}
                />
              </div>
              <div className="usage-analysis-grid">
                <Contribution
                  title={t("Leading projects")}
                  rows={projects}
                  metric={metric}
                  colors={projectColors}
                  onSelect={(value) => {
                    chooseFilter("project", value);
                    setView("projects");
                  }}
                />
                <Contribution
                  title={t("By model")}
                  rows={models}
                  metric={metric}
                  colors={modelColors}
                  onSelect={(value) => chooseFilter("model", value)}
                />
              </div>
            </>
          )}
          {!isEmptyPeriod && view === "time" && !metricUnavailable && (
            <TimeDistribution
              samples={chartSamples}
              metric={metric}
              window={window}
              onSelect={chooseInterval}
              onClear={preset === "custom" ? resetDateRange : undefined}
              colors={providerColors}
            />
          )}
          {!isEmptyPeriod && view === "projects" && !metricUnavailable && (
            <>
              <div
                className="usage-projects-toolbar"
                id="setting-provider-usage"
                data-setting-id="provider-usage"
              >
                <div
                  role="group"
                  aria-label={t("Chart options")}
                  className="usage-controls usage-chart-options"
                >
                  <Select
                    hideLabel
                    controlWidth="compact"
                    label={t("Chart metric")}
                    value={metric}
                    onValueChange={(v) => setMetric(v as UsageMetric)}
                    options={metricKeys.map((value) => ({
                      value,
                      label: metricName(value),
                    }))}
                  />
                  <Select
                    hideLabel
                    controlWidth="compact"
                    label={t("Group by")}
                    value={dimension}
                    onValueChange={(v) => setDimension(v as UsageDimension)}
                    options={(
                      [
                        "provider",
                        "account",
                        "accountKind",
                        "actorKind",
                        "model",
                        "project",
                        ...(otherMachines.length ? (["machine"] as const) : []),
                      ] as const
                    ).map((value) => ({
                      value,
                      label: names[value],
                    }))}
                  />
                </div>
                <div className="usage-controls usage-search-actions">
                  <SearchInput
                    appearance="field"
                    fieldSize="sm"
                    textSize="secondary"
                    containerClassName="usage-search-field"
                    aria-label={t("Search usage")}
                    placeholder={t("Search usage")}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!matchedRows.length}
                    onClick={exportCsv}
                  >
                    <ArrowDownCircle aria-hidden className="icon-sm" strokeWidth={1.75} />
                    {t("Export CSV")}
                  </Button>
                </div>
              </div>
              <Contribution
                title={names[dimension]}
                rows={matchedRows}
                total={usageTotals(breakdown)[metric]}
                metric={metric}
                colors={colors}
                onSelect={(value) => chooseFilter(dimension, value)}
              />
              <Disclosure
                summary={t("Show as table")}
                size="sm"
                tone="muted"
                open={showProjectTable}
                onOpenChange={setShowProjectTable}
              >
                <ContinuousUsageTable
                  stateKey={JSON.stringify(["usage-breakdown", dimension, metric])}
                  caption={t("Usage breakdown")}
                  rows={matchedRows}
                  metric={metric}
                  onSelect={(value) => chooseFilter(dimension, value)}
                />
              </Disclosure>
              <UsageRecordedSessions
                unavailable={!sessionTree && load.turns === null}
                metric={metric}
                stateKey={JSON.stringify(["usage-sessions", metric])}
                sessionTree={sessionTree}
                sessionRows={sessionRows}
                turnRows={turnRows}
                selectedSession={selectedSession}
                onSelectSession={setSelectedSession}
              />
            </>
          )}
          {isEmptyPeriod ? null : (
            <UsageDataNotes
              unpriced={unpriced}
              pricedCoverage={
                totals.tokens ? formatUsagePercent((pricedTokens / totals.tokens) * 100) : "—"
              }
              pricesUnavailable={prices === null}
              sessionDurationUnavailable={durationUnavailable}
              timedTurns={sessions.reduce((n, s) => n + s.timedTurns, 0)}
              turns={sessions.reduce((n, s) => n + s.turns, 0)}
              truncated={Boolean(load.turns?.truncated)}
            />
          )}
        </>
      )}
      {limits && limitsVisited && (
        <Activity mode={view === "limits" ? "visible" : "hidden"}>
          <div hidden={view !== "limits"} className="usage-limits-view">
            {limits(quotaFilters)}
            <QuotaHistory window={window} filters={quotaFilters} accounts={accounts} />
          </div>
        </Activity>
      )}
    </section>
  );
}
