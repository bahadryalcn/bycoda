import { errorText } from "../../../shared/lib/errors";
import { Text } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { InboxStatusBadge } from "./InboxStatusBadge";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { Heading } from "../../../shared/ui/Heading";
import { Badge } from "../../../shared/ui/Badge";
import { BadgeList } from "../../../shared/ui/BadgeList";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError } from "../../../shared/ui/InlineError";
import { InboxCodeSkeleton, InboxDetailSkeleton } from "./InboxLoadingSkeletons";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Tab, TabList, TabPanel, Tabs } from "../../../shared/ui/Tabs";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { t, useT, useFormat } from "../../../shared/i18n";
import { useGithubPrChecks } from "../hooks/useGithubPrChecks";
import { useJiraWorkingProject } from "../hooks/useJiraWorkingProject";
import { summarizePrChecks } from "../model/githubPrChecks";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
import { ExternalLink, GitCompare, MessageSquare, MessageMultiple } from "../../../shared/ui/icons";
import { useId, useRef, useState, type ComponentPropsWithRef } from "react";
import { InboxProviderMark } from "./InboxProviderMark";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import {
  githubReviewDecisionLabel,
  githubWorkItemComment,
  githubWorkItemThread,
  gitlabAttentionLabel,
  inboxItemRef,
  inboxItemKey,
  inboxItemStatus,
  inboxPersonAvatarUrl,
  type InboxItem,
} from "../model/githubTasks";
import { copyText } from "../../../platform/tauri/clipboard";
import { providerLabel } from "../../../shared/lib/providerLabel";
import { projectName } from "../../../shared/lib/paths";
import { playCue } from "../../settings/model/sounds";
import { sameProjectPath } from "../../projects/model/recents";
import { sessionDisplayTitle } from "../../sessions/model/session";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { linearIssueComment, linearIssueThread } from "../model/linear";
import { jiraIssueComment, jiraIssueThread, type JiraIssueStatus } from "../model/jira";
import { JiraStatusPicker } from "./JiraStatusPicker";
import { gitlabWorkItemComment, gitlabWorkItemThread } from "../model/gitlab";
import { azureDevOpsWorkItemComment, azureDevOpsWorkItemThread } from "../model/azureDevOps";
import { AgentMarkdown } from "../../sessions/ui/AgentMarkdown";
import { SurfaceSelection } from "../../sessions/ui/SurfaceSelection";
import {
  conversationOnly,
  InboxComments,
  InboxCommentForm,
  inboxThreadCounts,
  type InboxReplyTarget,
} from "./InboxComments";
import { InboxHostPrDiff, InboxPrDiff } from "./InboxPrDiff";
import { InboxRelativeTime, hasInboxRelativeTime } from "./InboxRelativeTime";
import { InboxPrChecks, PrChecksTab } from "./InboxPrChecks";
import { useQueryClient } from "@tanstack/react-query";
import { PULL_REQUEST_CONFIRM } from "../../../shared/model/host-contracts/pull-requests";
import {
  PrChecksActions,
  PrChecksPill,
  PrCodeTab,
  PrGuideTab,
  PrHeader,
  PrMergeControl,
  PrReviewSubmit,
  PrSummaryTab,
  PrTimelineTab,
  PrWatchButton,
  pullRequestErrorMessage,
  pullRequestKeys,
  pullRequestRequest,
  usePullRequestDetail,
  useReviewGuideSettings,
  type TimelineOrder,
} from "../../pull-requests/public/panel";
import {
  InboxProjectOption,
  inboxStatusMark,
  InboxPerson,
  InboxProjectPicker,
  inboxLabelItems,
  CiRepairProps,
} from "./InboxPresentation";
import { InboxDescriptionSummary, InboxPrChangesGlance } from "./InboxPrOverview";
import { useInboxDetailData } from "./useInboxDetailData";

/** The body is the PR tabs' one shared panel; an issue has no tabs and stays a plain region. */
function DetailBody({ tabbed, ...props }: ComponentPropsWithRef<"div"> & { tabbed: boolean }) {
  return tabbed ? <TabPanel {...props} /> : <div {...props} />;
}

export function inboxShowsFullFileDiff(item: InboxItem): boolean {
  return item.provider === "github" && item.kind === "pr";
}

/** A tab an opener asks the detail to show; a new `request` shows it again. */
export type InboxDetailOpenTab = { name: "guide"; request: number };

