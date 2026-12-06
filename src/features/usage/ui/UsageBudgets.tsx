import { EmptyState } from "../../../shared/ui/EmptyState";
import { Text } from "../../../shared/ui/Text";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Alert } from "../../../shared/ui/Alert";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { Badge } from "../../../shared/ui/Badge";
import { Heading } from "../../../shared/ui/Heading";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { t, useFormat } from "../../../shared/i18n";
import { Timestamp } from "../../../shared/ui/Timestamp";
import { Button } from "../../../shared/ui/Button";
import { ConfirmMorph } from "../../../shared/ui/ConfirmMorph";
import { NumberField } from "../../../shared/ui/NumberField";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { UsageMeter } from "../../../shared/ui/UsageMeter";
import { useLockSnapshot } from "../../group-lock/hooks/useGroupLock";
import { isProjectLockedIn } from "../../group-lock/model/lockState";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupTree,
  type ProjectGroupNode,
} from "../../projects/model/projectGroups";
import { loadRecents } from "../../projects/model/recents";
import { accountDisplayLabel, providerAccounts } from "../../providers/model/providerAccounts";
import { usageProviderLabel } from "./UsageProviderIdentity";
import { formatUsageTokens } from "../../providers/model/providerUsage";
import { formatResetCountdown } from "../../providers/model/rateLimits";
import { getSessions, useShellSessions } from "../../sessions/model/sessionsStore";
import { pathKey } from "../../../shared/lib/paths";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { createBudgetReader } from "../model/usageBudgetReadings";
import {
  deleteUsageBudget,
  loadUsageBudgets,
  saveUsageBudget,
  subscribeUsageBudgets,
} from "../model/usageBudgetStore";
import {
  normalizeBudget,
  type BudgetReading,
  type BudgetScope,
  type UsageBudget,
} from "../model/usageBudgets";

const scopes = ["machine", "project", "session", "workspace"] as const;
function scopeLabel(scope: BudgetScope): string {
  switch (scope) {
    case "machine":
      return t("This machine");
    case "project":
      return t("Project");
    case "session":
      return t("Session");
    case "workspace":
      return t("Workspace");
  }
}
function periodLabel(period: UsageBudget["period"]): string {
  switch (period) {
    case "all":
      return t("All time");
    case "weekly":
      return t("Rolling 7 days");
    case "fiveHour":
      return t("5 hours");
  }
}
type ProjectCatalog = {
  groups: ProjectGroupNode[];
  recents: string[];
};

function readProjectCatalog(): ProjectCatalog {
  const groups = loadProjectGroups();
  return {
    groups: projectGroupTree(groups, loadProjectGroupAssignments(groups)),
    recents: loadRecents().map((p) => p.path),
  };
}

const subscribeNothing = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

export function UsageBudgets({ refresh = 0 }: { refresh?: number }) {
  const mounted = useSyncExternalStore(subscribeNothing, clientSnapshot, serverSnapshot);
  return mounted ? <UsageBudgetsContent refresh={refresh} /> : null;
}

