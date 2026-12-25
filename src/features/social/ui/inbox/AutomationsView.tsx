import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { Heading } from "../../../../shared/ui/Heading";
import { ArrowLeft, Plus } from "../../../../shared/ui/icons";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Select } from "../../../../shared/ui/Select";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { DataTable, DataTableRow } from "../../../../shared/ui/SortableDataTable";
import { StatusDot } from "../../../../shared/ui/StatusDot";
import { Switch } from "../../../../shared/ui/Switch";
import { Text } from "../../../../shared/ui/Text";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import type { HostProject } from "../../../connections/public/protocol";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { CaptureRule } from "../../model/audience";
import type { BoostRule } from "../../model/publishingKit";
import type {
  Capability,
  SocialAccount,
  SocialDraft,
  SocialJob,
  SocialProjectProfile,
  SocialRule,
} from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { accountHealth } from "../accounts/accountsModel";
import { captureSourceLabel } from "../audience/findPeopleSource";
import { PlatformMark } from "../common/PlatformIcon";
import { kitErrorText, kitKey } from "../content/useContentKit";
import type { SocialScreenProps } from "../shell/screens";
import { FollowUpRuleControls } from "./FollowUpRuleControls";
import { followUpActionText, followUpTriggerText } from "./followUpRuleModel";
import { NewAutomationDialog } from "./NewAutomationDialog";

const MAX_CAPTURE_PAGES = 200;
const MAX_CHIPS = 3;

export type AutomationsViewProps = {
  client: SocialClient;
  accounts: readonly SocialAccount[];
  capabilities?: Record<string, Capability[]>;
  projectId?: string;
  projects?: readonly HostProject[];
  onBack: () => void;
  onNavigate: SocialScreenProps["onNavigate"];
};

type CaptureListPage = { items: CaptureRule[]; next?: string };

type AutomationRow =
  | {
      kind: "reply";
      key: string;
      id: string;
      name: string;
      accountId: string;
      enabled: boolean;
      rule: SocialRule;
    }
  | {
      kind: "capture";
      key: string;
      id: string;
      name: string;
      accountId: string;
      enabled: boolean;
      rule: CaptureRule;
    }
  | {
      kind: "follow-up";
      key: string;
      id: string;
      name: string;
      accountId: string;
      enabled: boolean;
      rule: BoostRule;
    };

type AccountIssue = {
  tone: "danger" | "warning";
  accountId: string;
  message: string;
};

async function readAllCaptureRules(client: SocialClient): Promise<CaptureRule[]> {
  const items: CaptureRule[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_CAPTURE_PAGES; page += 1) {
    const result = cursor
      ? await client.request<CaptureListPage>("captureRules.list", { cursor })
      : await client.request<CaptureListPage>("captureRules.list");
    items.push(...(result?.items ?? []));
    if (!result?.next || result.next === cursor) break;
    cursor = result.next;
  }
  return items;
}

function replyModeText(mode: SocialRule["mode"]): string {
  switch (mode) {
    case "draft":
      return t("Draft for review");
    case "approval":
      return t("Ask me first");
    case "automatic":
      return t("Automatic");
  }
}

function replyTriggerText(trigger: SocialRule["trigger"]): string {
  return trigger === "comment" ? t("Comments") : t("Messages");
}

function captureActionText(rule: CaptureRule): string {
  if (rule.action?.kind === "tag") return t("Adds tag {p0}", { p0: rule.action.tag });
  if (rule.action?.kind === "enroll") return t("Starts outreach sequence");
  return t("Adds to list");
}

function ruleChips(row: AutomationRow): string[] {
  if (row.kind === "follow-up") return [];
  const raw =
    row.kind === "reply"
      ? [...row.rule.topics, ...row.rule.answers.map((answer) => answer.keyword)]
      : [
          ...(row.rule.filter.keywords ?? []),
          ...("query" in row.rule.source && row.rule.source.query ? [row.rule.source.query] : []),
          ...("handle" in row.rule.source && row.rule.source.handle
            ? [`@${row.rule.source.handle}`]
            : []),
        ];
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const entry of raw) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const key = trimmed.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(trimmed);
  }
  return unique;
}

