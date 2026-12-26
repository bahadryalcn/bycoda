import { errorText } from "../../../shared/lib/errors";
import { scrollToStartWithin } from "../../../shared/lib/scrollWithin";
import { shortSha } from "../../../shared/lib/shortSha";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { ActionHost } from "../../../shared/ui/ActionHost";
import { Alert } from "../../../shared/ui/Alert";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { LiveText } from "../../../shared/ui/LiveText";
import { Badge, type BadgeTone } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Heading } from "../../../shared/ui/Heading";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { SkeletonBar } from "../../../shared/ui/Skeleton";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { Spinner } from "../../../shared/ui/Spinner";
import { Tab } from "../../../shared/ui/Tabs";
import { useTooltip, Tooltip } from "../../../shared/ui/Tooltip";
import { fetchCheckDetails, hasCheckDetails, localizeCheckNotice } from "../model/prChecks";
import { useT, useFormat } from "../../../shared/i18n";
import { CheckRepairForm, type CheckRepair } from "./CheckRepairForm";
import {
  CheckRepairProgress,
  CheckRepairStatus,
  findCheckRepair,
  useCheckRepairs,
  type RepairGroup,
} from "./CheckRepairProgress";
import { CheckEvidence } from "./CheckEvidence";
import { selectedChecksStillFailed } from "./prCheckSelection";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  CheckCircle,
  CircleDashed,
  CircleHelp,
  CircleX,
  Clock,
  ExternalLink,
  Minus,
  RefreshCw,
  WandSparkles,
  type IconComponent,
} from "../../../shared/ui/icons";
import type { GithubPrChecksView } from "../hooks/useGithubPrChecks";
import {
  CHECK_STATES,
  checkDuration,
  checkStateLabel,
  countChecks,
  describeCheckCounts,
  describeCheckSummary,
  isHttpUrl,
  sortChecks,
  type GithubPrCheck,
  type GithubPrChecksOverall,
  type GithubPrCheckState,
  type GithubCheckDetails,
} from "../model/githubPrChecks";
import { githubPullRequestRef } from "../model/pullRequestReads";
import {
  checkDetailsFromLog,
  pullRequestErrorMessage,
  usePullRequestCheckLog,
} from "../../pull-requests/public/panel";

/** A state glyph; `"spinner"` is the shared pending Spinner instead of an icon. */
type Mark = { Icon: IconComponent | "spinner"; tone: BadgeTone };

function overallMark(overall: GithubPrChecksOverall): Mark {
  switch (overall.kind) {
    case "loading":
      return { Icon: "spinner", tone: "neutral" };
    case "error":
      return { Icon: AlertCircle, tone: "danger" };
    case "fail":
      return { Icon: CircleX, tone: "danger" };
    case "pending":
      return { Icon: "spinner", tone: "accent" };
    case "pass":
      return { Icon: CheckCircle, tone: "success" };
    case "neutral":
      return { Icon: CircleDashed, tone: "neutral" };
  }
}

function checkMark(state: GithubPrCheckState): Mark {
  switch (state) {
    case "pass":
      return { Icon: CheckCircle, tone: "success" };
    case "fail":
      return { Icon: CircleX, tone: "danger" };
    case "pending":
      return { Icon: "spinner", tone: "accent" };
    case "approval":
      return { Icon: Clock, tone: "warning" };
    case "cancel":
      return { Icon: Minus, tone: "warning" };
    case "unknown":
      return { Icon: CircleHelp, tone: "neutral" };
    case "skipping":
      return { Icon: CircleDashed, tone: "neutral" };
  }
}

function MarkGlyph({ mark, size }: { mark: Mark; size: "sm" | "md" }) {
  return (
    <Badge
      appearance="subtle"
      size="xs"
      tone={mark.tone}
      aria-hidden="true"
      icon={mark.Icon === "spinner" ? <Spinner size={size} /> : <mark.Icon strokeWidth={1.5} />}
    />
  );
}

