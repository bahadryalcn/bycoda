import { useEffect, useState, useRef } from "react";
import { formatDate, t } from "../../../../shared/i18n";
import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import { Button } from "../../../../shared/ui/Button";
import { CollectionFooter } from "../../../../shared/ui/ContinuousList";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { ErrorDetails } from "../../../../shared/ui/ErrorDetails";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { AiAction } from "../../model/autonomy";
import type { SocialAccount, SocialJob } from "../../model/social";
import { accountName, knownJobErrorReason } from "../../model/socialAttention";
import type { SocialClient } from "../../model/socialClient";
import { ActivityRow, type ActivityKind } from "../common/ActivityRow";
import type { StatusTextStatus } from "../common/StatusText";
import { activitySummary } from "../overview/overviewModel";
import type { SocialScreenProps } from "../shell/screens";
import {
  appendUnique,
  cancelJob,
  cancelJobLabel,
  heldForApproval,
  mergeActivity,
  readActions,
  readJobs,
  type ActivityEntry,
  type LoadedHistory,
} from "./activityHistoryModel";
import { ActivityHistoryActions } from "./ActivityHistoryActions";
import { useReplyReview } from "../inbox/ReplyReview";
import { useAccountWrite } from "./useAccountWrite";
import { useRequestToken } from "./useRequestToken";
import "./accounts.css";

export type ActivityFilter = "all" | "review" | "failed";

export type ActivityHistoryProps = {
  client: SocialClient;
  /** Undefined until the accounts were read: rows then name no account. */
  accounts: SocialAccount[] | undefined;
  projectId?: string;
  /** False when the selected computer is offline or unreachable: write actions are disabled. */
  hostOnline?: boolean;
  /** Opens Inbox or Posts for a held or failed entry. */
  onNavigate?: SocialScreenProps["onNavigate"];
  /** Drops the outer top pane border when rendered inside a card or Disclosure. */
  embedded?: boolean;
  /** Highlights a deep-linked job when opened from a notification or Inbox link. */
  highlightJobId?: string;
  /** Incrementing signal from a parent screen to reload history without losing filter state. */
  refreshSignal?: number;
  highlightTarget?: unknown;
  /** Preview mode (Overview): caps visible rows to this count and hides the filter until Show all. */
  previewLimit?: number;
  /** Switches from preview mode to the full filterable history view. */
  onShowAll?: () => void;
  /** Called after an Approve, Cancel or Undo settles so the parent can refresh sibling lists. */
  onChanged?: () => void;
};

function jobKindText(kind: SocialJob["kind"]): string {
  switch (kind) {
    case "publish":
      return t("Publishing");
    case "reply":
      return t("Replies");
    case "message":
      return t("Direct messages");
    case "comment":
      return t("Comments");
  }
}

/** Glyph kind for a job; comments share the reply glyph. */
function jobActivityKind(kind: SocialJob["kind"]): ActivityKind {
  switch (kind) {
    case "publish":
      return "publish";
    case "reply":
    case "comment":
      return "reply";
    case "message":
      return "message";
  }
}

function reviewReasonText(reason: string | undefined): string {
  switch (reason) {
    case "awaiting_approval":
      return t("Waiting for your approval");
    case "retry_exhausted":
      return t("Stopped after repeated attempts");
    case "needs_human":
      return t("Waiting for you");
    default:
      return t("Needs review");
  }
}

function aiStatus(status: AiAction["status"]): StatusTextStatus {
  switch (status) {
    case "done":
      return "completed";
    case "queued":
      return "queued";
    case "failed":
      return "failed";
    case "blocked":
      return "blocked";
    case "undone":
      return "undone";
  }
}

function matchesFilter(entry: ActivityEntry, filter: ActivityFilter): boolean {
  if (filter === "all") return true;
  if (filter === "failed") {
    return entry.kind === "job" ? entry.job.status === "failed" : entry.action.status === "failed";
  }
  return entry.kind === "job"
    ? entry.job.status === "review"
    : entry.action.status === "blocked" || entry.action.status === "queued";
}

/**
 * What was sent and what AI did, newest first. Jobs need owner review when the Host holds them;
 * AI actions can be undone only when the Host recorded an inverse.
 */
