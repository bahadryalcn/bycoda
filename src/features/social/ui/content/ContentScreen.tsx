import { redactDiagnosticText } from "@bycoda/account-contracts";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { useRef, useState } from "react";
import { useMinuteNow } from "../../../../shared/hooks/useMinuteNow";
import { formatDate, t } from "../../../../shared/i18n";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { CollectionFooter } from "../../../../shared/ui/ContinuousList";
import { ArrowLeft, ChevronLeft, ChevronRight, Plus } from "../../../../shared/ui/icons";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { Text } from "../../../../shared/ui/Text";
import { useSocialMediaEditor } from "../../hooks/useSocialMediaEditor";
import { accountName } from "../../model/socialAttention";
import type { SocialCampaign, SocialJob } from "../../model/social";
import { localDateTimeInput } from "../../model/socialProgramForm";
import { socialQueryScope } from "../../model/socialQuery";
import { DisabledReason, gateProps, type ActionGate } from "../common/DisabledReason";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import type { SocialPostsTarget, SocialScreenProps } from "../shell/screens";
import { AccountFilter } from "./AccountFilter";
import {
  calendarEntries,
  dayKey,
  entriesForAccount,
  fixedTime,
  monthCells,
  plannedEntries,
  sameTimeOnDay,
  shiftMonth,
  shiftWeek,
  startOfDay,
  visibleRange,
  weekDays,
  type CalendarEntry,
  type CalendarView,
} from "./calendarModel";
import { ChangeTimeDialog } from "./ChangeTimeDialog";
import { ContentCalendar } from "./ContentCalendar";
import {
  DEFAULT_REPEAT,
  draftFromCampaign,
  emptyDraft,
  repeats,
  type ContentDraft,
} from "./contentDraft";
import { duplicateDraft } from "./contentDuplicate";
import { newPostDraft } from "./contentDefaults";
import { ContentEditor, type EditorOutcome } from "./ContentEditor";
import { postHasLockingJob } from "./contentGate";
import { ContentList, type ContentListStatus } from "./ContentList";
import { ContentProgramReview } from "./ContentProgramReview";
import { OfflineRiskNotice } from "./OfflineRiskNotice";
import { CampaignApproval, isHeldPost } from "./CampaignApproval";
import { PostInspector } from "./PostInspector";
import { campaignMove, entryMove, fixedTimeReason, type MoveSubject } from "./postMoves";
import { PostsActions } from "../posts/PostsActions";
import { useContentData } from "./useContentData";
import { useContentDraft } from "./useContentDraft";
import { moveTimeLabel, usePostMoves } from "./usePostMoves";
import "./content.css";

const OUTCOME_TEXT: Record<EditorOutcome, () => string> = {
  published: () => t("Posts are being published. Follow the results in this calendar."),
  scheduled: () => t("Posts scheduled. Follow the results in this calendar."),
  draft: () => t("Draft saved."),
  program: () => t("Repeating post saved as paused. Review it before it starts."),
  repeating: () => t("Repeating post turned on."),
};

type ContentView = {
  view: CalendarView;
  anchor: number;
  accountFilter: string;
  statusFilter: ContentListStatus;
};

/** An open "Change time" dialog. `at` is absent when the owner has to choose another time. */
type TimeRequest = {
  scope: string;
  name: string;
  subject: MoveSubject;
  at?: number;
  reason?: string;
  proposedAt?: number;
  /** The calendar chip that moves; absent for the inspected post. */
  chipId?: string;
};

type ContentTarget = Pick<
  SocialPostsTarget,
  "campaignId" | "review" | "at" | "openNew" | "repeat" | "accountId" | "draft"
> & {
  view?: SocialPostsTarget["calendar"];
};

function parseContentTarget(target: unknown): ContentTarget | undefined {
  if (!target || typeof target !== "object") return undefined;
  const candidate = target as Record<string, unknown>;
  const campaignId = typeof candidate.campaignId === "string" ? candidate.campaignId : undefined;
  const openNew = candidate.openNew === true ? true : undefined;
  const repeat = candidate.repeat === true ? true : undefined;
  const view =
    candidate.calendar === "week" || candidate.calendar === "month" || candidate.calendar === "list"
      ? candidate.calendar
      : undefined;
  const accountId = typeof candidate.accountId === "string" ? candidate.accountId : undefined;
  const at = typeof candidate.at === "number" ? candidate.at : undefined;
  const draft = candidate.draft as ContentDraft | undefined;
  return {
    campaignId,
    review: candidate.review === true ? true : undefined,
    at,
    openNew,
    repeat,
    view,
    accountId,
    draft,
  };
}