function automationAccountIssue(
  account: SocialAccount | undefined,
  capabilities: readonly Pick<Capability, "status">[],
  now: number,
): AccountIssue | undefined {
  if (!account) return undefined;
  const health = accountHealth({ account, capabilities, needsHuman: false, now });
  if (health.status === "error") {
    return {
      tone: "danger",
      accountId: account.id,
      message: t("{p0} needs reconnection before this automation can run.", { p0: account.name }),
    };
  }
  if (!account.connected) {
    return {
      tone: "danger",
      accountId: account.id,
      message: t("{p0} is disconnected, so this automation cannot run right now.", {
        p0: account.name,
      }),
    };
  }
  if (account.paused) {
    return {
      tone: "warning",
      accountId: account.id,
      message: t("{p0} is paused, so this automation cannot run right now.", { p0: account.name }),
    };
  }
  return undefined;
}

function ruleActivityCount(
  row: AutomationRow,
  jobs: readonly SocialJob[],
  drafts: readonly SocialDraft[],
): number {
  if (row.kind === "follow-up") return row.rule.fired;
  const matchedJobs = jobs.filter(
    (job) =>
      job.status !== "cancelled" &&
      job.ruleId === row.id &&
      (!job.accountId || job.accountId === row.accountId),
  );
  if (row.kind === "reply") {
    const dispatchedDraftIds = new Set(
      matchedJobs.map((job) => job.draftId).filter((id): id is string => Boolean(id)),
    );
    const pendingDrafts = drafts.filter(
      (draft) =>
        (draft.ruleId === row.id || draft.generation?.ruleId === row.id) &&
        (!draft.accountId || draft.accountId === row.accountId) &&
        !dispatchedDraftIds.has(draft.id),
    );
    return matchedJobs.length + pendingDrafts.length;
  }
  const metrics = row.rule as CaptureRule & { collectedCount?: unknown; runCount?: unknown };
  const collected =
    typeof metrics.collectedCount === "number" && Number.isFinite(metrics.collectedCount)
      ? Math.max(0, metrics.collectedCount)
      : typeof metrics.runCount === "number" && Number.isFinite(metrics.runCount)
        ? Math.max(0, metrics.runCount)
        : 0;
  return collected + matchedJobs.length;
}

/**
 * Unified control room for reply, capture and follow-up rules across every connected account.
 * Fetches rules only while mounted and surfaces account health blockers directly beneath affected rows.
 */