export function ActivityHistory({
  client,
  accounts,
  projectId,
  hostOnline = true,
  onNavigate,
  embedded = false,
  highlightJobId,
  refreshSignal = 0,
  highlightTarget,
  previewLimit,
  onShowAll,
  onChanged,
}: ActivityHistoryProps) {
  const [history, setHistory] = useState<LoadedHistory>({
    jobs: [],
    actions: [],
  });
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [settled, setSettled] = useState<object>();
  const [loadProblem, setLoadProblem] = useState<{ title: string; details?: string }>();
  // Both are keyed by the request they belong to, so a reload or scope change drops them.
  const [moreLoading, setMoreLoading] = useState<object>();
  const [moreFailed, setMoreFailed] = useState<object>();
  const [attempt, setAttempt] = useState(0);
  const { failureTitle, details, write } = useAccountWrite(
    t("The action could not be undone. Try again."),
  );
  const heldWrite = useAccountWrite(t("The held post could not be changed. Try again."));

  // A new request object marks every reload as pending until its read settles.
  const request = useRequestToken([attempt, refreshSignal, client, projectId]);
  const loading = settled !== request;
  // A read that failed around a time offline is repeated once when the computer is back.
  const [reach, setReach] = useState({ request, wentOffline: !hostOnline });
  if (reach.request !== request) setReach({ request, wentOffline: !hostOnline });
  else if (!hostOnline && !reach.wentOffline) setReach({ request, wentOffline: true });
  else if (hostOnline && reach.wentOffline && loadProblem && !loading)
    setAttempt((value) => value + 1);
  const targetToken = useRequestToken([client, projectId, highlightJobId, highlightTarget]);
  const [seenTarget, setSeenTarget] = useState(targetToken);
  const [target, setTarget] = useState<{ token: object; job?: SocialJob }>();
  const focused = useRef<object | undefined>(undefined);
  const targetRow = useRef<HTMLDivElement>(null);
  if (seenTarget !== targetToken) {
    setSeenTarget(targetToken);
    if (highlightJobId) setFilter("all");
  }
  const resolving = !!highlightJobId && target?.token !== targetToken;
  const found = target?.token === targetToken ? target.job : undefined;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Resolve a deep link separately from the paged feed and ignore late Host results.
  useEffect(() => {
    if (!highlightJobId || !hostOnline) return;
    let alive = true;
    void client.request<SocialJob>("jobs.status", { id: highlightJobId }).then(
      (job) => {
        if (alive)
          setTarget({
            token: targetToken,
            job:
              job?.id === highlightJobId && (!projectId || job.projectIds?.includes(projectId))
                ? job
                : undefined,
          });
      },
      () => {
        if (alive) setTarget({ token: targetToken });
      },
    );
    return () => {
      alive = false;
    };
  }, [client, highlightJobId, hostOnline, targetToken, request, projectId]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Focus only once per navigation after the target is mounted.
  useEffect(() => {
    const row = targetRow.current;
    if (!row || !hostOnline || !found || focused.current === targetToken) return;
    focused.current = targetToken;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: "nearest" });
  }, [found, targetToken, hostOnline]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reads the Host job and AI action history for this request; `alive` drops a read that settles after a reload or scope change.
  useEffect(() => {
    let alive = true;
    Promise.all([readJobs(client, projectId), readActions(client)])
      .then(
        ([jobPage, actionPage]) => {
          if (!alive) return;
          setHistory({
            request,
            jobs: jobPage.jobs,
            jobsNext: jobPage.next,
            actions: actionPage.items,
            actionsNext: actionPage.next,
          });
          setLoadProblem(undefined);
        },
        (reason) => {
          if (alive)
            setLoadProblem({
              title: t("The activity could not be read. Try again."),
              details: presentRemoteError(reason, { explicit: true }),
            });
        },
      )
      .finally(() => {
        if (alive) setSettled(request);
      });
    return () => {
      alive = false;
    };
  }, [request, client, projectId]);

  const reload = () => setAttempt((value) => value + 1);
  const offlineReason = !hostOnline ? t("Host is offline.") : undefined;
  const review = useReplyReview(
    client,
    offlineReason,
    () => {
      reload();
      onChanged?.();
    },
    { surface: "activity", projectId, onNavigate },
  );
  const [cancelProblem, setCancelProblem] = useState("");
  const heldBusy = (jobId: string) =>
    heldWrite.is(`approve:${jobId}`) || heldWrite.is(`cancel:${jobId}`);
  // The Host's owner gate decides; a settled change reloads the history to show the new status.
  const settleHeld = (key: string, work: () => Promise<unknown>) =>
    void heldWrite
      .write(key, async () => {
        await work();
        return true;
      })
      .then((done) => {
        if (done) {
          reload();
          onChanged?.();
        }
      })
      .catch(() => undefined);
  const loadMore = () => {
    if (history.request !== request || moreLoading === request) return;
    const { jobsNext, actionsNext } = history;
    setMoreLoading(request);
    setMoreFailed(undefined);
    Promise.all([
      jobsNext === undefined ? undefined : readJobs(client, projectId, jobsNext),
      actionsNext === undefined ? undefined : readActions(client, actionsNext),
    ])
      .then(
        ([jobPage, actionPage]) =>
          // A reload or scope change in the meantime replaced the history this page continues.
          setHistory((current) =>
            current.request === request
              ? {
                  request,
                  jobs: jobPage ? appendUnique(current.jobs, jobPage.jobs) : current.jobs,
                  jobsNext: jobPage ? jobPage.next : current.jobsNext,
                  actions: actionPage
                    ? appendUnique(current.actions, actionPage.items)
                    : current.actions,
                  actionsNext: actionPage ? actionPage.next : current.actionsNext,
                }
              : current,
          ),
        () => setMoreFailed(request),
      )
      .finally(() => setMoreLoading((current) => (current === request ? undefined : current)));
  };
  const { entries: feed, held } = mergeActivity(
    history.jobs,
    history.actions,
    history.jobsNext !== undefined,
    history.actionsNext !== undefined,
  );
  const entries: ActivityEntry[] = found
    ? [
        { kind: "job", at: found.createdAt, job: found },
        ...feed.filter((e) => e.kind !== "job" || e.job.id !== found.id),
      ]
    : feed;
  const isPreview = previewLimit !== undefined;
  const filteredEntries = isPreview
    ? entries
    : entries.filter((entry) => matchesFilter(entry, filter));
  const visibleEntries = isPreview ? filteredEntries.slice(0, previewLimit) : filteredEntries;
  const hasMore = history.jobsNext !== undefined || history.actionsNext !== undefined || held > 0;
  const hasHiddenInPreview = isPreview && (entries.length > previewLimit || hasMore);
  const nameOf = (accountId: string) => accountName(accounts, accountId);
  const titleOf = (job: SocialJob) =>
    [jobKindText(job.kind), nameOf(job.accountId)].filter(Boolean).join(", ");

  const content = (
    <>
      {review.dialog}
      {resolving && hostOnline ? (
        <Text>{t("Loading activity…")}</Text>
      ) : highlightJobId && !found ? (
        <InlineError retry={{ onRetry: reload }}>{t("This activity is unavailable.")}</InlineError>
      ) : null}
      {cancelProblem ? <InlineError>{cancelProblem}</InlineError> : null}
      {!isPreview && entries.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            label={t("Filter activity")}
            value={filter}
            options={[
              { value: "all", label: t("All") },
              { value: "review", label: t("Needs review") },
              { value: "failed", label: t("Failed") },
            ]}
            onValueChange={(value) => setFilter(value as ActivityFilter)}
          />
        </div>
      ) : null}
      {loadProblem ? (
        <InlineError
          details={loadProblem.details}
          retry={{ onRetry: reload, label: t("Try again") }}
        >
          {loadProblem.title}
        </InlineError>
      ) : failureTitle ? (
        <InlineError details={details}>{failureTitle}</InlineError>
      ) : heldWrite.failureTitle ? (
        <InlineError details={heldWrite.details}>{heldWrite.failureTitle}</InlineError>
      ) : null}
      {loading && !entries.length ? (
        <Skeleton
          delay={false}
          label={t("Loading…")}
          placeholder={<SkeletonList leading="icon" lines={2} rows={4} trailing="text" seed={2} />}
        />
      ) : null}
      {!highlightJobId && !loading && !entries.length && !hasMore && !loadProblem ? (
        <EmptyState
          size="inline"
          kind="empty"
          className="social-muted"
          description={t("Nothing has been sent or changed yet.")}
        />
      ) : null}
      {!loading && !hasMore && entries.length > 0 && !visibleEntries.length ? (
        <EmptyState
          size="inline"
          kind="filtered"
          description={t("No activity matches this filter.")}
          onReset={() => setFilter("all")}
          resetLabel={t("Show all")}
        />
      ) : null}
      {visibleEntries.map((entry) => {
        if (entry.kind === "job") {
          const { job } = entry;
          const highlighted = !!highlightJobId && job.id === highlightJobId;
          const busy = heldBusy(job.id);
          const actionDisabledReason = offlineReason ?? (busy ? t("Working…") : undefined);
          const knownReason = job.status === "failed" ? knownJobErrorReason(job.error) : undefined;
          return (
            <div
              key={`job:${job.id}`}
              data-highlighted={highlighted ? "true" : undefined}
              ref={highlighted ? targetRow : undefined}
              tabIndex={highlighted ? -1 : undefined}
              data-job-id={job.id}
            >
              <ActivityRow
                title={titleOf(job)}
                time={formatDate(job.createdAt, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
                status={job.status}
                kind={jobActivityKind(job.kind)}
                details={
                  <>
                    <p>{truncateGraphemes(job.payload.text, 160)}</p>
                    {job.status === "review" ? (
                      <InlineMessage tone="warning" live="off">
                        {reviewReasonText(job.reviewReason)}
                      </InlineMessage>
                    ) : null}
                    {heldForApproval(job) ? (
                      <div className="social-field-row">
                        <ActivityHistoryActions
                          job={job}
                          client={client}
                          accountName={nameOf(job.accountId)}
                          platform={accounts?.find((a) => a.id === job.accountId)?.platform}
                          onNavigate={onNavigate}
                          review={review.open}
                          disabledReason={actionDisabledReason}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={heldWrite.is(`cancel:${job.id}`)}
                          disabled={!hostOnline || busy}
                          disabledReason={actionDisabledReason}
                          onClick={() =>
                            settleHeld(`cancel:${job.id}`, () =>
                              cancelJob(
                                client,
                                job,
                                nameOf(job.accountId) ?? t("Unknown account"),
                              ).then(setCancelProblem),
                            )
                          }
                        >
                          {cancelJobLabel(job.kind)}
                        </Button>
                      </div>
                    ) : null}
                    {knownReason ? (
                      <Text as="p" size="caption" tone="danger" leading="inherit">
                        {knownReason}
                      </Text>
                    ) : null}
                    {job.error ? <ErrorDetails detail={job.error} title={titleOf(job)} /> : null}
                  </>
                }
              />
            </div>
          );
        }
        const { action } = entry;
        return (
          <ActivityRow
            key={`action:${action.id}`}
            title={activitySummary(action)}
            time={formatDate(action.at, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
            status={aiStatus(action.status)}
            kind="other"
            details={
              action.reason ? (
                <Text as="p" size="caption" tone="secondary" leading="inherit">
                  {action.reason}
                </Text>
              ) : undefined
            }
            undo={
              action.undo
                ? {
                    onUndo: () =>
                      void write(`undo:${action.id}`, () => client.ai.undo(action.id))
                        .then((result) => {
                          if (result !== undefined) {
                            reload();
                            onChanged?.();
                          }
                        })
                        .catch(() => undefined),
                    ...(offlineReason
                      ? { blockedReason: offlineReason }
                      : action.status === "undone"
                        ? { blockedReason: t("Already undone.") }
                        : action.status !== "done"
                          ? {
                              blockedReason: t("Only finished actions can be undone."),
                            }
                          : {}),
                  }
                : undefined
            }
          />
        );
      })}
      {hasHiddenInPreview && onShowAll ? (
        <div className="flex justify-start">
          <Button variant="link" size="sm" onClick={onShowAll}>
            {t("Show all")}
          </Button>
        </div>
      ) : !isPreview && history.request === request && hasMore ? (
        <CollectionFooter
          hasMore
          loading={moreLoading === request}
          error={moreFailed === request ? t("The activity could not be read. Try again.") : null}
          partial={t("More activity is available. Load more to include older entries.")}
          onLoadMore={loadMore}
          onRetry={loadMore}
        />
      ) : null}
    </>
  );

  return embedded ? (
    <div className="flex min-w-0 flex-col gap-3">{content}</div>
  ) : (
    <section
      {...surfaceAttributes({ frame: "pane", edge: "block-start" }, "social-card")}
      aria-label={t("Activity")}
    >
      {content}
    </section>
  );
}