export function InboxDetail({
  item,
  cwd,
  projects,
  revision,
  relatedSessions,
  mode = "inbox",
  visible = true,
  onDiscuss,
  onStart,
  repairSessions,
  onRepairChecks,
  onOpenSession,
  onItemChange,
  onJiraStatusChange,
  externalUrl,
  sessionId,
  openTab,
}: {
  item: InboxItem;
  cwd: string;
  projects: InboxProjectOption[];
  revision: number;
  relatedSessions: readonly SessionSummary[];
  mode?: "inbox" | "panel" | "document";
  visible?: boolean;
  onDiscuss?: () => void;
  onStart?: (item: InboxItem, body?: string) => void | Promise<void>;
  repairSessions?: CiRepairProps["repairSessions"];
  onRepairChecks?: CiRepairProps["onRepairChecks"];
  onOpenSession?: (sessionId: string) => void | Promise<void>;
  onItemChange?: (item: InboxItem) => void;
  onJiraStatusChange?: (status: JiraIssueStatus) => void;
  externalUrl?: string;
  /** The session this panel is open beside; its linked pull request can be watched from here. */
  sessionId?: string;
  /** A tab the opener asked for (a review guide notification opens Guide). */
  openTab?: InboxDetailOpenTab;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const detailLock = useLockOverscroll<HTMLDivElement>();
  const panel = mode !== "inbox";
  const tabsId = useId();
  const [diffFocusPath, setDiffFocusPath] = useState<string | undefined>();
  const [tab, setTab] = useState<"summary" | "code" | "checks" | "guide" | "timeline">(
    openTab?.name ?? "summary",
  );
  // A new open request shows its tab again, also when the panel already shows this pull request.
  const [openRequest, setOpenRequest] = useState(openTab?.request);
  if (openTab && openTab.request !== openRequest) {
    setOpenRequest(openTab.request);
    setTab(openTab.name);
  }
  const [revealChecks, setRevealChecks] = useState(0);
  const [timelineOrder, setTimelineOrder] = useState<TimelineOrder>("newest");
  const queryClient = useQueryClient();
  const [diffMode, setDiffMode] = useState<"hunks" | "full">("hunks");
  const fullFile = inboxShowsFullFileDiff(item) && diffMode === "full";
  const {
    linear,
    jira,
    tracker,
    jiraKey,
    gitlab,
    azuredevops,
    isPr,
    githubKind,
    gitlabKind,
    azureDevOpsKind,
    details,
    loading,
    error,
    retrying,
    retry,
    prDiff,
    diffLoading,
    diffError,
    thread,
    setThread,
    threadLoading,
    threadError,
    pullRequest,
  } = useInboxDetailData(item, revision, tab, fullFile, panel);
  // A GitHub pull request read through the Host gets the full panel: header, merge control,
  // Summary · Guide · Timeline · Code. GitLab, Azure DevOps and checkout-less GitHub pull
  // requests keep the read-only Summary · Code · Checks layout below.
  const hostDetail = usePullRequestDetail(pullRequest?.cwd, pullRequest?.ref, !!pullRequest).data;
  // A Host without review guides, or out of reach, hides the Guide tab; it shows while that is unknown.
  const guideSettings = useReviewGuideSettings(pullRequest?.cwd, !!pullRequest);
  const guideTab =
    guideSettings.data?.supported !== false && !(guideSettings.isError && !guideSettings.data);
  // Only the Host's pull request layout has a Guide tab.
  if (tab === "guide" && (!guideTab || !pullRequest)) setTab("summary");
  const externalActionLabel =
    item.kind === "pr"
      ? gitlab
        ? t("Review on GitLab")
        : azuredevops
          ? t("Review on ADO")
          : t("Review on GitHub")
      : linear
        ? t("Open in Linear")
        : jira
          ? t("Open in Jira")
          : gitlab
            ? t("Open on GitLab")
            : azuredevops
              ? t("Open on ADO")
              : t("Open on GitHub");
  const commentScope = `${cwd}:${item.projectPath}:${inboxItemKey(item)}`;
  const [replyTo, setReplyTo] = useRetainedState<InboxReplyTarget | null>(
    `inbox:reply:${commentScope}`,
    null,
  );
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [postRefreshError, setPostRefreshError] = useState<string | null>(null);
  const [threadRefreshing, setThreadRefreshing] = useState(false);
  const postingRef = useRef(false);
  const defaultProject =
    projects.find((project) => sameProjectPath(project.path, cwd))?.path ??
    projects[0]?.path ??
    cwd;
  const [startError, setStartError] = useState<string | null>(null);
  const [startProject, setStartProject] = useJiraWorkingProject(
    item,
    defaultProject,
    setStartError,
  );
  const [starting, setStarting] = useState(false);
  const chooseStartProject = tracker || ((gitlab || azuredevops) && !item.projectPath);
  const statusMark = inboxStatusMark(item);
  const status = tracker ? item.state || inboxItemStatus(item) : statusMark.label;

  const source = tracker ? item.teamName || item.repo : item.repo || projectName(item.projectPath);
  const attentionLabel =
    gitlab || azuredevops ? gitlabAttentionLabel(item.attentionReason ?? "") : "";
  const markdownCwd = chooseStartProject ? startProject || cwd : item.projectPath || cwd;
  const authorName = details?.author?.trim() ?? "";
  const extraAssignees = item.assignees.filter(
    (person) => !authorName || person.login.trim().toLowerCase() !== authorName.toLowerCase(),
  );
  const showAssignment = extraAssignees.length > 0 || item.assignees.length === 0;
  const reviewDecision = details?.reviewDecision?.trim() || thread?.reviewDecision?.trim() || "";
  const reviewLabel = githubReviewDecisionLabel(reviewDecision);
  const baseRef = details?.baseRefName?.trim() || thread?.baseRefName?.trim() || "";
  const headRef = details?.headRefName?.trim() || thread?.headRefName?.trim() || "";

  // Checks load as soon as a code-host PR is open, whatever tab is active. The
  // panel passes revision 0, so its loads ride on mount and the identity key.
  const prChecksEnabled =
    isPr &&
    (item.provider === "github" || item.provider === "gitlab" || item.provider === "azuredevops");
  const prChecksView = useGithubPrChecks({
    provider:
      item.provider === "gitlab" || item.provider === "azuredevops" ? item.provider : "github",
    cwd: item.projectPath || cwd,
    repo: item.repo,
    number: item.number,
    enabled: prChecksEnabled,
    open: isPr && item.state.trim().toLowerCase() === "open",
    poll: visible,
    revision,
  });
  // Checks that cannot be read here (no checkout, outdated Host) get no tab, never "No checks".
  const prChecksOverall =
    prChecksEnabled && !prChecksView.unavailable
      ? summarizePrChecks(
          {
            loading: prChecksView.loading,
            error: prChecksView.error,
            checks: prChecksView.checks?.checks ?? null,
          },
          t,
          formatNumber,
        )
      : null;
  if (tab === "checks" && prChecksView.unavailable) setTab("summary");

  const refreshPostedThread = async () => {
    setThreadRefreshing(true);
    try {
      if (pullRequest) {
        // Past the Host cache, so the stream and every other reader see the new comment too.
        const activity = await pullRequestRequest(pullRequest.cwd, "pullRequests.activity", {
          ref: pullRequest.ref,
          fresh: true,
        });
        queryClient.setQueryData(
          pullRequestKeys.part(pullRequest.cwd, "activity", pullRequest.ref),
          activity,
        );
        setPostRefreshError(null);
        return;
      }
      const next = linear
        ? await linearIssueThread(item.id ?? "", { force: true })
        : jira
          ? await jiraIssueThread(jiraKey, { force: true })
          : gitlabKind
            ? await gitlabWorkItemThread(item.repo, gitlabKind, item.number, { force: true })
            : azureDevOpsKind
              ? await azureDevOpsWorkItemThread(item.repo, azureDevOpsKind, item.number, {
                  force: true,
                })
              : githubKind
                ? await githubWorkItemThread(item.projectPath, item.repo, githubKind, item.number, {
                    force: true,
                  })
                : null;
      if (next) setThread(next);
      setPostRefreshError(null);
    } catch (err: unknown) {
      setPostRefreshError(pullRequest ? pullRequestErrorMessage(err, t) : errorText(err));
    } finally {
      setThreadRefreshing(false);
    }
  };

  const postComment = async (
    body: string,
    images?: import("../model/jiraCommentDocument").JiraCommentImage[],
  ) => {
    if (postingRef.current) throw new Error("Comment already in progress");
    postingRef.current = true;
    setPosting(true);
    setPostError(null);
    try {
      if (linear) {
        await linearIssueComment(item.id ?? "", body, { parentId: replyTo?.id });
      } else if (jira) {
        await jiraIssueComment({ id: item.id ?? "", key: jiraKey }, body, images);
      } else if (gitlabKind) {
        await gitlabWorkItemComment(item.repo, gitlabKind, item.number, body);
      } else if (azureDevOpsKind) {
        await azureDevOpsWorkItemComment(item.repo, azureDevOpsKind, item.number, body);
      } else if (pullRequest) {
        await pullRequestRequest(pullRequest.cwd, "pullRequests.comment", {
          ref: pullRequest.ref,
          body,
          ...(replyTo?.threadId ? { threadId: replyTo.threadId } : {}),
          confirm: PULL_REQUEST_CONFIRM.comment,
        });
      } else {
        if (!githubKind) throw new Error("Unknown inbox item");
        await githubWorkItemComment(item.projectPath, item.repo, githubKind, item.number, body, {
          inReplyTo: replyTo?.threadId,
        });
      }
      // Only a confirmed write clears the originating draft. A failed read-back
      // has its own retry and must never resubmit the provider mutation.
      setReplyTo(null);
      await refreshPostedThread();
    } catch (err: unknown) {
      setPostError(pullRequest ? pullRequestErrorMessage(err, t) : errorText(err));
      throw err;
    } finally {
      postingRef.current = false;
      setPosting(false);
    }
  };

  const githubWorkspace = item.provider === "github" && !panel;
  const identityRow = (
    <Text
      as="div"
      data-inbox-detail-identity
      data-inbox-detail-fixed-header={panel ? "" : undefined}
      {...surfaceAttributes(
        {
          frame: panel ? "pane" : undefined,
          edge: panel ? "bottom" : undefined,
        },
        `flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 ${panel ? "min-h-9 shrink-0 px-4 py-1" : ""} ${mode === "panel" ? "pe-10" : ""}`,
      )}
    >
      <InboxProviderMark provider={item.provider} className="icon-sm shrink-0" />
      <span className="shrink-0">
        {item.kind === "pr" ? (gitlab ? t("Merge request") : t("Pull request")) : t("Issue")}
      </span>
      <span className="shrink-0 tabular-nums">{inboxItemRef(item)}</span>
      {jira && jiraKey && onJiraStatusChange ? (
        <JiraStatusPicker
          issueKey={jiraKey}
          url={item.url}
          mark={statusMark}
          status={status}
          onChange={onJiraStatusChange}
        />
      ) : (
        <InboxStatusBadge mark={statusMark} label={status} attention={attentionLabel} />
      )}
      {source ? <span className="min-w-0 wrap-anywhere">{source}</span> : null}
      {panel ? (
        <Button
          variant="ghost"
          type="button"
          tooltip={externalActionLabel}
          tooltipWhen="overflow"
          aria-label={externalActionLabel}
          disabled={!externalUrl && !item.url}
          disabledReason={externalUrl || item.url ? undefined : t("No link available")}
          onClick={() => openUrlSafely(externalUrl || item.url)}
        >
          <ExternalLink className="icon-sm" strokeWidth={1.5} />
          <span className="@max-[420px]/linked:hidden">{externalActionLabel}</span>
        </Button>
      ) : null}
    </Text>
  );

  const relatedRow =
    !panel && relatedSessions.length > 0 ? (
      <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
        <Text
          size="caption"
          tone="secondary"
          className="me-0.5 inline-flex shrink-0 items-center gap-1"
        >
          <MessageMultiple className="icon-sm" strokeWidth={1.5} />
          {t("Related")} {relatedSessions.length === 1 ? t("thread") : t("threads")}
        </Text>
        {relatedSessions.map((session) => {
          const title = sessionDisplayTitle(session.title, session.harness);
          return (
            <Button
              variant="ghost"
              key={session.id}
              type="button"
              tooltip={title}
              tooltipWhen="overflow"
              onClick={() => void onOpenSession?.(session.id)}
              className="min-w-0 max-w-64"
            >
              <Text size="inherit" tone="inherit" truncate>
                {title}
              </Text>
              {session.archived ? (
                <Text size="inherit" tone="secondary" className="shrink-0">
                  {t("Archived")}
                </Text>
              ) : null}
            </Button>
          );
        })}
      </div>
    ) : null;
  const startErrorRow = startError ? (
    <InlineError details={startError}>{t("Could not start the session.")}</InlineError>
  ) : null;

  const codeContextControl = inboxShowsFullFileDiff(item) ? (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <SegmentedControl
        label={t("Diff context")}
        selectionRole="pressed"
        value={diffMode}
        onValueChange={(next) => setDiffMode(next === "full" ? "full" : "hunks")}
        options={[
          { value: "hunks", label: t("Hunks") },
          { value: "full", label: t("Full file") },
        ]}
      />
      {baseRef && headRef ? (
        <Text size="caption" tone="secondary" className="inline-flex min-w-0 items-center gap-1">
          <GitCompare className="icon-xs shrink-0" aria-hidden="true" />
          <span className="wrap-anywhere">
            {baseRef} ← {headRef}
          </span>
          <CopyBranchNameButton branch={headRef} />
        </Text>
      ) : null}
    </div>
  ) : undefined;
  const codeBody =
    diffLoading && !prDiff ? (
      <InboxCodeSkeleton label={t("Loading diff…")} />
    ) : diffError && !prDiff ? (
      <ErrorNotice title={t("Could not load the code changes.")} detail={diffError} />
    ) : prDiff ? (
      <>
        {diffError ? (
          <ErrorNotice title={t("Could not load the code changes.")} detail={diffError} />
        ) : null}
        <InboxPrDiff
          key={inboxItemKey(item)}
          diff={prDiff}
          fullFile={fullFile}
          focusPath={diffFocusPath}
          contextControl={codeContextControl}
        />
      </>
    ) : (
      <EmptyState size="inline" kind="empty" description={t("No file changes")} />
    );

  const checksBody = (
    <InboxPrChecks
      view={prChecksView}
      onRefresh={prChecksView.refresh}
      cwd={item.projectPath || cwd}
      repo={item.repo}
      number={item.number}
      actions={
        pullRequest && hostDetail ? (
          <PrChecksActions cwd={pullRequest.cwd} detail={hostDetail} />
        ) : undefined
      }
      repair={
        onRepairChecks && prChecksEnabled && item.projectPath
          ? {
              number: item.number,
              provider: prChecksView.provider,
              instance: prChecksView.checks?.instance,
              url: item.url,
              onOpenSession,
              sessions: (repairSessions ?? []).filter(
                (session) =>
                  !session.archived &&
                  !session.orchestrationLeadId &&
                  sameProjectPath(session.cwd, item.projectPath),
              ),
              onStart: (request, sessionId) => onRepairChecks(item, request, sessionId),
            }
          : undefined
      }
    />
  );

  const refreshNotice = error ? (
    <ErrorNotice
      title={t("Could not refresh this item.")}
      detail={error}
      retry={{ onRetry: () => void retry(), pending: retrying }}
    />
  ) : null;
  const replyMode = linear ? "parent" : jira || gitlab || azuredevops ? undefined : "thread";
  const onReply = (next: InboxReplyTarget) => {
    if (!posting) setReplyTo(next);
  };
  const commentTail = (
    <>
      {postRefreshError ? (
        <ErrorNotice
          tone="warning"
          message={t("Comment sent. Could not refresh the conversation.")}
          detail={postRefreshError}
          action={{
            label: t("Retry refresh"),
            pending: threadRefreshing,
            onClick: () => void refreshPostedThread(),
          }}
        />
      ) : null}
      <InboxCommentForm
        draftKey={`${commentScope}:${replyTo?.threadId || replyTo?.id || "comment"}`}
        target={providerLabel(item.provider)}
        replyTo={replyTo}
        posting={posting}
        error={postError}
        onCancelReply={() => {
          setReplyTo(null);
          setPostError(null);
        }}
        onSubmit={postComment}
      />
    </>
  );
  const selectTab = (next: typeof tab) => {
    if (next === "code") setDiffFocusPath(undefined);
    setTab(next);
  };

  if (pullRequest) {
    const counts = thread ? inboxThreadCounts(thread) : null;
    return (
      <Tabs id={tabsId} value={tab} onValueChange={selectTab} panels="shared">
        <div className="flex h-full min-h-0 min-w-0 flex-col">
          <div
            data-inbox-detail-header
            {...surfaceAttributes({ frame: "pane", edge: "bottom" }, "shrink-0")}
          >
            <div
              className={`flex w-full min-w-0 flex-col gap-2 px-4 pt-3 ${panel ? "" : "mx-auto max-w-3xl"}`}
            >
              <PrHeader
                pullRequest={pullRequest.ref}
                url={externalUrl || item.url}
                title={hostDetail?.title || item.title}
                detail={hostDetail}
                reserveEnd={mode === "panel"}
                actions={
                  sessionId || onDiscuss || hostDetail ? (
                    <>
                      <PrWatchButton
                        cwd={cwd}
                        sessionId={sessionId}
                        pullRequest={pullRequest.ref}
                        open={hostDetail?.state === "open"}
                      />
                      {onDiscuss ? (
                        <Button variant="secondary" type="button" onClick={onDiscuss}>
                          <MessageSquare className="icon-sm" strokeWidth={1.5} /> {t("Ask")}
                        </Button>
                      ) : null}
                      {hostDetail ? (
                        <PrReviewSubmit cwd={pullRequest.cwd} detail={hostDetail} />
                      ) : null}
                    </>
                  ) : null
                }
                merge={
                  hostDetail ? (
                    <PrMergeControl
                      cwd={pullRequest.cwd}
                      detail={hostDetail}
                      onResolveConflicts={onDiscuss}
                      onDetail={(next) =>
                        onItemChange?.({
                          ...item,
                          title: next.title,
                          state: next.state,
                          draft: next.isDraft,
                          updatedAt: next.updatedAt,
                        })
                      }
                    />
                  ) : null
                }
              >
                {relatedRow}
                {startErrorRow}
              </PrHeader>
              <div className="flex h-9 min-w-0 items-center gap-2">
                <TabList label={t("Pull request sections")} className="min-w-0">
                  <Tab value="summary">{t("Summary")}</Tab>
                  {guideTab ? <Tab value="guide">{t("Guide")}</Tab> : null}
                  <Tab value="timeline">{t("Timeline")}</Tab>
                  <Tab value="code">{t("Code")}</Tab>
                </TabList>
                {hostDetail ? (
                  <PrChecksPill
                    checks={hostDetail.checks}
                    cancelled={
                      hostDetail.checkRuns.filter((check) => check.status === "cancelled").length
                    }
                    onSelect={() => {
                      selectTab("summary");
                      setRevealChecks((count) => count + 1);
                    }}
                  />
                ) : null}
              </div>
            </div>
          </div>
          <TabPanel
            ref={detailLock}
            data-inbox-detail-scroll=""
            // relative: absolutely positioned children (sr-only text) stay inside the scroller.
            className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none"
          >
            <div
              className={`flex w-full min-w-0 flex-col gap-4 px-4 py-4 ${tab === "code" ? "" : "mx-auto max-w-3xl"}`}
            >
              {tab === "code" ? (
                <PrCodeTab
                  cwd={pullRequest.cwd}
                  pullRequest={pullRequest.ref}
                  detail={hostDetail}
                  fullContext={fullFile}
                  renderDiff={(code) => (
                    <InboxHostPrDiff
                      key={inboxItemKey(item)}
                      diff={code.diff}
                      fullFile={fullFile}
                      focusPath={diffFocusPath}
                      contextControl={codeContextControl}
                      fileAccessory={code.fileAccessory}
                      lineComments={code.lineComments}
                    />
                  )}
                />
              ) : tab === "guide" ? (
                <PrGuideTab
                  cwd={pullRequest.cwd}
                  pullRequest={pullRequest.ref}
                  headSha={hostDetail?.headSha}
                />
              ) : tab === "timeline" ? (
                <PrTimelineTab
                  counts={counts}
                  order={timelineOrder}
                  onOrderChange={setTimelineOrder}
                >
                  <InboxComments
                    thread={thread}
                    loading={threadLoading}
                    error={threadError}
                    cwd={markdownCwd}
                    provider={item.provider}
                    replyMode={replyMode}
                    onReply={(next) => {
                      onReply(next);
                      selectTab("summary");
                    }}
                    header={false}
                    order={timelineOrder}
                  />
                </PrTimelineTab>
              ) : loading && !details ? (
                <InboxDetailSkeleton header={false} />
              ) : error && !details ? (
                <ErrorNotice
                  title={t("Could not load this item.")}
                  detail={error}
                  retry={{ onRetry: () => void retry(), pending: retrying }}
                />
              ) : (
                <PrSummaryTab
                  cwd={pullRequest.cwd}
                  detail={hostDetail}
                  notice={refreshNotice}
                  revealChecks={revealChecks}
                  description={
                    <InboxDescriptionSummary
                      body={details?.body ?? ""}
                      cwd={markdownCwd}
                      remoteMediaBaseUrl={item.url}
                    />
                  }
                  checks={checksBody}
                  commentCount={
                    thread ? inboxThreadCounts(conversationOnly(thread)).comments : null
                  }
                  comments={
                    <>
                      <InboxComments
                        thread={thread ? conversationOnly(thread) : null}
                        loading={threadLoading}
                        error={threadError}
                        cwd={markdownCwd}
                        provider={item.provider}
                        replyMode={replyMode}
                        onReply={onReply}
                        header={false}
                      />
                      {commentTail}
                    </>
                  }
                />
              )}
            </div>
          </TabPanel>
        </div>
      </Tabs>
    );
  }

  return (
    <Tabs id={tabsId} value={tab} onValueChange={selectTab} panels="shared">
      <div className="flex h-full min-h-0 min-w-0 flex-col">
        {panel ? identityRow : null}
        <div
          ref={panel ? detailLock : undefined}
          data-inbox-detail-scroll={panel ? "" : undefined}
          className={
            panel ? "relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none" : "contents"
          }
        >
          <div
            data-inbox-detail-header
            {...surfaceAttributes(
              { frame: "pane", edge: "bottom" },
              `relative ${panel ? "" : "shrink-0"}`,
            )}
          >
            <div
              className={`flex w-full min-w-0 flex-col gap-2 px-4 pt-3 ${isPr ? "" : "pb-3"} ${githubWorkspace ? "mx-auto max-w-3xl" : ""}`}
            >
              <header className={`flex flex-col ${panel ? "gap-2" : "gap-2.5"}`}>
                {githubWorkspace ? identityRow : null}
                <Heading size="page" lines={3} className="break-words">
                  {item.title}
                </Heading>
                {/* Identity and people share one wrapping line instead of two stacked rows. */}
                <div
                  className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
                  data-inbox-detail-meta
                >
                  {panel || githubWorkspace ? null : identityRow}
                  <Text
                    as="div"
                    size="caption"
                    tone="secondary"
                    className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
                  >
                    {authorName ? (
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <Text size="inherit" tone="muted">
                          {jira ? t("Reporter") : t("Author")}
                        </Text>
                        <InboxPerson
                          name={authorName}
                          avatarUrl={inboxPersonAvatarUrl(
                            item.provider,
                            authorName,
                            details?.authorAvatarUrl,
                          )}
                          size="sm"
                        />
                      </span>
                    ) : null}
                    {showAssignment ? (
                      <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                        <Text size="inherit" tone="muted">
                          {t("Assignee")}
                        </Text>
                        {extraAssignees.length > 0 ? (
                          <span className="flex min-w-0 flex-wrap items-center gap-2">
                            {extraAssignees.map((person) => (
                              <InboxPerson
                                key={person.login}
                                name={person.login}
                                avatarUrl={inboxPersonAvatarUrl(
                                  item.provider,
                                  person.login,
                                  person.avatarUrl,
                                )}
                                size="sm"
                              />
                            ))}
                          </span>
                        ) : (
                          <span>{t("Unassigned")}</span>
                        )}
                      </span>
                    ) : null}
                    {hasInboxRelativeTime(item.updatedAt) ? (
                      <>
                        {githubWorkspace ? null : <span aria-hidden>·</span>}
                        <span>
                          {t("Updated ")}
                          <InboxRelativeTime at={item.updatedAt} />
                        </span>
                      </>
                    ) : null}
                    {baseRef && headRef ? (
                      <>
                        {githubWorkspace ? null : <span aria-hidden>·</span>}
                        <span className="inline-flex min-w-0 items-center gap-1">
                          <GitCompare className="icon-xs shrink-0" strokeWidth={1.5} />
                          <span className="min-w-0 wrap-anywhere">
                            {baseRef} ← {headRef}
                          </span>
                          <CopyBranchNameButton branch={headRef} />
                        </span>
                      </>
                    ) : null}
                    {reviewLabel ? (
                      <Badge
                        tone={
                          reviewDecision.toUpperCase() === "APPROVED"
                            ? "success"
                            : reviewDecision.toUpperCase() === "CHANGES_REQUESTED"
                              ? "danger"
                              : reviewDecision.toUpperCase() === "REVIEW_REQUIRED"
                                ? "warning"
                                : "neutral"
                        }
                      >
                        {reviewLabel}
                      </Badge>
                    ) : null}
                    {githubWorkspace ? null : (
                      <BadgeList
                        label={t("Labels")}
                        rows={1}
                        items={inboxLabelItems(item.labels)}
                        className="min-w-0 max-w-full"
                      />
                    )}
                  </Text>
                </div>
                {githubWorkspace ? (
                  <BadgeList label={t("Labels")} rows={2} items={inboxLabelItems(item.labels)} />
                ) : null}
                {relatedRow}
                <div
                  className="flex min-w-0 flex-wrap items-center gap-2 pt-0.5"
                  data-inbox-detail-actions
                >
                  <div
                    role="group"
                    aria-label={t("Agent actions")}
                    data-inbox-actions="agent"
                    className="flex min-w-0 flex-wrap items-center gap-2"
                  >
                    {onStart && item.kind !== "pr" ? (
                      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                        <Button
                          variant="primary"
                          size="md"
                          type="button"
                          loading={starting}
                          loadingLabel={t("Sending…")}
                          disabled={
                            starting ||
                            (chooseStartProject &&
                              (projects.length === 0 || !startProject || loading || !!error))
                          }
                          disabledReason={
                            starting || !chooseStartProject
                              ? undefined
                              : projects.length === 0 || !startProject
                                ? t("Choose a project first.")
                                : loading
                                  ? t("Loading…")
                                  : error
                                    ? t("Could not load this item.")
                                    : undefined
                          }
                          onClick={() => {
                            if (starting) return;
                            setStarting(true);
                            setStartError(null);
                            const next = chooseStartProject
                              ? { ...item, projectPath: startProject }
                              : item;
                            void Promise.resolve(onStart(next, tracker ? details?.body : undefined))
                              .catch((err: unknown) => {
                                setStartError(errorText(err));
                              })
                              .finally(() => setStarting(false));
                          }}
                        >
                          {t("Send to agent")}
                        </Button>
                        {chooseStartProject ? (
                          <div className="min-w-0 max-w-full">
                            <InboxProjectPicker
                              projects={projects}
                              value={startProject}
                              onChange={setStartProject}
                            />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {onDiscuss ? (
                      <Button variant="secondary" size="md" type="button" onClick={onDiscuss}>
                        <MessageSquare className="icon-sm" strokeWidth={1.5} /> {t("Ask")}
                      </Button>
                    ) : null}
                  </div>
                  <div
                    role="group"
                    aria-label={t("Provider actions")}
                    data-inbox-actions="public"
                    className="ms-auto flex min-w-0 flex-wrap items-center gap-2"
                  >
                    {panel ? null : (
                      <Button
                        variant="secondary"
                        size="md"
                        type="button"
                        disabled={!item.url}
                        disabledReason={item.url ? undefined : t("No link available")}
                        onClick={() => openUrlSafely(item.url)}
                      >
                        <ExternalLink className="icon-sm" strokeWidth={1.5} />
                        {externalActionLabel}
                      </Button>
                    )}
                  </div>
                </div>
                {startErrorRow}
              </header>
              {isPr ? (
                <div className="flex h-9 items-center">
                  <TabList
                    label={gitlab ? t("Merge request sections") : t("Pull request sections")}
                  >
                    <Tab value="summary">{t("Summary")}</Tab>
                    <Tab
                      value="code"
                      count={panel ? prDiff?.files.length : undefined}
                      countLabel={
                        panel && prDiff
                          ? prDiff.files.length === 1
                            ? t("{p0} changed file", { p0: prDiff.files.length })
                            : t("{p0} changed files", { p0: prDiff.files.length })
                          : undefined
                      }
                      onClick={() => {
                        // Choosing Code again also clears a file focused from the summary.
                        if (tab === "code") setDiffFocusPath(undefined);
                      }}
                    >
                      {t("Code")}
                    </Tab>
                    {prChecksOverall ? <PrChecksTab overall={prChecksOverall} /> : null}
                  </TabList>
                </div>
              ) : null}
            </div>
          </div>
          <DetailBody
            tabbed={isPr}
            ref={panel ? undefined : detailLock}
            data-inbox-detail-scroll={panel ? undefined : ""}
            className={
              panel ? "min-w-0" : "relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none"
            }
          >
            <div
              className={`flex w-full min-w-0 flex-col gap-4 px-4 py-4 ${tab === "code" ? "" : tab === "checks" ? "mx-auto max-w-5xl" : "mx-auto max-w-3xl"}`}
            >
              {isPr && tab === "code" ? (
                codeBody
              ) : isPr && tab === "checks" ? (
                checksBody
              ) : loading && !details ? (
                <InboxDetailSkeleton header={false} />
              ) : error && !details ? (
                <ErrorNotice
                  title={t("Could not load this item.")}
                  detail={error}
                  retry={{ onRetry: () => void retry(), pending: retrying }}
                />
              ) : (
                <>
                  {refreshNotice}
                  {panel ? (
                    <InboxDescriptionSummary
                      body={details?.body ?? ""}
                      cwd={markdownCwd}
                      remoteMediaBaseUrl={item.url}
                    />
                  ) : details?.body.trim() ? (
                    <SurfaceSelection cwd={markdownCwd} contentVersion={details.body}>
                      <AgentMarkdown
                        text={details.body}
                        cwd={markdownCwd}
                        allowRemoteMedia
                        remoteMediaBaseUrl={item.url}
                      />
                    </SurfaceSelection>
                  ) : (
                    <EmptyState size="inline" kind="empty" description={t("No description")} />
                  )}
                  {panel && isPr ? (
                    <InboxPrChangesGlance
                      diff={prDiff}
                      loading={diffLoading}
                      error={diffError}
                      onOpenFile={(path) => {
                        setDiffFocusPath(path);
                        setTab("code");
                      }}
                    />
                  ) : null}
                  <InboxComments
                    thread={thread}
                    loading={threadLoading}
                    error={threadError}
                    cwd={markdownCwd}
                    provider={item.provider}
                    replyMode={replyMode}
                    onReply={onReply}
                  />
                  {commentTail}
                </>
              )}
            </div>
          </DetailBody>
        </div>
      </div>
    </Tabs>
  );
}

/**
 * Copies the head branch name. One write at a time; the outcome belongs to the
 * branch it was requested for, so a write that settles after the branch changed
 * is ignored. A failure stays visible next to the control until it is retried.
 */
export function CopyBranchNameButton({ branch }: { branch: string }) {
  return (
    <CopyButton
      iconOnly
      type="button"
      className="shrink-0"
      label={t("Copy branch name")}
      resetKeys={[branch]}
      onCopy={async () => {
        await copyText(branch);
        playCue("copy");
      }}
    />
  );
}