/** PR detail Checks tab; its accessible name includes the overall counts. */
export function PrChecksTab({ overall }: { overall: GithubPrChecksOverall }) {
  const t = useT();
  const mark = overallMark(overall);
  const label = t("Checks: {p0}", { p0: overall.description });
  return (
    <Tab value="checks" aria-label={label}>
      <Text size="inherit" tone="inherit" leading="none">
        {t("Checks")}
      </Text>
      {overall.kind === "fail" ? (
        <Badge variant="count" size="xs" tone="danger">
          {overall.failed}
        </Badge>
      ) : (
        <MarkGlyph mark={mark} size="sm" />
      )}
    </Tab>
  );
}

function PrCheckRow({
  check,
  provider,
  cwd,
  repo,
  number,
  headOid,
  autoExpand,
  refreshToken,
  onFix,
  fixDisabled,
  fixDisabledReason,
  fixAnchor,
  repairItem,
  revealToken,
  statusColumn,
  fixColumn,
}: {
  check: GithubPrCheck;
  provider?: GithubPrChecksView["provider"];
  cwd: string;
  repo: string;
  /** The pull request; the Host reads a GitHub check's log through it. */
  number: number;
  headOid: string;
  autoExpand: boolean;
  refreshToken: unknown;
  onFix?: (anchor: HTMLButtonElement) => void;
  fixDisabled?: boolean;
  fixDisabledReason?: string;
  fixAnchor?: HTMLButtonElement;
  repairItem?: RepairGroup["items"][number];
  revealToken?: number;
  /** A status cell only while a repair runs: otherwise the group and headline already name the state. */
  statusColumn?: boolean;
  /** Another row offers a fix, so rows without one hold its space. */
  fixColumn?: boolean;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const rowRef = useRef<HTMLLIElement>(null);
  const fixRef = useRef<HTMLButtonElement>(null);
  const fixOpen = Boolean(fixAnchor && fixAnchor === fixRef.current);
  // GitHub checks come from the Host, which reads their logs through the pull request.
  const host = !!check.checkId;
  const hostRef = host ? githubPullRequestRef(repo, number) : undefined;
  const jobId =
    hasCheckDetails(check) && (!host || hostRef)
      ? (check.checkId ?? JSON.stringify(check.detailsRef ?? check.url))
      : null;
  const expandable = Boolean(cwd && jobId);
  const [expanded, setExpanded] = useState(autoExpand && expandable);
  useEffect(() => {
    if (!revealToken) return;
    if (expandable) setExpanded(true);
    const row = rowRef.current;
    if (!row) return;
    row.focus({ preventScroll: true });
    // Move only the PR viewport: scrollIntoView would also scroll the desktop shell.
    const scroller = row.closest<HTMLElement>("[data-inbox-detail-scroll]");
    if (scroller) scrollToStartWithin(row, scroller);
  }, [revealToken, expandable]);
  const [loaded, setLoaded] = useState<{
    key: string;
    details: GithubCheckDetails | null;
    error: string | null;
  } | null>(null);
  const [nativeLoading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const detailsId = useId();
  const revision = JSON.stringify([headOid, check.state, check.startedAt, check.completedAt]);
  const detailsKey = JSON.stringify([cwd, repo, jobId, check.provider, check.instance, revision]);
  // The Host caches a GitHub check's log and reports changes on its refresh stream; the
  // revision keys the answer, so a rerun never shows the previous run's log.
  const hostLog = usePullRequestCheckLog(cwd || undefined, hostRef, check.checkId, {
    enabled: expanded && !!jobId,
    revision,
  });
  // Details belong to the check revision they were fetched for, so a new key
  // starts empty without a clearing effect.
  const current = loaded?.key === detailsKey ? loaded : null;
  const details = host
    ? hostLog.data
      ? checkDetailsFromLog(hostLog.data)
      : null
    : (current?.details ?? null);
  const error = host
    ? hostLog.error
      ? pullRequestErrorMessage(hostLog.error, t)
      : null
    : (current?.error ?? null);
  const loading = host ? hostLog.isFetching : nativeLoading;
  const retryDetails = () => {
    if (host) void hostLog.refetch();
    else setRetry((value) => value + 1);
  };
  const wantsAutoExpand = autoExpand && expandable;
  const [previousWantsAutoExpand, setPreviousWantsAutoExpand] = useState(wantsAutoExpand);
  if (previousWantsAutoExpand !== wantsAutoExpand) {
    setPreviousWantsAutoExpand(wantsAutoExpand);
    if (wantsAutoExpand) setExpanded(true);
  }
  // GitLab and Azure DevOps job details stay native: load them for the expanded check revision
  // and again on each checks poll.
  useEffect(() => {
    if (host || !expanded || !jobId) return;
    let active = true;
    setLoading(true);
    // Routine polls keep evidence mounted while fetching updated job steps.
    fetchCheckDetails(cwd, repo, number, check)
      .then(
        (result) => {
          if (active) setLoaded({ key: detailsKey, details: result, error: null });
        },
        (reason: unknown) => {
          if (!active) return;
          const message = errorText(reason);
          setLoaded((previous) => ({
            key: detailsKey,
            details: previous?.key === detailsKey ? previous.details : null,
            error: message,
          }));
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [host, expanded, cwd, repo, number, jobId, detailsKey, refreshToken, retry]);
  const mark = checkMark(check.state);
  const status = checkStateLabel(check.state, t);
  const duration = checkDuration(check.startedAt, check.completedAt);
  const workflow = check.workflow.trim();
  const meta = [workflow, status, check.allowFailure ? t("Failure allowed") : null, duration]
    .filter((part) => part)
    .join(", ");
  const failedStep = details?.steps
    .filter((step) => step.state === "fail")
    .map((step) => step.name)
    .join(", ");
  const failureMessage = details?.annotations
    .find((annotation) => annotation.level === "failure")
    ?.message.split(/\r?\n/)
    .find((line) => line.trim());
  const subtitle =
    failureMessage || (failedStep ? t("Failed at {p0}", { p0: failedStep }) : status);
  const title = `${check.name}, ${status}${duration ? `, ${t("took {p0}", { p0: duration })}` : ""}${workflow ? `, ${workflow}` : ""}`;
  // Only a clipped name needs a hint; status, duration and the failed step are already on the row.
  const rowHint = useTooltip({
    label: [check.name, workflow].filter(Boolean).join("\n"),
    when: "overflow",
  });
  const url = check.url;
  const linked = isHttpUrl(url);
  const body = (
    <>
      <span className="grid h-7 w-5 shrink-0 place-items-center">
        <MarkGlyph mark={mark} size="sm" />
      </span>
      {/* One name column width for every row kind (expandable or not, with or without actions),
          so the status badges line up. It leaves room for the widest status, the time (hidden
          when narrow) and the actions, and is capped at 28rem. */}
      <span
        className={`flex min-w-0 flex-col ${
          statusColumn
            ? "w-[clamp(6rem,calc(100cqw-21rem),28rem)] @max-[480px]/checks:w-[clamp(6rem,calc(100cqw-18rem),28rem)]"
            : fixColumn
              ? "w-[clamp(6rem,calc(100cqw-17.5rem),32rem)] @max-[480px]/checks:w-[clamp(6rem,calc(100cqw-14.5rem),32rem)]"
              : "w-[clamp(6rem,calc(100cqw-13rem),40rem)] @max-[480px]/checks:w-[clamp(6rem,calc(100cqw-10rem),40rem)]"
        }`}
      >
        <span className="flex min-w-0 items-baseline gap-2.5">
          <Text
            data-check-name
            size="secondary"
            weight="medium"
            tone="neutral"
            truncate={!expanded}
            className={`min-w-0 ${expanded ? "break-all" : ""}`}
          >
            {check.name}
          </Text>
          {workflow ? (
            <Text
              size="caption"
              tone="secondary"
              truncate
              className="min-w-0 shrink-[2] @max-[560px]/checks:hidden"
            >
              {workflow}
            </Text>
          ) : null}
        </span>
        {(!repairItem || expanded) && (failureMessage || failedStep) ? (
          <Text
            size="caption"
            tone="secondary"
            truncate={!expanded}
            className={`mt-0.5 min-w-0 ${expanded ? "break-words" : ""}`}
          >
            {subtitle}
          </Text>
        ) : null}
        <span className="sr-only">
          {meta}
          {failureMessage && failedStep ? t("; Failed at {p0}", { p0: failedStep }) : ""}
        </span>
      </span>
    </>
  );
  const rowSurface = surfaceAttributes(
    { radius: "control" },
    "flex min-w-0 items-center gap-2.5 text-start",
  );
  const statusCell = statusColumn ? (
    <span className="min-w-14 shrink-0 text-start whitespace-nowrap">
      {repairItem ? (
        <CheckRepairStatus item={repairItem} />
      ) : (
        <Badge tone={mark.tone} size="xs" appearance="subtle" className="whitespace-nowrap">
          {status}
        </Badge>
      )}
    </span>
  ) : null;
  const durationCell = (
    <Text
      size="caption"
      tone="secondary"
      className="me-1 w-11 shrink-0 whitespace-nowrap text-end tabular-nums @max-[480px]/checks:hidden"
    >
      {duration}
    </Text>
  );
  const fixButton = onFix ? (
    <Button
      iconOnly
      label={t("Fix {p0} with AI", { p0: check.name })}
      variant="ghost"
      type="button"
      ref={fixRef}
      onClick={(event) => onFix(event.currentTarget)}
      disabled={fixDisabled}
      disabledReason={fixDisabledReason}
      aria-haspopup="dialog"
      aria-expanded={fixOpen}
      tooltip={t("Fix with AI")}
      data-no-drag=""
      className="shrink-0"
    >
      <WandSparkles className="icon-sm" strokeWidth={1.5} />
    </Button>
  ) : fixColumn ? (
    <span className="size-7 shrink-0" aria-hidden="true" />
  ) : null;
  const linkButton = linked ? (
    <Button
      iconOnly
      label={t("Open {p0} check", { p0: check.name })}
      variant="ghost"
      type="button"
      tooltip={t("View full log")}
      data-no-drag=""
      onClick={() => openUrlSafely(url)}
    >
      <ExternalLink className="icon-sm" strokeWidth={1.5} />
    </Button>
  ) : (
    <span className="size-7 shrink-0" aria-hidden="true" />
  );
  const detailsBody = expanded ? (
    <Text
      as="div"
      size="caption"
      tone="inherit"
      id={detailsId}
      className="min-w-0 space-y-3 py-3 ps-10 pe-3 @max-[420px]/checks:ps-3"
    >
      {loading && !details && !error ? (
        <SkeletonList rows={3} lines={1} density="compact" seed={6} label={t("Loading steps…")} />
      ) : null}
      {error ? (
        <ErrorNotice
          title={t("Could not load job details.")}
          detail={error}
          action={{
            label: t("Retry details"),
            onClick: retryDetails,
            pending: loading,
          }}
        />
      ) : null}
      {details ? (
        <>
          {details.annotations.length ? (
            <CheckEvidence
              annotations={details.annotations}
              provider={check.provider ?? provider}
              cwd={cwd}
              repo={repo}
              headOid={headOid}
            />
          ) : null}
          {details.steps.length ? (
            <Disclosure
              size="sm"
              summary={
                <>
                  {t("View run steps")}{" "}
                  <Text size="caption" tone="secondary" className="@max-[420px]/checks:hidden">
                    {describeCheckCounts(countChecks(details.steps), t, formatNumber)}
                  </Text>
                </>
              }
            >
              <ol className="space-y-1" aria-label={t("{p0} steps", { p0: check.name })}>
                {details.steps.map((step, index) => {
                  const stepMark = checkMark(step.state);
                  return (
                    <li
                      key={index}
                      {...surfaceAttributes(
                        {
                          radius: "sm",
                          tone: step.state === "fail" ? "danger" : undefined,
                        },
                        "flex items-center gap-2 px-2 py-1",
                      )}
                    >
                      <MarkGlyph mark={stepMark} size="sm" />
                      <Text size="inherit" tone="secondary" className="min-w-0 flex-1 break-words">
                        {step.name}
                        <span className="sr-only">: {checkStateLabel(step.state, t)}</span>
                      </Text>
                      <Text size="inherit" tone="secondary" className="shrink-0 tabular-nums">
                        {checkDuration(step.startedAt, step.completedAt)}
                      </Text>
                    </li>
                  );
                })}
              </ol>
            </Disclosure>
          ) : (
            <EmptyState
              size="inline"
              kind="empty"
              description={t("No steps reported for this job.")}
            />
          )}
          {check.state === "fail" && !details.annotations.length && !details.notice ? (
            <EmptyState
              size="inline"
              kind="empty"
              description={t("No error annotations reported. View the full log at the check URL.")}
            />
          ) : null}
          {details.log ? (
            <Disclosure size="sm" className="mt-3" summary={t("View logs")}>
              <OutputBlock size="caption" tone="inherit" className="mt-2 max-h-72 overflow-auto">
                {details.log}
              </OutputBlock>
            </Disclosure>
          ) : null}
          {/* Always mounted so a notice is announced when it first appears. */}
          <LiveText
            tone="secondary"
            className="mt-3 block empty:hidden"
            text={details.notice ? localizeCheckNotice(details.notice, t) : ""}
          />
        </>
      ) : null}
    </Text>
  ) : null;
  return (
    <li
      {...rowHint.trigger}
      onPointerEnter={(event) => {
        if (event.target instanceof Element && event.target.closest("[data-no-drag]")) return;
        rowHint.trigger.onPointerEnter(event);
      }}
      onPointerOver={(event) => {
        if (event.target instanceof Element && event.target.closest("[data-no-drag]"))
          rowHint.hide();
        else rowHint.trigger.onPointerEnter(event);
      }}
      onFocus={(event) => {
        if (event.target.closest("[data-no-drag]")) rowHint.hide();
        else rowHint.trigger.onFocus(event);
      }}
      ref={rowRef}
      tabIndex={-1}
      {...surfaceAttributes({ radius: "control" }, "min-w-0")}
    >
      {expandable ? (
        <Disclosure
          variant="row"
          size="sm"
          chevron="end"
          open={expanded}
          onOpenChange={setExpanded}
          summary={
            <span className="flex min-w-0 items-center gap-2.5">
              {body}
              {statusCell}
              {durationCell}
            </span>
          }
          summaryActions={
            <>
              {fixButton}
              {linkButton}
            </>
          }
        >
          {detailsBody}
        </Disclosure>
      ) : (
        <ActionHost
          padding={{ inline: "md", block: "xs" }}
          className="min-w-0 gap-2 @max-[420px]/checks:gap-1"
        >
          {/* The same cell spacing as an expandable row's summary, so status and time line up. */}
          <span className="flex min-w-0 items-center gap-2.5">
            {linked ? (
              // The desktop WebView cannot rely on target=_blank, so rows open
              // through the same opener as every other external link.
              <Button
                variant="item"
                motion="none"
                className="min-w-0 text-start"
                type="button"
                aria-label={title}
                onClick={() => openUrlSafely(url)}
              >
                {body}
              </Button>
            ) : (
              <div {...rowSurface}>{body}</div>
            )}
            {statusCell}
            {durationCell}
          </span>
          {/* The name column is capped so status and time stay beside it; the actions take the rest. */}
          <span className="ms-auto flex shrink-0 items-center gap-2">
            {fixButton}
            <span className="size-7 shrink-0" aria-hidden="true" />
          </span>
          {linkButton}
        </ActionHost>
      )}
      {rowHint.tooltip}
    </li>
  );
}

/**
 * Checks tab body: manual refresh, initial loading, the no-checks state and a
 * load error with retry. A failed refresh keeps the previous rows on screen
 * behind an explicit out-of-date notice.
 */
export function InboxPrChecks({
  view,
  onRefresh,
  cwd = "",
  repo = "",
  number = 0,
  repair,
  actions,
}: {
  view: GithubPrChecksView;
  onRefresh: () => void;
  cwd?: string;
  repo?: string;
  /** The pull request number; GitHub check logs are read through it. */
  number?: number;
  repair?: CheckRepair;
  /** Owner actions on the checks (rerun, approve workflows), beside refresh. */
  actions?: ReactNode;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const { checks, loading, refreshing, error, stale } = view;
  const repairGroups = useCheckRepairs(cwd, repo, repair?.number, view);
  const revealScope = JSON.stringify([cwd, repo, repair?.number, checks?.headOid]);
  const [revealed, setRevealed] = useState<{
    name: string;
    workflow: string;
    scope: string;
    token: number;
  } | null>(null);
  const [showOthers, setShowOthers] = useState(false);
  const allFixRef = useRef<HTMLButtonElement>(null);
  const [selection, setSelection] = useState<{
    checks: GithubPrCheck[];
    anchor: HTMLButtonElement;
    scope: string;
  } | null>(null);
  const selectionValid = Boolean(
    selection &&
    checks &&
    selection.scope === revealScope &&
    selectedChecksStillFailed(selection.checks, checks.checks),
  );
  if (selection && !selectionValid) setSelection(null);
  if (view.unavailable)
    return (
      <EmptyState
        size="inline"
        kind="empty"
        description={
          view.unavailable === "host"
            ? t("Update bycoda Host to see pull requests.")
            : t("Open the project to see checks.")
        }
        data-inbox-pr-checks-unavailable={view.unavailable}
      />
    );
  if (loading && !checks && !error) {
    return (
      <SurfaceLoading title={t("Loading checks…")}>
        {[0, 1, 2].map((index) => (
          <div key={index} className="flex items-center gap-2.5 px-2 py-1.5">
            <SkeletonBar shape="square" width="1rem" height="1rem" />
            <SkeletonBar width="40%" />
            <SkeletonBar shape="pill" width="3.5rem" height="1rem" />
          </div>
        ))}
      </SurfaceLoading>
    );
  }
  if (!checks && error) {
    return (
      <div className="flex flex-col items-start gap-2" data-inbox-pr-checks>
        <ErrorNotice title={t("Could not load the checks.")} detail={error} />
        <Button
          variant="ghost"
          type="button"
          aria-label={t("Retry loading checks")}
          loading={loading || refreshing}
          startIcon={<RefreshCw className="icon-sm" strokeWidth={1.5} />}
          onClick={onRefresh}
        >
          {t("Retry")}
        </Button>
      </div>
    );
  }
  const rows = checks ? sortChecks(checks.checks) : [];
  const counts = countChecks(rows);
  const attention = counts.fail + counts.pending + counts.approval + counts.cancel + counts.unknown;
  const groups = CHECK_STATES.map((state) => ({
    state,
    rows: rows.filter((row) => row.state === state),
    other: state === "pass" || state === "skipping",
  }));
  const othersHidden = groups.some((group) => group.other && group.rows.length > 0);
  const failedRows = rows.filter((row) => row.state === "fail");
  // A group label only earns its place beside another group; a lone group is the headline.
  const labelled = (other: boolean) =>
    groups.filter((group) => group.other === other && group.rows.length > 0).length > 1;
  const renderGroup = (group: (typeof groups)[number]) =>
    group.rows.length ? (
      <div key={group.state}>
        {labelled(group.other) ? (
          <SectionLabel as="h3" count={group.rows.length} className="mb-1.5 mt-3 px-2">
            {checkStateLabel(group.state, t)}
          </SectionLabel>
        ) : null}
        <ul className="flex flex-col gap-0.5">
          {group.rows.map((check, index) => (
            <PrCheckRow
              key={JSON.stringify([
                cwd,
                repo,
                repair?.number,
                checks?.headOid,
                check.workflow,
                check.name,
                check.url,
                group.rows
                  .slice(0, index)
                  .filter(
                    (row) =>
                      row.workflow === check.workflow &&
                      row.name === check.name &&
                      row.url === check.url,
                  ).length,
              ])}
              check={check}
              revealToken={
                revealed?.scope === revealScope &&
                revealed.name === check.name &&
                revealed.workflow === check.workflow
                  ? revealed.token
                  : undefined
              }
              repairItem={checks ? findCheckRepair(repairGroups, check, checks) : undefined}
              onFix={
                repair && check.state === "fail" && failedRows.length > 1
                  ? (anchor) =>
                      setSelection({
                        checks: [check],
                        anchor,
                        scope: revealScope,
                      })
                  : undefined
              }
              fixDisabled={refreshing || stale || Boolean(error)}
              fixDisabledReason={fixBlockedReason}
              fixAnchor={selection?.anchor}
              provider={view.provider}
              statusColumn={repairGroups.length > 0}
              fixColumn={Boolean(repair) && failedRows.length > 1}
              cwd={cwd}
              repo={repo}
              number={number}
              headOid={checks?.headOid ?? ""}
              autoExpand={
                repairGroups.length === 0 && check === rows.find((row) => row.state === "fail")
              }
              refreshToken={checks}
            />
          ))}
        </ul>
      </div>
    ) : null;
  const requiredFailures = rows.filter((row) => row.state === "fail" && !row.allowFailure).length;
  const headline = requiredFailures
    ? requiredFailures === 1
      ? t("{p0} check needs a fix", { p0: formatNumber(requiredFailures) })
      : t("{p0} checks need a fix", { p0: formatNumber(requiredFailures) })
    : counts.fail
      ? t("Optional checks failed")
      : counts.pending
        ? counts.pending === 1
          ? t("{p0} check is running", { p0: formatNumber(counts.pending) })
          : t("{p0} checks are running", { p0: formatNumber(counts.pending) })
        : attention
          ? attention === counts.cancel
            ? attention === 1
              ? t("{p0} check cancelled", { p0: formatNumber(attention) })
              : t("{p0} checks cancelled", { p0: formatNumber(attention) })
            : attention === 1
              ? t("{p0} check needs attention", { p0: formatNumber(attention) })
              : t("{p0} checks need attention", { p0: formatNumber(attention) })
          : counts.pass
            ? t("Checks passed")
            : t("No checks reported");
  // With attention rows the headline and the groups already say it; a settled list keeps the counts.
  const summary =
    attention === 0 ? describeCheckSummary({ ...counts, fail: 0 }, t, formatNumber) : null;
  const fixBlockedReason = error
    ? t("Reload the checks first.")
    : t("Wait for the latest check results.");
  return (
    <section
      data-inbox-pr-checks
      aria-label={t("Pull request checks")}
      className="@container/checks flex min-w-0 flex-col gap-2"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            {rows.length === 0 ? (
              <Text as="p" size="secondary" tone="secondary">
                {headline}
              </Text>
            ) : (
              <Heading size="section">{headline}</Heading>
            )}
          </div>
          {checks?.headOid ? (
            <Tooltip label={checks.headOid} asChild>
              <Text as="p" size="caption" tone="secondary" className="mt-1 break-all">
                {checks.pipelineOid && checks.pipelineOid !== checks.headOid
                  ? t("Pipeline commit {p0}, source commit {p1}", {
                      p0: shortSha(checks.pipelineOid),
                      p1: shortSha(checks.headOid),
                    })
                  : t("Checked commit {p0}", { p0: shortSha(checks.headOid) })}
              </Text>
            </Tooltip>
          ) : null}
          {summary ? (
            <Text as="p" size="caption" tone="secondary" className="mt-1">
              {summary}
            </Text>
          ) : null}
          <span className="sr-only">{describeCheckCounts(counts, t, formatNumber)}</span>
        </div>
        <div className="flex min-w-0 flex-wrap items-start justify-end gap-2">
          {actions}
          {repair && failedRows.length > 0 ? (
            <Button
              variant="ghost"
              ref={allFixRef}
              type="button"
              disabled={refreshing || stale || Boolean(error)}
              disabledReason={fixBlockedReason}
              onClick={(event) =>
                setSelection({
                  checks: failedRows,
                  anchor: event.currentTarget,
                  scope: revealScope,
                })
              }
              aria-haspopup="dialog"
              aria-label={
                failedRows.length === 1
                  ? t("Fix {p0} with AI", { p0: failedRows[0].name })
                  : t("Fix all failed")
              }
              aria-expanded={Boolean(selection && selection.anchor === allFixRef.current)}
              className="shrink-0"
            >
              <WandSparkles className="icon-sm" strokeWidth={1.5} />
              {failedRows.length === 1 ? t("Fix with AI") : t("Fix all failed")}
              {failedRows.length > 1 ? (
                <Badge variant="count" size="xs" aria-hidden="true">
                  {failedRows.length}
                </Badge>
              ) : null}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            type="button"
            iconOnly
            label={t("Refresh checks")}
            disabled={refreshing}
            disabledReason={t("Wait for the current operation to finish")}
            loading={refreshing && !stale}
            onClick={onRefresh}
          >
            <RefreshCw className="icon-sm" strokeWidth={1.5} />
          </Button>
        </div>
      </div>
      {stale && error ? (
        <ErrorNotice
          title={t("Checks refresh failed")}
          message={t("Saved results may be out of date.")}
          detail={error}
          action={{ label: t("Retry loading checks"), onClick: onRefresh, pending: refreshing }}
        />
      ) : stale ? (
        <Alert tone="warning">
          <Text as="p" size="caption" tone="inherit" weight="medium">
            {t("Checking the latest revision…")}
          </Text>
        </Alert>
      ) : null}
      {repair ? (
        <CheckRepairProgress
          cwd={cwd}
          repo={repo}
          repair={repair}
          view={view}
          onShowCheck={(check) => {
            setShowOthers(true);
            setSelection(null);
            setRevealed((previous) => ({
              name: check.name,
              workflow: check.workflow,
              scope: revealScope,
              token: (previous?.token ?? 0) + 1,
            }));
          }}
        />
      ) : null}
      {selection && selectionValid && repair ? (
        <CheckRepairForm
          key={`${selection.scope}:${JSON.stringify(selection.checks)}`}
          anchor={selection.anchor}
          checks={selection.checks}
          headOid={checks?.headOid ?? ""}
          cwd={cwd}
          repo={repo}
          repair={repair}
          blocked={refreshing || stale || Boolean(error)}
          onClose={() => setSelection(null)}
        />
      ) : null}
      {rows.length === 0 ? null : (
        <>
          {groups.filter((group) => !group.other).map(renderGroup)}
          {othersHidden ? (
            <Disclosure
              size="sm"
              className={attention ? "mt-3" : "[&>summary]:hidden"}
              open={!attention || showOthers}
              onOpenChange={setShowOthers}
              summary={describeCheckCounts(
                {
                  ...countChecks([]),
                  pass: counts.pass,
                  skipping: counts.skipping,
                },
                t,
                formatNumber,
              )}
            >
              {groups.filter((group) => group.other).map(renderGroup)}
            </Disclosure>
          ) : null}
        </>
      )}
    </section>
  );
}