export function AutomationsView({
  client,
  accounts,
  capabilities,
  projectId,
  projects = [],
  onBack,
  onNavigate,
}: AutomationsViewProps) {
  const [replyRules, setReplyRules] = useState<SocialRule[]>([]);
  const [captureRules, setCaptureRules] = useState<CaptureRule[]>([]);
  const [jobs, setJobs] = useState<SocialJob[]>([]);
  const [drafts, setDrafts] = useState<SocialDraft[]>([]);
  const [profiles, setProfiles] = useState<SocialProjectProfile[]>([]);
  const [snapshotAccounts, setSnapshotAccounts] = useState<SocialAccount[]>([]);
  const [snapshotCapabilities, setSnapshotCapabilities] = useState<Record<string, Capability[]>>(
    {},
  );
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [loadProblem, setLoadProblem] = useState<{ title: string; details?: string }>();
  const [actionProblem, setActionProblem] = useState<{ title: string; details?: string }>();
  const [busyKey, setBusyKey] = useState<string>();
  const [accountFilter, setAccountFilter] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const confirmation = useConfirm();
  const cache = useQueryClient();
  const followUpKey = kitKey(client, "boosts.list");
  const followUps = useQuery({
    queryKey: followUpKey,
    queryFn: () => client.request<BoostRule[]>("boosts.list"),
  });
  const changeFollowUps = (change: (rules: BoostRule[]) => BoostRule[]) =>
    cache.setQueryData<BoostRule[]>(followUpKey, (rules) => change(rules ?? []));
  const putFollowUp = (saved: BoostRule) =>
    changeFollowUps((rules) =>
      rules.some((rule) => rule.id === saved.id)
        ? rules.map((rule) => (rule.id === saved.id ? saved : rule))
        : [...rules, saved],
    );

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reads reply rules and capture rules from the Host only while AutomationsView is mounted; `alive` ignores results that settle after unmount.
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadProblem(undefined);
    void Promise.allSettled([
      client.sectionSnapshot({ section: "rules" }),
      readAllCaptureRules(client),
    ]).then(([rulesResult, captureResult]) => {
      if (!alive) return;
      let firstError: unknown;
      if (rulesResult.status === "fulfilled") {
        const snap = rulesResult.value.snapshot;
        setReplyRules(snap?.rules ?? []);
        setJobs(snap?.jobs ?? []);
        setDrafts(snap?.drafts ?? []);
        setProfiles(snap?.profiles ?? []);
        if (snap?.accounts) setSnapshotAccounts(snap.accounts);
        if (snap?.capabilities) setSnapshotCapabilities(snap.capabilities);
      } else {
        firstError ??= rulesResult.reason;
      }
      if (captureResult.status === "fulfilled") {
        setCaptureRules(captureResult.value);
      } else {
        firstError ??= captureResult.reason;
      }
      if (firstError !== undefined) {
        setLoadProblem({
          title: t("Some automations could not be loaded. Try again."),
          details: presentRemoteError(firstError, { explicit: true }),
        });
      }
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [attempt, client]);

  const reload = () => setAttempt((value) => value + 1);
  const resolvedAccounts = accounts.length > 0 ? accounts : snapshotAccounts;
  const resolvedCapabilities = capabilities ?? snapshotCapabilities;
  const accountById = new Map(resolvedAccounts.map((account) => [account.id, account]));

  const allRows: AutomationRow[] = [
    ...replyRules.map((rule): AutomationRow => ({
      kind: "reply",
      key: `reply:${rule.id}`,
      id: rule.id,
      name: rule.name,
      accountId: rule.accountId,
      enabled: rule.enabled,
      rule,
    })),
    ...captureRules.map((rule): AutomationRow => ({
      kind: "capture",
      key: `capture:${rule.id}`,
      id: rule.id,
      name: rule.name,
      accountId: rule.source.accountId,
      enabled: rule.enabled,
      rule,
    })),
    ...(followUps.data ?? []).map((rule): AutomationRow => ({
      kind: "follow-up",
      key: `follow-up:${rule.id}`,
      id: rule.id,
      name: rule.name,
      accountId: rule.accountId,
      enabled: rule.enabled,
      rule,
    })),
  ];

  const visibleRows = accountFilter
    ? allRows.filter((row) => row.accountId === accountFilter)
    : allRows;

  const activateReplyRule = async (rule: SocialRule) => {
    const rowKey = `reply:${rule.id}`;
    setBusyKey(rowKey);
    setActionProblem(undefined);
    try {
      await client.request("automations.activate", {
        id: rule.id,
        ...(rule.mode === "automatic" ? { confirm: "ENABLE_AUTOMATIC_REPLIES" } : {}),
      });
      setReplyRules((current) =>
        current.map((item) =>
          item.id === rule.id ? { ...item, enabled: true, pausedReason: undefined } : item,
        ),
      );
    } catch (reason) {
      setActionProblem({
        title: t("The rule could not be changed. Try again."),
        details: presentRemoteError(reason, { explicit: true }),
      });
    } finally {
      setBusyKey(undefined);
    }
  };

  const pauseReplyRule = async (rule: SocialRule) => {
    const rowKey = `reply:${rule.id}`;
    setBusyKey(rowKey);
    setActionProblem(undefined);
    try {
      await client.request("automations.pause", { id: rule.id });
      setReplyRules((current) =>
        current.map((item) => (item.id === rule.id ? { ...item, enabled: false } : item)),
      );
    } catch (reason) {
      setActionProblem({
        title: t("The rule could not be changed. Try again."),
        details: presentRemoteError(reason, { explicit: true }),
      });
    } finally {
      setBusyKey(undefined);
    }
  };

  const toggleCaptureRule = async (rule: CaptureRule, enabled: boolean) => {
    const rowKey = `capture:${rule.id}`;
    setBusyKey(rowKey);
    setActionProblem(undefined);
    try {
      const updated = await client.request<CaptureRule>("captureRules.setEnabled", {
        id: rule.id,
        enabled,
      });
      setCaptureRules((current) =>
        current.map((item) => (item.id === rule.id ? { ...item, ...updated, enabled } : item)),
      );
    } catch (reason) {
      setActionProblem({
        title: t("The rule could not be changed. Try again."),
        details: presentRemoteError(reason, { explicit: true }),
      });
    } finally {
      setBusyKey(undefined);
    }
  };

  const toggleRow = (row: Exclude<AutomationRow, { kind: "follow-up" }>, enabled: boolean) => {
    if (row.kind === "capture") {
      void toggleCaptureRule(row.rule, enabled).catch(() => undefined);
      return;
    }
    if (enabled && row.rule.mode === "automatic") {
      void confirmation
        .confirm({
          title: t("Turn on {p1}?", { p1: row.rule.name }),
          message: t("This rule sends replies without asking you first."),
          confirmLabel: t("Turn on rule"),
          danger: false,
        })
        .then((ok) => {
          if (ok) void activateReplyRule(row.rule).catch(() => undefined);
        })
        .catch(() => undefined);
      return;
    }
    if (enabled) void activateReplyRule(row.rule).catch(() => undefined);
    else void pauseReplyRule(row.rule).catch(() => undefined);
  };

  const accountOptions = [
    { value: "", label: t("All accounts") },
    ...resolvedAccounts.map((account) => ({ value: account.id, label: account.name })),
  ];

  return (
    <div className="flex min-h-0 min-w-0 flex-auto flex-col gap-(--space-3)">
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-2)">
        <div className="flex min-w-0 flex-nowrap items-center gap-(--space-2)">
          <Button
            variant="ghost"
            size="sm"
            startIcon={<ArrowLeft className="icon-sm" aria-hidden />}
            onClick={onBack}
          >
            {t("Back to inbox")}
          </Button>
          <Heading size="section" level={2}>
            {t("Automations")}
          </Heading>
        </div>
        <div className="inline-flex min-w-0 flex-wrap items-center gap-(--space-2)">
          <Select
            label={t("Account")}
            hideLabel
            fieldSize="sm"
            value={accountFilter}
            options={accountOptions}
            onValueChange={setAccountFilter}
          />
          <Button
            variant="primary"
            size="sm"
            startIcon={<Plus className="icon-sm" aria-hidden />}
            onClick={() => setCreateOpen(true)}
          >
            {t("New automation")}
          </Button>
        </div>
      </header>

      {loadProblem ? (
        <InlineError
          details={loadProblem.details}
          retry={{ label: t("Try again"), pending: loading, onRetry: reload }}
        >
          {loadProblem.title}
        </InlineError>
      ) : null}

      {followUps.isError ? (
        <InlineError
          details={kitErrorText(followUps.error)}
          retry={{
            label: t("Try again"),
            pending: followUps.isFetching,
            onRetry: () => void followUps.refetch().catch(() => undefined),
          }}
        >
          {t("The follow-up rules could not be loaded.")}
        </InlineError>
      ) : null}

      {actionProblem ? (
        <InlineError details={actionProblem.details}>{actionProblem.title}</InlineError>
      ) : null}

      {(loading || followUps.isPending) && allRows.length === 0 ? (
        <Skeleton
          label={t("Loading automations…")}
          placeholder={
            <SkeletonList leading="icon" lines={2} rows={4} trailing="switch" framed seed={12} />
          }
        />
      ) : allRows.length === 0 && (loadProblem || followUps.isError) ? null : allRows.length ===
        0 ? (
        <EmptyState
          kind="empty"
          context="panel"
          title={t("No automations yet")}
          description={t(
            "Create capture rules in Audience or ask AI in Command to set up reply rules.",
          )}
          action={{ label: t("Open Audience"), onClick: () => onNavigate("audience") }}
          secondaryAction={{ label: t("Open Command"), onClick: () => onNavigate("command") }}
        />
      ) : visibleRows.length === 0 ? (
        <EmptyState
          kind="filtered"
          context="panel"
          description={t("No automations for this account.")}
          onReset={() => setAccountFilter("")}
          resetLabel={t("Show all accounts")}
        />
      ) : (
        <DataTable
          caption={t("Automations")}
          headers={[
            { label: t("Automation") },
            { label: t("Account") },
            { label: t("Trigger & mode") },
            { label: t("Activity") },
            { label: t("Status") },
            { label: t("Active") },
          ]}
        >
          {visibleRows.map((row) => {
            const account = accountById.get(row.accountId);
            const accountCapabilities = resolvedCapabilities[row.accountId] ?? [];
            const issue = automationAccountIssue(account, accountCapabilities, openedAt);
            const activity = ruleActivityCount(row, jobs, drafts);
            const followUp = row.kind === "follow-up" ? row.rule : undefined;
            const chips = ruleChips(row);
            const shownChips = chips.slice(0, MAX_CHIPS);
            const extraChips = chips.length - shownChips.length;
            const statusTone = issue
              ? issue.tone === "danger"
                ? "danger"
                : "warning"
              : followUp?.lastError
                ? "warning"
                : row.enabled
                  ? "success"
                  : "muted";
            const statusLabel =
              issue || followUp?.lastError
                ? t("Attention")
                : row.enabled
                  ? t("Active")
                  : t("Paused");
            const triggerPrimary =
              row.kind === "reply"
                ? replyTriggerText(row.rule.trigger)
                : row.kind === "capture"
                  ? captureSourceLabel(row.rule.source.kind)
                  : followUpTriggerText(row.rule);
            const triggerSecondary =
              row.kind === "reply"
                ? replyModeText(row.rule.mode)
                : row.kind === "capture"
                  ? captureActionText(row.rule)
                  : followUpActionText(row.rule);
            const detail = issue ? (
              issue.tone === "danger" ? (
                <InlineError
                  live="off"
                  action={{
                    label: t("Manage account"),
                    onClick: () => onNavigate("accounts", { accountId: issue.accountId }),
                  }}
                >
                  {issue.message}
                </InlineError>
              ) : (
                <InlineMessage
                  tone="warning"
                  live="off"
                  action={{
                    label: t("Manage account"),
                    onClick: () => onNavigate("accounts", { accountId: issue.accountId }),
                  }}
                >
                  {issue.message}
                </InlineMessage>
              )
            ) : followUp?.lastError ? (
              <InlineError live="off" details={followUp.lastError}>
                {t("This rule could not act on a post.")}
              </InlineError>
            ) : undefined;

            return (
              <DataTableRow
                key={row.key}
                detail={detail}
                cells={[
                  <div key="name" className="flex min-w-0 flex-col gap-(--space-1)">
                    <Text as="span" size="secondary" weight="medium" tone="primary" truncate>
                      {row.name}
                    </Text>
                    <div className="flex min-w-0 flex-wrap items-center gap-(--space-1)">
                      <Badge size="xs" tone={row.kind === "capture" ? "info" : "accent"}>
                        {row.kind === "reply"
                          ? t("Reply rule")
                          : row.kind === "capture"
                            ? t("Capture rule")
                            : t("Follow-up rule")}
                      </Badge>
                      {shownChips.map((chip) => (
                        <Badge key={chip} size="xs" tone="neutral" truncate>
                          {chip}
                        </Badge>
                      ))}
                      {extraChips > 0 ? (
                        <Badge size="xs" tone="neutral">
                          {t("+{p0}", { p0: formatNumber(extraChips) })}
                        </Badge>
                      ) : null}
                    </div>
                  </div>,
                  account ? (
                    <div key="account" className="inline-flex min-w-0 items-center gap-(--space-2)">
                      <PlatformMark platform={account.platform} size="sm" tooltip />
                      <Text as="span" size="secondary" tone="primary" truncate>
                        {account.name}
                      </Text>
                    </div>
                  ) : (
                    <Text key="account" as="span" size="secondary" tone="muted">
                      {t("Unknown account")}
                    </Text>
                  ),
                  <div key="trigger" className="flex min-w-0 flex-col gap-0.5">
                    <Text as="span" size="secondary" tone="primary">
                      {triggerPrimary}
                    </Text>
                    <Text as="span" size="caption" tone="muted">
                      {triggerSecondary}
                    </Text>
                  </div>,
                  <span
                    key="activity"
                    className="inbox-automation-activity whitespace-nowrap tabular-nums"
                  >
                    <Text as="span" size="secondary" tone={activity > 0 ? "primary" : "muted"}>
                      {activity > 0 ? formatNumber(activity) : "—"}
                    </Text>
                    {followUp?.lastFiredAt ? (
                      <Timestamp
                        className="block"
                        size="caption"
                        tone="muted"
                        value={followUp.lastFiredAt}
                      />
                    ) : null}
                  </span>,
                  <span
                    key="status"
                    className="inline-flex min-w-0 items-center gap-(--space-1) whitespace-nowrap"
                  >
                    <StatusDot tone={statusTone} />
                    <Text as="span" size="caption" tone="secondary">
                      {statusLabel}
                    </Text>
                  </span>,
                  row.kind === "follow-up" ? (
                    <FollowUpRuleControls
                      key="active"
                      client={client}
                      accounts={resolvedAccounts}
                      projects={projects}
                      rule={row.rule}
                      onChanged={putFollowUp}
                      onDeleted={(id) =>
                        changeFollowUps((rules) => rules.filter((rule) => rule.id !== id))
                      }
                      onProblem={(reason) =>
                        setActionProblem(
                          reason === undefined
                            ? undefined
                            : {
                                title: t("The rule could not be changed. Try again."),
                                details: kitErrorText(reason),
                              },
                        )
                      }
                    />
                  ) : (
                    <Switch
                      key="active"
                      aria-label={row.name}
                      compact
                      checked={row.enabled}
                      disabled={busyKey === row.key}
                      onCheckedChange={(next) => toggleRow(row, next)}
                    />
                  ),
                ]}
              />
            );
          })}
        </DataTable>
      )}
      {createOpen ? (
        <NewAutomationDialog
          client={client}
          accounts={resolvedAccounts}
          profiles={profiles}
          projectId={projectId}
          projects={projects}
          onCreatedFollowUp={putFollowUp}
          onClose={() => setCreateOpen(false)}
          onCreatedCapture={(saved) =>
            setCaptureRules((current) =>
              current.some((item) => item.id === saved.id)
                ? current.map((item) => (item.id === saved.id ? saved : item))
                : [saved, ...current],
            )
          }
          onCreatedReply={(saved) =>
            setReplyRules((current) =>
              current.some((item) => item.id === saved.id)
                ? current.map((item) => (item.id === saved.id ? saved : item))
                : [saved, ...current],
            )
          }
        />
      ) : null}
      {confirmation.dialog}
    </div>
  );
}