function UsageBudgetsContent({ refresh }: { refresh: number }) {
  const format = useFormat();
  const sessions = useShellSessions();
  const lock = useLockSnapshot();
  const [version, setVersion] = useState(0);
  const [load, setLoad] = useState<{
    version: number;
    refresh: number;
    budgets: UsageBudget[];
    readings: Record<string, BudgetReading>;
    problem: string;
    now: number;
  } | null>(null);
  const [catalog, setCatalog] = useState<ProjectCatalog>({ groups: [], recents: [] });
  const [writeProblem, setProblem] = useState("");
  const [editor, setEditor] = useState<UsageBudget | "new" | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  // Project storage is read here, in the handler, so the editor opens with
  // current targets without a storage read on every render.
  const openEditor = (next: UsageBudget | "new") => {
    setCatalog(readProjectCatalog());
    setEditor(next);
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to persisted usage budget updates.
  useEffect(() => subscribeUsageBudgets(() => setVersion((v) => v + 1)), []);
  // Hidden tabs skip the minute tick; becoming visible re-reads once so the
  // readings are fresh without polling in the background.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Syncs minute refresh timer and visibilitychange listener while mounted.
  useEffect(() => {
    const bump = () => {
      if (!document.hidden) setVersion((v) => v + 1);
    };
    const timer = window.setInterval(bump, 60_000);
    document.addEventListener("visibilitychange", bump);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", bump);
    };
  }, []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Computes async usage budget readings from session logs when version or refresh changes.
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(async () => {
      try {
        const rules = loadUsageBudgets();
        const instant = Date.now();
        const reader = createBudgetReader(getSessions(), instant);
        const rows = await Promise.all(rules.map(async (b) => [b.id, await reader(b)] as const));
        if (!cancelled) {
          setCatalog(readProjectCatalog());
          setLoad({
            version,
            refresh,
            budgets: rules,
            readings: Object.fromEntries(rows),
            problem: "",
            now: instant,
          });
        }
      } catch {
        if (!cancelled)
          setLoad({
            version,
            refresh,
            budgets: [],
            readings: {},
            problem: t("Usage budget settings could not be read."),
            now: Date.now(),
          });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [version, refresh]);

  const pending = load?.version !== version || load?.refresh !== refresh;
  const budgets = load?.budgets ?? [];
  const readings = load?.readings ?? {};
  const problem = writeProblem || load?.problem;
  const now = load?.now ?? 0;
  const editorVisible =
    editor === "new" ||
    (editor &&
      (editor.scope === "machine"
        ? true
        : editor.scope === "workspace"
          ? !lock.lockedGroupIds.has(editor.target)
          : !isProjectLockedIn(lock, editor.project ?? editor.target)));

  const visible = budgets.filter((b) =>
    b.scope === "machine"
      ? true
      : b.scope === "workspace"
        ? !lock.lockedGroupIds.has(b.target)
        : b.scope === "project"
          ? !isProjectLockedIn(lock, b.target)
          : !!b.project && !isProjectLockedIn(lock, b.project),
  );
  const remove = (id: string) => {
    try {
      deleteUsageBudget(id);
      setProblem("");
    } catch (cause) {
      setProblem(t("Usage budget settings could not be saved."));
      throw cause;
    }
  };
  return (
    <section
      id="setting-usage-budgets"
      data-setting-id="usage-budgets"
      className="space-y-2"
      aria-label={t("Usage budgets")}
      aria-busy={pending}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Heading size="section" level={2}>
            {t("Usage budgets")}
          </Heading>
          <InfoPopover label={t("About usage budgets")}>
            <p>
              {t(
                "Budgets apply to local desktop turns. Host tasks, remote sessions and other machines are not covered.",
              )}
            </p>
            <p>
              {t(
                "Local rules can overlap. Their readings are not added together and provider quota percentages are never pooled.",
              )}
            </p>
            <p>
              {t(
                "Supported local Codex and Claude usage. Missing, unsupported or private data stays unknown; a blocking rule then warns and still sends the message.",
              )}
            </p>
            <ul className="list-disc space-y-1 ps-4">
              <li>{t("Token budgets count input, output and cache tokens from local records.")}</li>
              <li>
                {t(
                  "Project and workspace reports use 15-minute buckets, including boundary buckets.",
                )}
              </li>
              <li>{t("Session budgets need complete turn metrics.")}</li>
              <li>
                {t(
                  "Percentage rules compare the account's weekly or 5-hour usage with your threshold. They do not reserve provider capacity.",
                )}
              </li>
              <li>
                {t(
                  "If usage cannot be verified, a blocking rule warns and still sends the message.",
                )}
              </li>
              <li>{t("Running turns can exceed a budget.")}</li>
            </ul>
          </InfoPopover>
          {(["block", "monitor"] as const).map((action) => {
            const count = visible.filter((budget) => budget.action === action).length;
            return count ? (
              <Badge key={action}>
                {action === "block"
                  ? t("{p0} blocking", { p0: count })
                  : t("{p0} monitor only", { p0: count })}
              </Badge>
            ) : null;
          })}
        </div>
        {/* Always the same real button, so the primary action never changes form or place. */}
        <Button ref={addButton} className="ms-auto shrink-0" onClick={() => openEditor("new")}>
          {t("Add budget")}
        </Button>
      </div>
      {!pending && !visible.length && !editor && !problem ? (
        <EmptyState
          size="inline"
          kind="empty"
          description={t("No usage budgets. Add a project, session or workspace budget.")}
        />
      ) : null}
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      {editor && editorVisible ? (
        <BudgetEditor
          key={editor === "new" ? "new" : editor.id}
          budget={editor === "new" ? undefined : editor}
          sessions={sessions.filter((s) => !isProjectLockedIn(lock, s.cwd))}
          projectPaths={[...new Set([...catalog.recents, ...sessions.map((s) => s.cwd)])].filter(
            (p) => !isProjectLockedIn(lock, p),
          )}
          groups={catalog.groups.filter(({ group }) => !lock.lockedGroupIds.has(group.id))}
          onCancel={() => {
            setEditor(null);
            addButton.current?.focus();
          }}
          onSave={() => {
            // The saved card appearing in the list is the confirmation.
            setEditor(null);
            setProblem("");
            addButton.current?.focus();
          }}
        />
      ) : null}
      {pending && !visible.length ? <LoadingText>{t("Checking budget usage…")}</LoadingText> : null}
      {visible.map((budget) => {
        const reading =
          budget.scope === "machine" &&
          (lock.lockedGroupIds.size > 0 || (lock.lockedProjectKeys?.size ?? 0) > 0)
            ? undefined
            : readings[budget.id];
        const known = reading?.used != null;
        const formatReading = (n: number) =>
          budget.metric === "tokens"
            ? formatUsageTokens(n)
            : format.formatNumber(n / 100, {
                style: "percent",
                minimumFractionDigits: 1,
                maximumFractionDigits: 1,
              });
        return (
          <Surface key={budget.id} variant="card" padding="md" className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <SectionLabel as="h3" classNames={{ label: "usage-budget-title" }}>
                  {budget.label}
                </SectionLabel>
                <Text as="p">
                  {scopeLabel(budget.scope)} · {periodLabel(budget.period)} ·{" "}
                  {budget.action === "block" ? t("Block new turns") : t("Monitor only")}
                </Text>
                <Text as="p" className="break-all">
                  {budget.scope === "machine"
                    ? t("Supported local Codex and Claude usage")
                    : budget.scope === "workspace"
                      ? (catalog.groups.find(({ group }) => group.id === budget.target)?.label ??
                        t("Workspace unavailable"))
                      : budget.scope === "session"
                        ? (sessions.find((session) => session.id === budget.target)?.title ??
                          budget.target)
                        : budget.target}
                </Text>
              </div>
              <div className="flex gap-1">
                <Button variant="ghost" onClick={() => openEditor(budget)}>
                  {t("Edit")}
                </Button>
                <ConfirmMorph
                  label={t("Remove")}
                  tone="danger"
                  confirmMode="press"
                  onConfirm={() => remove(budget.id)}
                />
              </div>
            </div>
            {known && reading ? (
              <>
                <UsageMeter
                  label={budget.label}
                  segments={[{ id: "used", label: t("used"), value: reading.used! }]}
                  limit={reading.limit}
                  unit={budget.metric === "tokens" ? t("tokens") : "%"}
                  compact
                  showRemaining={false}
                />
                <Text as="p" tone="inherit">
                  {formatReading(reading.used!)} / {formatReading(reading.limit)} ·{" "}
                  {reading.state === "exceeded"
                    ? t("Budget reached")
                    : reading.state === "warning"
                      ? t("Approaching budget")
                      : t("Within budget")}
                  {!pending ? (
                    <>
                      {" · "}
                      <Timestamp value={now} format="relative" />
                    </>
                  ) : null}
                  {budget.metric === "accountPercent" && reading.resetsAt != null ? (
                    <>
                      {` · ${formatResetCountdown(reading.resetsAt - now)} · `}
                      <Timestamp value={reading.resetsAt} format="auto" tooltip={false} />
                    </>
                  ) : null}
                </Text>
              </>
            ) : (
              // Unknown usage is a muted dash, never a zero; the section's aria-busy covers loading.
              <Text as="p" tone="muted">
                <span aria-hidden="true">—</span>
                <span className="sr-only">{t("Usage unavailable. No zero usage is assumed.")}</span>
              </Text>
            )}
            {budget.metric === "accountPercent" ? (
              <Text as="p">
                {usageProviderLabel(budget.provider)} · {budgetAccountName(budget)}
              </Text>
            ) : null}
          </Surface>
        );
      })}
    </section>
  );
}

function budgetAccountName(budget: UsageBudget): string {
  const list = providerAccounts(budget.provider);
  const found = list.find((a) => a.id === budget.accountId);
  return found ? accountDisplayLabel(found, list) : t("Account unavailable");
}

function BudgetEditor({
  budget,
  sessions,
  projectPaths,
  groups,
  onSave,
  onCancel,
}: {
  budget?: UsageBudget;
  sessions: ReturnType<typeof getSessions>;
  projectPaths: string[];
  groups: ProjectGroupNode[];
  onSave: () => void;
  onCancel: () => void;
}) {
  const draftKey = `usage-budget:${budget?.id ?? "new"}`;
  const [scope, setScope] = useRetainedState<BudgetScope>(
    `${draftKey}:scope`,
    budget?.scope ?? "project",
  );
  const [target, setTarget] = useRetainedState(`${draftKey}:target`, budget?.target ?? "");
  const [metric, setMetric] = useRetainedState<UsageBudget["metric"]>(
    `${draftKey}:metric`,
    budget?.metric ?? "tokens",
  );
  const [period, setPeriod] = useRetainedState<UsageBudget["period"]>(
    `${draftKey}:period`,
    budget?.period ?? "weekly",
  );
  const [capacity, setCapacity] = useRetainedState(
    `${draftKey}:capacity`,
    String(budget?.capacity ?? 1_000_000),
  );
  const [percent, setPercent] = useRetainedState(
    `${draftKey}:percent`,
    String(budget?.percent ?? 100),
  );
  const [action, setAction] = useRetainedState<UsageBudget["action"]>(
    `${draftKey}:action`,
    budget?.action ?? "monitor",
  );
  const accounts = (["codex", "claude"] as const).flatMap(providerAccounts);
  const [account, setAccount] = useRetainedState(
    `${draftKey}:account`,
    budget ? `${budget.provider}:${budget.accountId}` : "",
  );
  const [problem, setProblem] = useState("");
  const targets =
    scope === "machine"
      ? [{ value: "local", label: t("This machine") }]
      : scope === "project"
        ? projectPaths.map((p) => ({ value: pathKey(p), label: p }))
        : scope === "workspace"
          ? groups.map(({ group, label }) => ({ value: group.id, label }))
          : sessions.map((s) => ({ value: s.id, label: `${s.title} · ${s.cwd}` }));
  if (budget?.scope === scope && !targets.some((o) => o.value === budget.target)) {
    targets.push({ value: budget.target, label: budget.label });
  }
  const selectedAccount = accounts.find((a) => `${a.provider}:${a.id}` === account);
  const clearDraft = (saved?: UsageBudget) => {
    const value = budget ? (saved ?? budget) : undefined;
    setScope(value?.scope ?? "project");
    setTarget(value?.target ?? "");
    setMetric(value?.metric ?? "tokens");
    setPeriod(value?.period ?? "weekly");
    setCapacity(String(value?.capacity ?? 1_000_000));
    setPercent(String(value?.percent ?? 100));
    setAction(value?.action ?? "monitor");
    setAccount(value ? `${value.provider}:${value.accountId}` : "");
  };
  return (
    <form
      {...surfaceAttributes({ frame: "card", radius: "card" }, "space-y-3 p-3")}
      onSubmit={(event) => {
        event.preventDefault();
        const next = normalizeBudget({
          id: budget?.id ?? crypto.randomUUID(),
          scope,
          target,
          project: sessions.find((s) => s.id === target)?.cwd ?? budget?.project,
          // The name follows the target; a budget keeps its saved name while its target is unchanged.
          // A workspace saves its own name only: its group can change or be hidden later.
          label:
            budget && budget.scope === scope && budget.target === target
              ? budget.label
              : ((scope === "workspace"
                  ? groups.find(({ group }) => group.id === target)?.group.name
                  : undefined) ?? targets.find((o) => o.value === target)?.label),
          metric,
          period,
          capacity: metric === "tokens" ? Number(capacity) : 100,
          percent: Number(percent),
          action,
          provider: selectedAccount?.provider ?? "codex",
          accountId: selectedAccount?.id ?? "default",
        });
        if (
          !next ||
          !targets.some((o) => o.value === target) ||
          (metric === "accountPercent" && !selectedAccount)
        ) {
          setProblem(
            t("Choose a target and valid positive limits. Percent must be between 0 and 100."),
          );
          return;
        }
        try {
          saveUsageBudget(next);
          clearDraft(next);
          onSave();
        } catch {
          setProblem(t("Usage budget settings could not be saved."));
        }
      }}
    >
      <div className="grid gap-x-3 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
        <BudgetSelect
          label={t("Scope")}
          value={scope}
          onChange={(v) => {
            setScope(v as BudgetScope);
            setTarget(v === "machine" ? "local" : "");
            if (v === "machine") setMetric("tokens");
          }}
          options={scopes.map((s) => ({ value: s, label: scopeLabel(s) }))}
        />
        <BudgetSelect
          label={t("Budget target")}
          value={target}
          onChange={setTarget}
          options={targets}
        />
        {/* A machine budget can only count tokens, so there is nothing to choose. */}
        {scope === "machine" ? null : (
          <BudgetSelect
            label={t("Measurement")}
            value={metric}
            onChange={(v) => {
              setMetric(v as UsageBudget["metric"]);
              if (v === "accountPercent" && period === "all") setPeriod("weekly");
            }}
            options={[
              { value: "tokens", label: t("Token allocation") },
              { value: "accountPercent", label: t("Provider account threshold (%)") },
            ]}
          />
        )}
        {metric === "tokens" ? (
          <NumberField
            label={t("Token capacity")}
            min={1}
            step={1}
            required
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
          />
        ) : (
          <BudgetSelect
            label={t("Provider account")}
            value={account}
            onChange={setAccount}
            options={accounts.map((a) => ({
              value: `${a.provider}:${a.id}`,
              label: `${usageProviderLabel(a.provider)} · ${accountDisplayLabel(a, accounts)}`,
            }))}
          />
        )}
        <NumberField
          label={metric === "tokens" ? t("Allocation (%)") : t("Account usage threshold (%)")}
          min={0.01}
          max={100}
          step="any"
          required
          value={percent}
          onChange={(e) => setPercent(e.target.value)}
        />
        <BudgetSelect
          label={t("Period")}
          value={period}
          onChange={(v) => setPeriod(v as UsageBudget["period"])}
          options={(metric === "tokens"
            ? (["all", "weekly", "fiveHour"] as const)
            : (["weekly", "fiveHour"] as const)
          ).map((p) => ({ value: p, label: periodLabel(p) }))}
        />
        <BudgetSelect
          label={t("When reached")}
          value={action}
          onChange={(v) => setAction(v as UsageBudget["action"])}
          options={[
            { value: "monitor", label: t("Monitor only") },
            { value: "block", label: t("Block new turns") },
          ]}
          note={
            action === "block" ? (
              <Text as="p" size="secondary">
                {t(
                  "If usage cannot be verified, the message is sent with a warning. Running turns can exceed the budget.",
                )}
              </Text>
            ) : undefined
          }
        />
      </div>
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          variant="ghost"
          onClick={() => {
            clearDraft();
            onCancel();
          }}
        >
          {t("Cancel")}
        </Button>
        <Button type="submit" variant="primary">
          {t("Save budget")}
        </Button>
      </div>
    </form>
  );
}

/** A budget field: the shared labelled select, with an optional note under it. */
function BudgetSelect({
  note,
  ...props
}: ComponentProps<typeof SearchableSelect> & { note?: ReactNode }) {
  return (
    <div className="space-y-1">
      <SearchableSelect {...props} />
      {note}
    </div>
  );
}