function mergeJobs(primary: SocialJob[], secondary: SocialJob[]): SocialJob[] {
  if (!secondary.length) return primary;
  if (!primary.length) return secondary;
  const seen = new Map<string, SocialJob>();
  for (const job of primary) seen.set(job.id, job);
  for (const job of secondary) if (!seen.has(job.id)) seen.set(job.id, job);
  return [...seen.values()];
}

/** Content: calendar, list, post inspector and one editor for new and saved posts. */
export function ContentScreen({
  client,
  projectId,
  projects,
  shellState,
  active,
  target,
  onNavigate,
  openChat,
  turnOnSending,
}: SocialScreenProps) {
  const confirmation = useConfirm();
  const reviewScope = JSON.stringify([...socialQueryScope(client), projectId ?? ""]);
  const [programReview, setProgramReview] = useState<{
    scope: string;
    id: string;
    occurrenceId?: string;
  }>();
  const reviewId = programReview?.scope === reviewScope ? programReview.id : undefined;
  // The campaign is kept as opened, so a move out of the loaded days does not blank the inspector.
  const [inspected, setInspected] = useState<{
    scope: string;
    id: string;
    campaign?: SocialCampaign;
    review?: boolean;
    sourceId?: string;
  }>();
  const restorePost = useRef<string | undefined>(undefined);
  const inspectedId = inspected?.scope === reviewScope ? inspected.id : undefined;
  const [timeRequest, setTimeRequest] = useState<TimeRequest>();
  const [pickedProject, setPickedProject] = useState<{ scope: string; id: string }>();
  const [seenTarget, setSeenTarget] = useState<unknown>();
  // A new post opened before the accounts were read gets its defaults once they are.
  const [awaitsDefaults, setAwaitsDefaults] = useState<ContentDraft>();
  const editor = useSocialMediaEditor(client);
  const [initialView] = useState<ContentView>(() => ({
    view: "week",
    anchor: Date.now(),
    accountFilter: "",
    statusFilter: "all",
  }));
  const [views, setViews] = useState<Record<string, ContentView>>({});
  const {
    view,
    anchor,
    accountFilter: selectedAccount,
    statusFilter,
  } = views[reviewScope] ?? initialView;
  const updateView = (patch: Partial<ContentView>) =>
    setViews((current) => ({
      ...current,
      [reviewScope]: { ...(current[reviewScope] ?? initialView), ...patch },
    }));
  const workspace = useContentDraft(client, projectId);
  const { draft, setDraft, open, setOpen, notice, setNotice, dirty } = workspace;
  const hasProjects = Boolean(projects && projects.length > 0);
  const canCreatePost = Boolean(projectId) || hasProjects;

  const parsedTarget = parseContentTarget(target);
  /** The open editor would cover the reason; the unsaved post stays, with Resume and Discard. */
  const keepUnsaved = () => {
    setOpen(false);
    setNotice({
      tone: "warning",
      text: t("Finish the post you are writing first, or discard it."),
    });
  };
  if (target !== seenTarget) {
    setSeenTarget(target);
    if (parsedTarget) {
      updateView({
        ...(parsedTarget.view
          ? { view: parsedTarget.view }
          : parsedTarget.at !== undefined
            ? { view: "week" as const }
            : {}),
        ...(parsedTarget.at !== undefined ? { anchor: parsedTarget.at } : {}),
        ...(parsedTarget.accountId !== undefined || parsedTarget.campaignId
          ? { accountFilter: parsedTarget.accountId ?? "" }
          : {}),
      });
    }
    if (parsedTarget?.campaignId) {
      setInspected({
        scope: reviewScope,
        id: parsedTarget.campaignId,
        review: parsedTarget.review,
      });
    } else if (parsedTarget) {
      setInspected(undefined);
    }
    if (parsedTarget?.openNew) {
      if (canCreatePost) {
        if (dirty && parsedTarget.repeat && !repeats(draft)) keepUnsaved();
        else {
          setNotice(undefined);
          if (!dirty) {
            const started: ContentDraft = parsedTarget.repeat
              ? { ...emptyDraft(), repeat: { ...DEFAULT_REPEAT, every: "week" } }
              : emptyDraft();
            workspace.loadDraft(started);
            setAwaitsDefaults(started);
          }
          setOpen(true);
        }
      } else {
        setNotice({ tone: "warning", text: t("Choose a project first.") });
      }
    }
    if (parsedTarget?.draft) {
      if (dirty) keepUnsaved();
      else {
        setNotice(undefined);
        setAwaitsDefaults(undefined);
        workspace.loadDraft(parsedTarget.draft);
        setOpen(true);
      }
    }
  }

  const isCalendarView = view === "week" || view === "month";
  const now = useMinuteNow();
  const today = startOfDay(now);
  // The calendar asks the Host for the posts scheduled in the days it shows, not for the newest pages.
  const data = useContentData(
    client,
    projectId,
    active,
    isCalendarView ? visibleRange(view, anchor) : undefined,
    // Whole days that hold the next 7 x 24 hours, so the query changes once a day.
    isCalendarView ? { from: today, to: startOfDay(today + 8.5 * 86_400_000) } : undefined,
  );
  const moves = usePostMoves(client, reviewScope, data.refetch);
  const snapshot = data.snapshot;
  const validPickedProject =
    pickedProject?.scope === reviewScope &&
    projects?.some((project) => project.id === pickedProject.id)
      ? pickedProject.id
      : undefined;
  const newPostProject = projectId ?? validPickedProject ?? projects?.[0]?.id;
  // A target taken in this pass may replace the waiting post, so the defaults wait for the next one.
  if (awaitsDefaults && snapshot && target === seenTarget) {
    setAwaitsDefaults(undefined);
    if (open && !dirty && !draft.campaignId)
      workspace.loadDraft(newPostDraft(snapshot, newPostProject, awaitsDefaults));
  }
  const listedAccounts = snapshot?.accounts;
  const accounts = listedAccounts ?? [];
  const accountFilter = accounts.some((account) => account.id === selectedAccount)
    ? selectedAccount
    : "";
  const allCampaigns = [...(snapshot?.campaigns ?? []), ...data.scheduledCampaigns];
  const allJobs = mergeJobs(snapshot?.jobs ?? [], data.scheduledJobs);
  const isLocked = (campaignId: string) =>
    postHasLockingJob(
      campaignId,
      allJobs,
      snapshot?.campaignStates?.[campaignId],
      snapshot?.campaignLocks?.[campaignId],
    );
  const entries = entriesForAccount(
    [
      ...calendarEntries(
        accountFilter
          ? data.scheduledJobs.filter((job) => job.accountId === accountFilter)
          : data.scheduledJobs,
        accounts,
        allCampaigns,
        now,
      ),
      ...plannedEntries(
        accountFilter
          ? data.plannedDrafts.map((post) => ({
              ...post,
              variants: post.variants.filter((v) => v.accountId === accountFilter),
            }))
          : data.plannedDrafts,
        data.plannedOccurrences,
        allJobs,
        accounts,
      ),
    ],
    accountFilter,
  )
    .map((entry): CalendarEntry => {
      // Moving a draft saves the post again, which the Host refuses once one account has a job.
      if (entry.kind === "draft" && isLocked(entry.campaignId)) return { ...entry, fixed: "sent" };
      const at = moves.times[entry.id];
      return at === undefined ? entry : { ...entry, at, pending: true };
    })
    .sort((a, b) => a.at - b.at);
  const findCampaign = (campaignId: string) =>
    snapshot?.campaigns.find((item) => item.id === campaignId) ??
    data.scheduledCampaigns.find((item) => item.id === campaignId) ??
    data.plannedDrafts.find((item) => item.id === campaignId);
  const projectNameMap = projects?.length
    ? new Map(projects.map((project) => [project.id, project.name]))
    : undefined;

  const newGate: ActionGate = !canCreatePost
    ? { disabled: true, disabledReason: t("Choose a project first.") }
    : !snapshot
      ? { disabled: true, disabledReason: t("Loading accounts…") }
      : { disabled: false };
  const lockedReason =
    draft.campaignId && isLocked(draft.campaignId)
      ? t("This post was already scheduled or sent, so it can't be edited here.")
      : undefined;

  const openNew = (day?: number) => {
    if (!canCreatePost) {
      setNotice({ tone: "warning", text: t("Choose a project first.") });
      return;
    }
    let scheduledAt = "";
    if (day !== undefined) {
      const now = Date.now();
      const preferred = new Date(`${dayKey(day)}T09:00`).getTime();
      const nextMinute = (Math.floor(now / 60_000) + 1) * 60_000;
      const start = Math.max(preferred, nextMinute);
      if (dayKey(start) !== dayKey(day)) return;
      scheduledAt = localDateTimeInput(start);
    }
    setNotice(undefined);
    moves.dismiss();
    if (!dirty) {
      workspace.loadDraft(
        newPostDraft(
          snapshot,
          newPostProject,
          day === undefined ? emptyDraft() : { ...emptyDraft(), when: "later", scheduledAt },
        ),
      );
    }
    setOpen(true);
  };
  const openDraft = (next: ContentDraft) => {
    if (dirty) {
      setNotice({
        tone: "warning",
        text: t("Finish the post you are writing first, or discard it."),
      });
      return false;
    }
    setNotice(undefined);
    moves.dismiss();
    workspace.loadDraft(next);
    setOpen(true);
    return true;
  };
  const openCampaign = (campaign: SocialCampaign) => {
    openDraft(draftFromCampaign(campaign, accounts));
  };
  const duplicate = (campaign: SocialCampaign) => {
    const original = campaign.projectIds[0];
    if (openDraft(duplicateDraft(campaign, accounts)) && original)
      setPickedProject({ scope: reviewScope, id: original });
  };
  const duplicateById = (campaignId: string) => {
    const campaign = findCampaign(campaignId);
    if (campaign) duplicate(campaign);
  };
  /** Whether the move may start; says why when it may not. */
  const canMove = (subject: MoveSubject | undefined): subject is MoveSubject => {
    if (!subject) {
      setNotice({
        tone: "warning",
        text: t("This post is not in the loaded posts for this view."),
      });
      return false;
    }
    // Another unsaved post does not matter, but saving this one later would undo the move.
    if (subject.kind !== "occurrence" && dirty && draft.campaignId === subject.campaign.id) {
      setNotice({
        tone: "warning",
        text: t("Finish the post you are writing first, or discard it."),
      });
      return false;
    }
    setNotice(undefined);
    return true;
  };
  const chipMove = (entry: CalendarEntry) =>
    entryMove(
      entry,
      entry.kind === "occurrence" ? undefined : findCampaign(entry.campaignId),
      allJobs,
    );
  const changeEntryTime = (entry: CalendarEntry) => {
    const subject = chipMove(entry);
    if (!canMove(subject)) return;
    setTimeRequest({
      scope: reviewScope,
      name: entry.title ?? entry.text,
      subject,
      at: entry.at,
      chipId: entry.id,
    });
  };
  const moveToDay = (entry: CalendarEntry, day: number) => {
    const subject = chipMove(entry);
    if (!canMove(subject)) return;
    const at = sameTimeOnDay(entry.at, day);
    if (at > wallClockNow() && !(entry.kind === "occurrence" && entry.accountIds.length > 1)) {
      moves.move(subject, at, { chipId: entry.id });
      return;
    }
    setTimeRequest({
      scope: reviewScope,
      name: entry.title ?? entry.text,
      subject,
      at: entry.at,
      reason:
        at <= wallClockNow()
          ? t("{p0} has already passed. Choose another time.", { p0: moveTimeLabel(at) })
          : undefined,
      proposedAt: at > wallClockNow() ? at : undefined,
      chipId: entry.id,
    });
  };
  const openInspector = (campaignId: string, sourceId = campaignId) => {
    moves.dismiss();
    setInspected({
      scope: reviewScope,
      id: campaignId,
      sourceId,
      review: allJobs.some((job) => isHeldPost(job, campaignId)) || undefined,
      campaign: findCampaign(campaignId),
    });
  };
  const openEntry = (entry: CalendarEntry) => {
    if (entry.kind === "occurrence")
      setProgramReview({
        scope: reviewScope,
        id: entry.programId,
        occurrenceId: entry.occurrenceId,
      });
    else openInspector(entry.campaignId, entry.id);
  };
  const closeInspector = () => {
    restorePost.current = inspected?.sourceId ?? inspectedId;
    setInspected(undefined);
  };
  const discard = async () => {
    const confirmed = await confirmation.confirm({
      title: t("Discard draft?"),
      message: t("Your unsaved post will be removed."),
      confirmLabel: t("Discard draft"),
      danger: true,
    });
    if (confirmed) {
      workspace.loadDraft(emptyDraft());
      setNotice(undefined);
    }
  };
  const close = () => {
    setOpen(false);
    if (!dirty) workspace.loadDraft(emptyDraft());
  };
  // The Host saved the post before a later publish step could fail: later saves revise it, not copy it.
  const saved = (identity: { campaignId: string; revision: number; projectIds: string[] }) =>
    setDraft((current) => ({
      ...current,
      campaignId: identity.campaignId,
      revision: identity.revision,
      projectIds: identity.projectIds,
    }));
  const done = (outcome: EditorOutcome, savedProgramId?: string) => {
    workspace.reset();
    if (savedProgramId) setProgramReview({ scope: reviewScope, id: savedProgramId });
    else if (outcome === "program") onNavigate("rules", { kind: "repeat" });
    setNotice({ tone: "success", text: OUTCOME_TEXT[outcome]() });
    void data.refetch();
  };

  const hasNoPosts =
    !!snapshot &&
    snapshot.campaigns.length === 0 &&
    !allJobs.some((job) => job.kind === "publish" && !job.followUp && job.campaignId) &&
    !data.plannedDrafts.length &&
    !data.plannedOccurrences.length;
  const loading =
    data.loading ||
    (hasNoPosts && (data.programsLoading || data.scheduledLoading || data.plannedLoading));
  const isEmpty =
    hasNoPosts &&
    data.programs.length === 0 &&
    !loading &&
    !data.programsError &&
    !data.plannedError &&
    !data.scheduledError &&
    !data.refreshError &&
    !data.hasMore;
  const disconnected = !accounts.some((a) => a.connected);
  const showViewSwitcher = !isEmpty && !data.error;
  const days = view === "week" ? weekDays(anchor) : monthCells(anchor);
  const calendarPlaceholder = isCalendarView ? (
    <ContentCalendar view={view} anchor={anchor} loading />
  ) : null;
  const shift = (step: number) =>
    updateView({ anchor: view === "week" ? shiftWeek(anchor, step) : shiftMonth(anchor, step) });
  const rangeLabel =
    view === "week"
      ? `${formatDate(days[0]!, { day: "numeric", month: "short" })} – ${formatDate(days[6]!, { day: "numeric", month: "short" })}`
      : formatDate(anchor, { month: "long", year: "numeric" });

  const collectionErrors = [
    {
      cause: data.refreshError,
      title: t("Could not refresh posts."),
      retry: data.retrySnapshot,
    },
    {
      cause: data.programsError,
      title: t("Could not load repeating posts."),
      retry: data.retryPrograms,
    },
    {
      cause: isCalendarView ? data.scheduledError : undefined,
      title: t("Could not load scheduled posts."),
      retry: data.retryScheduled,
    },
    {
      cause: isCalendarView ? data.plannedError : undefined,
      title: t("Could not load drafts and repeating posts."),
      retry: data.retryPlanned,
    },
  ];

  const loadedCampaign = inspectedId ? findCampaign(inspectedId) : undefined;
  const inspectedCampaign = loadedCampaign ?? (inspectedId ? inspected?.campaign : undefined);
  const receipt =
    inspectedId && !inspectedCampaign
      ? allJobs.find(
          (job) =>
            job.campaignId === inspectedId &&
            job.kind === "publish" &&
            !job.followUp &&
            job.status === "succeeded" &&
            (!accountFilter || job.accountId === accountFilter) &&
            /^https?:\/\//i.test(job.url ?? ""),
        )?.url
      : undefined;
  const reviewing =
    inspectedId && (inspected?.review ?? allJobs.some((job) => isHeldPost(job, inspectedId)));
  const findingPost =
    !!inspectedId &&
    !reviewing &&
    !inspectedCampaign &&
    (data.scheduledLoading || data.plannedLoading);
  // Only a loaded post moves: the kept copy may have an old revision.
  const inspectedFixed =
    loadedCampaign &&
    fixedTime(
      allJobs.filter(
        (job) =>
          job.campaignId === loadedCampaign.id &&
          (!accountFilter || job.accountId === accountFilter),
      ),
    );
  const inspectedMove =
    loadedCampaign && !inspectedFixed
      ? campaignMove(loadedCampaign, allJobs, isLocked(loadedCampaign.id), accountFilter)
      : undefined;
  const changeInspectedTime = () => {
    if (!canMove(inspectedMove) || inspectedMove.kind === "occurrence") return;
    setTimeRequest({
      scope: reviewScope,
      name: inspectedMove.campaign.name,
      subject: inspectedMove,
      at: Math.min(...inspectedMove.targets.map((target) => target.at)),
    });
  };
  const showingInspector = Boolean(inspectedId) && !data.error && !loading;
  const showingCalendar = isCalendarView && !showingInspector && !!snapshot && !isEmpty;
  // A resumed draft keeps its own projects: its campaign may no longer be among the loaded posts.
  const editorProjectId =
    projectId ?? draft.projectIds?.[0] ?? validPickedProject ?? projects?.[0]?.id;

  const list = (
    <ContentList
      campaigns={snapshot?.campaigns ?? []}
      jobs={snapshot?.jobs ?? []}
      campaignStates={snapshot?.campaignStates}
      accounts={listedAccounts}
      projects={!projectId ? projectNameMap : undefined}
      accountFilter={accountFilter}
      statusFilter={statusFilter}
      onAccountFilter={(accountFilter) => {
        closeInspector();
        updateView({ accountFilter });
      }}
      onStatusFilter={(statusFilter) => {
        closeInspector();
        updateView({ statusFilter });
      }}
      onOpen={openInspector}
      selectedId={inspectedId}
      more={data.hasMore}
      unavailable={!!data.refreshError}
      onRepeats={
        data.programs.length
          ? () => onNavigate("rules", { kind: "repeat", accountId: accountFilter || undefined })
          : undefined
      }
      onEdit={(id) => {
        const campaign = findCampaign(id);
        if (campaign) openCampaign(campaign);
      }}
      onDuplicate={canCreatePost ? duplicateById : undefined}
    />
  );
  return (
    <section
      className="content-screen"
      tabIndex={-1}
      ref={(section) => {
        if (
          !section ||
          showingInspector ||
          !restorePost.current ||
          loading ||
          data.scheduledLoading ||
          data.plannedLoading
        )
          return;
        const source = [...section.querySelectorAll<HTMLButtonElement>("[data-post-id]")].find(
          (button) => button.dataset.postId === restorePost.current,
        );
        restorePost.current = undefined;
        (
          source ??
          section.querySelector<HTMLElement>(
            ".content-range-label, .content-list-filters button",
          ) ??
          section
        ).focus();
      }}
    >
      {!showingInspector && showViewSwitcher ? (
        <PostsActions>
          <SegmentedControl
            label={t("View")}
            selectionRole="radio"
            value={view}
            options={[
              { value: "week", label: t("Week") },
              { value: "month", label: t("Month") },
              { value: "list", label: t("List") },
            ]}
            onValueChange={(value) => updateView({ view: value as CalendarView })}
          />
          {showingCalendar && accounts.length > 1 ? (
            <AccountFilter
              accounts={accounts}
              value={accountFilter}
              onChange={(accountFilter) => updateView({ accountFilter })}
            />
          ) : null}
          <DisabledReason
            variant="primary"
            size="sm"
            startIcon={<Plus className="icon-sm" aria-hidden />}
            onClick={() => openNew()}
            {...gateProps(newGate)}
          >
            {t("New post")}
          </DisabledReason>
        </PostsActions>
      ) : null}
      {showingCalendar ? (
        <div className="content-toolbar">
          <div className="content-range">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              label={t("Previous")}
              onClick={() => shift(-1)}
            >
              <ChevronLeft className="icon-sm rtl:-scale-x-100" aria-hidden />
            </Button>
            <Button variant="ghost" size="sm" onClick={() => updateView({ anchor: Date.now() })}>
              {t("Today")}
            </Button>
            <Button variant="ghost" size="sm" iconOnly label={t("Next")} onClick={() => shift(1)}>
              <ChevronRight className="icon-sm rtl:-scale-x-100" aria-hidden />
            </Button>
            <Text
              size="secondary"
              tone="secondary"
              leading="inherit"
              className="content-range-label"
              tabIndex={-1}
            >
              {rangeLabel}
            </Text>
          </div>
          <span className="content-toolbar-primary">
            {data.programs.length ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  onNavigate("rules", { kind: "repeat", accountId: accountFilter || undefined })
                }
              >
                {t("Repeating posts")}
              </Button>
            ) : null}
            {openChat ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openChat(t("Plan this week's posts"))}
              >
                {t("Plan with AI")}
              </Button>
            ) : null}
          </span>
        </div>
      ) : null}
      {notice ? (
        <InlineMessage tone={notice.tone === "success" ? "success" : "warning"}>
          {notice.text}
        </InlineMessage>
      ) : null}
      {moves.notice?.tone === "success" ? (
        <InlineMessage
          tone="success"
          action={moves.notice.undo && { label: t("Undo"), onClick: moves.notice.undo }}
        >
          {moves.notice.text}
        </InlineMessage>
      ) : moves.notice ? (
        <InlineError details={moves.notice.details}>{moves.notice.text}</InlineError>
      ) : null}
      {showingCalendar && data.plannedUnsupported ? (
        <InlineMessage tone="neutral" live="off">
          {t(
            "Drafts and repeating posts are not shown. The app and this computer's Host need to be updated together.",
          )}
        </InlineMessage>
      ) : null}
      {showingCalendar && data.upcomingJobs ? (
        <OfflineRiskNotice
          jobs={
            accountFilter
              ? data.upcomingJobs.filter((job) => job.accountId === accountFilter)
              : data.upcomingJobs
          }
          accounts={accounts}
          executorId={snapshot.executorId}
          onOpenAccounts={() => onNavigate("accounts")}
        />
      ) : null}
      {!open
        ? workspace.operationError?.map(({ title, details }, index) => (
            <InlineError key={index} details={details}>
              {title}
            </InlineError>
          ))
        : null}
      {!open && dirty ? (
        <InlineMessage
          tone="neutral"
          action={{ label: t("Resume draft"), onClick: () => setOpen(true) }}
          secondaryAction={{
            label: t("Discard draft"),
            disabled: workspace.busy || workspace.uploading,
            onClick: () => void discard().catch(() => undefined),
          }}
        >
          {t("You have an unsaved post.")}
        </InlineMessage>
      ) : null}
      {collectionErrors.map(({ cause, title, retry }) =>
        cause ? (
          <InlineError
            key={title}
            details={cause instanceof Error ? redactDiagnosticText(cause.message) : undefined}
            retry={{ onRetry: retry, label: t("Try again") }}
          >
            {title}
          </InlineError>
        ) : null,
      )}
      {data.error ? (
        <InlineError
          details={redactDiagnosticText(data.error.message)}
          retry={{ onRetry: data.retrySnapshot, label: t("Try again") }}
        >
          {t("Could not load posts.")}
        </InlineError>
      ) : loading || findingPost ? (
        <Skeleton
          delay={false}
          label={t("Loading posts…")}
          className="flex-1"
          placeholder={
            isCalendarView ? (
              calendarPlaceholder
            ) : (
              <SkeletonList leading="icon" lines={2} rows={5} trailing="text" framed seed={9} />
            )
          }
        />
      ) : showingInspector ? (
        reviewing && inspectedId ? (
          <CampaignApproval
            key={JSON.stringify([reviewScope, inspectedId])}
            id={inspectedId}
            client={client}
            accounts={listedAccounts}
            offline={!shellState.hostOnline || shellState.unreachable}
            onBack={closeInspector}
            onChanged={data.refetch}
            onDetails={
              inspectedCampaign
                ? () => setInspected((current) => current && { ...current, review: false })
                : undefined
            }
          />
        ) : inspectedCampaign ? (
          <div className={view === "list" ? "content-split" : undefined}>
            {view === "list" ? list : null}
            <PostInspector
              accountId={accountFilter}
              onReviewJob={(jobId) => {
                if (
                  allJobs.some((job) => job.id === jobId && isHeldPost(job, inspectedCampaign.id))
                )
                  setInspected((current) => current && { ...current, review: true });
                else onNavigate("overview", { view: "activity", jobId });
              }}
              key={JSON.stringify([reviewScope, inspectedCampaign.id, accountFilter])}
              client={client}
              campaign={inspectedCampaign}
              jobs={allJobs}
              accounts={accounts}
              capabilities={snapshot?.capabilities}
              policies={snapshot?.policies}
              hostState={snapshot?.campaignStates?.[inspectedCampaign.id]}
              hostLock={snapshot?.campaignLocks?.[inspectedCampaign.id]}
              projects={projectNameMap}
              shellState={shellState}
              canEditProject={Boolean(projectId ?? inspectedCampaign.projectIds[0])}
              onBack={closeInspector}
              onEdit={openCampaign}
              onDuplicate={duplicate}
              onChangeTime={inspectedMove && changeInspectedTime}
              fixedTimeReason={inspectedFixed && fixedTimeReason(inspectedFixed)}
              onChanged={data.refetch}
            />
          </div>
        ) : (
          <div className="content-inspector">
            {data.hasMore || receipt ? (
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <Button
                  variant="ghost"
                  size="sm"
                  startIcon={<ArrowLeft className="icon-sm rtl:-scale-x-100" aria-hidden />}
                  onClick={closeInspector}
                >
                  {t("Back")}
                </Button>
                {data.hasMore && receipt ? (
                  <Button
                    variant="link"
                    onClick={() => void openExternal(receipt).catch(() => undefined)}
                  >
                    {t("Open post")}
                  </Button>
                ) : null}
              </div>
            ) : null}
            <EmptyState
              context="page"
              illustration="inbox-empty"
              title={t("Post details unavailable")}
              description={t("This post is not in the loaded posts for this view.")}
              action={
                data.hasMore
                  ? { label: t("Load more"), onClick: data.loadMore, disabled: data.loadingMore }
                  : receipt
                    ? {
                        label: t("Open post"),
                        onClick: () => void openExternal(receipt).catch(() => undefined),
                      }
                    : { label: t("Back"), onClick: closeInspector }
              }
            />
          </div>
        )
      ) : isEmpty ? (
        dirty ? null : disconnected ? (
          <EmptyState
            context="page"
            illustration="inbox-empty"
            title={
              accounts.length
                ? t("Reconnect an account to publish")
                : t("Connect an account to publish")
            }
            action={{
              label: accounts.length ? t("Reconnect") : t("Connect account"),
              onClick: () =>
                onNavigate(
                  "accounts",
                  accounts.length
                    ? { accountId: accounts[0]?.id, accountSection: "connection" }
                    : { connect: true },
                ),
            }}
          />
        ) : (
          <EmptyState
            context="page"
            illustration="inbox-empty"
            title={t("No posts yet")}
            action={{ label: t("New post"), onClick: () => openNew(), disabled: newGate.disabled }}
          />
        )
      ) : (
        <>
          {view === "list" ? (
            list
          ) : data.scheduledLoading ? (
            <Skeleton delay={false} label={t("Loading…")} placeholder={calendarPlaceholder} />
          ) : data.scheduledUnavailable ? null : (
            <ContentCalendar
              view={view === "month" ? "month" : "week"}
              anchor={anchor}
              entries={entries}
              onPickDay={(day) => openNew(day)}
              onOpen={openEntry}
              onChangeTime={changeEntryTime}
              onDuplicate={canCreatePost ? duplicateById : undefined}
              onMoveToDay={moveToDay}
            />
          )}
        </>
      )}
      {/* Older pages only matter to the list; the calendar already holds everything scheduled in its days. */}
      {((!showingInspector && view === "list") || (showingInspector && !inspectedCampaign)) &&
      data.moreError ? (
        <InlineError
          details={redactDiagnosticText(data.moreError)}
          retry={{ onRetry: data.loadMore, label: t("Try again") }}
        >
          {t("Could not load more posts.")}
        </InlineError>
      ) : (
        <CollectionFooter
          hasMore={!showingInspector && view === "list" && data.hasMore}
          loading={data.loadingMore}
          onLoadMore={data.loadMore}
        />
      )}
      {open && editorProjectId ? (
        <ContentEditor
          key={workspace.key}
          client={client}
          editor={editor}
          snapshot={snapshot}
          projectId={editorProjectId}
          projects={projects}
          onRefresh={data.refetch}
          onProjectChange={
            !projectId && !draft.campaignId && !draft.program
              ? (nextId) => {
                  setPickedProject({ scope: reviewScope, id: nextId });
                  // An untouched new post takes the accounts of the project it moves to.
                  const { when, scheduledAt, repeat } = draft;
                  if (!dirty)
                    workspace.loadDraft(
                      newPostDraft(snapshot, nextId, {
                        ...emptyDraft(),
                        when,
                        scheduledAt,
                        repeat,
                      }),
                    );
                }
              : undefined
          }
          shell={shellState}
          draft={draft}
          onDraft={setDraft}
          locked={lockedReason}
          operationPending={workspace.busy}
          mediaPending={workspace.uploading}
          onBusyChange={workspace.setBusy}
          onMediaBusyChange={workspace.setUploading}
          operationError={workspace.operationError}
          onOperationError={workspace.setOperationError}
          onSaved={saved}
          onDone={done}
          onClose={close}
          onNavigate={onNavigate}
          turnOnSending={turnOnSending}
        />
      ) : null}
      {timeRequest?.scope === reviewScope && active ? (
        <ChangeTimeDialog
          name={timeRequest.name}
          proposedAt={timeRequest.proposedAt}
          targets={(timeRequest.subject.kind === "occurrence"
            ? timeRequest.subject.accountIds.map((accountId) => ({
                accountId,
                at: timeRequest.at ?? 0,
              }))
            : timeRequest.subject.targets
          ).map((target) => ({
            name: accountName(listedAccounts, target.accountId) ?? t("Unknown account"),
            at: target.at,
          }))}
          at={timeRequest.at}
          reason={timeRequest.reason}
          onSubmit={(at) =>
            moves.move(timeRequest.subject, at, {
              chipId: timeRequest.chipId,
              // Loads the inspected post's new days, so it stays current and Back shows it there.
              onMoved: timeRequest.chipId
                ? undefined
                : (movedAt) => updateView({ anchor: movedAt }),
            })
          }
          onClose={() => setTimeRequest(undefined)}
        />
      ) : null}
      {reviewId && active ? (
        <ContentProgramReview
          key={`${reviewScope}:${reviewId}`}
          id={reviewId}
          occurrenceId={programReview?.occurrenceId}
          client={client}
          accounts={listedAccounts}
          projects={projects}
          available={shellState.hostOnline && !shellState.unreachable}
          onChange={() => void data.refetch()}
          onEdit={openDraft}
          onClose={() =>
            setProgramReview((current) =>
              current?.scope === reviewScope && current.id === reviewId ? undefined : current,
            )
          }
        />
      ) : null}
      {confirmation.dialog}
    </section>
  );
}
