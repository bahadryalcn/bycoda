import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { useVoiceSettings } from "../../voice/public/settings";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { FailureState } from "../../../shared/ui/FailureState";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import {
  canRetryRoomPrivacyProjection,
  isRoomPrivacyHostBusy,
  rebuildClosedRoomPrivacyProjection,
  recoverRoomPrivacyProjection,
  getRoomPrivacyStatus,
  canRebuildRoomPrivacyProjection,
  subscribeRoomPrivacyStatus,
} from "../../group-lock/model/roomPrivacyProjection";
import { isAppQuitting } from "../../../app/model/appLifecycle";
import { MemoryEditor } from "./MemoryEditor";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AssistantSettings } from "./AssistantSettings";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Heading } from "../../../shared/ui/Heading";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { LiveText } from "../../../shared/ui/LiveText";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { ShortcutKeys } from "../../../shared/ui/ShortcutKbd";
import {
  MoreHorizontal,
  Settings,
  Play,
  Square,
  Trash2,
  RefreshCw,
  Search,
  X,
} from "../../../shared/ui/icons";
import { assistantRequest as ownerRequest } from "../model/assistantClient";
import { assistantPresenceRecheckDelay, assistantPresenceState } from "../model/assistantBriefing";
import { ownerQuestionVisible } from "../model/assistantOwnerQuestions";
import { useVisibleProjects } from "../../group-lock/hooks/useGroupLock";
import { isProjectLocked, subscribeGroupLock } from "../../group-lock/model/groupLock";
import { projectsConcealed } from "../../group-lock/public/projectConcealment";
import { assistantJobVisible } from "../model/assistantJobs";
import { AssistantPresenceIndicator } from "./AssistantPresenceIndicator";
import { AssistantSetup } from "./AssistantSetup";
import styles from "./AssistantView.module.css";
import shell from "./room/RoomShell.module.css";
import today from "./room/TodayTab.module.css";
import { type AssistantViewProps, viewLabel } from "./room/assistantRoomHelpers";
import { RoomNavigation, type RoomNavBadges } from "./room/RoomNavigation";
import { RoomCommandDialog } from "./room/RoomCommandDialog";
import { AssistantRoomContext, type AssistantRoom } from "./room/assistantRoomContext";
import { useAssistantRoomState } from "./room/useAssistantRoomState";
import { useAssistantRoomJobs } from "./room/useAssistantRoomJobs";
import { RoomStatusPopovers } from "./room/RoomStatusPopovers";
import { CollectionToolbar } from "./room/CollectionToolbar";
import { TodayTab } from "./room/TodayTab";
import { JobsTab } from "./room/JobsTab";
import { SessionsTab } from "./room/SessionsTab";
import { NotesTab } from "./room/NotesTab";
import { HistoryTab } from "./room/HistoryTab";
import { MemoryTab } from "./room/MemoryTab";
import { RoomUndoBars } from "./room/RoomUndoBars";
import { JobDetailDialog } from "./room/JobDetailDialog";
import { JobReviewDialog } from "./room/JobReviewDialog";
import { JobOwnerEditDialog } from "./room/JobOwnerEditDialog";
import { ConversationPanel } from "./room/ConversationPanel";
import { TrashPanel } from "./room/TrashPanel";
import { AssistantAvatarMark } from "./AssistantAvatar";

export type { AssistantViewProps };

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest("[data-room-command-dialog]")) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement &&
      !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/.test(target.type))
  );
}

export function AssistantView(props: AssistantViewProps) {
  const roomPrivacy = useSyncExternalStore(
    subscribeRoomPrivacyStatus,
    getRoomPrivacyStatus,
    getRoomPrivacyStatus,
  );
  const core = useAssistantRoomState(props, {
    roomPrivacy,
    useVisibleProjects,
    isProjectLocked,
    projectsConcealed: useSyncExternalStore(
      subscribeGroupLock,
      projectsConcealed,
      projectsConcealed,
    ),
  });
  // Retry only when the privacy projection can settle it; otherwise the reason stands alone.
  // A failed recovery republishes its reason through the privacy status store.
  const hostBusy = !!roomPrivacy.error && isRoomPrivacyHostBusy(roomPrivacy.error);
  const retryPrivacy =
    roomPrivacy.error && canRetryRoomPrivacyProjection()
      ? () => void recoverRoomPrivacyProjection().catch(() => undefined)
      : undefined;
  const jobs = useAssistantRoomJobs(core);
  const room: AssistantRoom = { ...core, ...jobs, isAppQuitting };
  const {
    environmentId,
    assistantRequest,
    projectReadError,
    readProjects,
    projects,
    privacy,
    snapshot,
    visibility,
    canSeeProject,
    identity,
    view,
    setView,
    setup,
    setSetup,
    returnMessage,
    settings,
    setSettings,
    trash,
    setTrash,
    menu,
    setMenu,
    healthAnchor,
    setHealthAnchor,
    query,
    setQuery,
    setFilter,
    jobEdit,
    setJobEdit,
    pending,
    stopping,
    error,
    confirm,
    confirmPrivacy,
    setConfirm,
    undo,
    deletedNoteWithoutReceipt,
    setRestoredUndoId,
    setDetail,
    memoryEdit,
    setMemoryEdit,
    setNoteEdit,
    manual,
    defaultProjectId,
    mutate,
    stopEverything,
    onOpenSession,
    canonicalSnapshot,
    loading,
    readError,
    refresh,
    active,
    workingJobs,
    projectName,
    errorFor,
  } = room;
  const { enabled: voiceEnabled } = useVoiceSettings();
  const [searchOpen, setSearchOpen] = useState(false);
  const [presenceNow, setPresenceNow] = useState(() => Date.now());

  const mode = snapshot
    ? snapshot.paused
      ? { label: t("Paused"), tone: "warning" as const }
      : workingJobs.length
        ? { label: t("Working"), tone: "info" as const }
        : snapshot.usage.mode === "report"
          ? { label: t("Report only"), tone: "secondary" as const }
          : active.some((job) => job.status === "waiting")
            ? { label: t("Waiting for you"), tone: "warning" as const }
            : { label: t("Ready"), tone: "success" as const }
    : { label: "", tone: "secondary" as const };

  // With no room content to protect, the privacy failure takes the whole body instead of a banner.
  const showsRoom = Boolean(snapshot?.profile.setupComplete);
  const privacyBlocksBody = Boolean(roomPrivacy.error) && !showsRoom;
  const canRebuildPrivacy = Boolean(roomPrivacy.error) && canRebuildRoomPrivacyProjection();
  const sameReadError = Boolean(readError && projectReadError) && projectReadError === readError;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Open or close the Room quick-jump dialog on Cmd/Ctrl+K when no text field owns the keystroke.
  useEffect(() => {
    if (!showsRoom) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() !== "k") return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      setSearchOpen((open) => !open);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [showsRoom]);

  const automaticPresence = snapshot?.automaticPresence;
  const presenceReferenceNow = Math.max(
    presenceNow,
    automaticPresence?.updatedAt ?? 0,
    snapshot?.presence.updatedAt ?? 0,
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Recheck automatic presence freshness at the next stale boundary so the header indicator stays current.
  useEffect(() => {
    const delay = assistantPresenceRecheckDelay(automaticPresence, presenceReferenceNow);
    if (delay === undefined) return;
    const timer = setTimeout(() => setPresenceNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [automaticPresence, presenceReferenceNow]);

  const effectivePresence = snapshot
    ? readError
      ? ("offline" as const)
      : assistantPresenceState(snapshot, presenceReferenceNow).effective
    : ("offline" as const);

  const waitingJobsCount = active.filter(
    (job) => job.status === "waiting" && assistantJobVisible(job, canSeeProject),
  ).length;
  const visibleProjectIds = [...privacy.projectIds];
  const pendingQuestionsCount = (canonicalSnapshot?.ownerQuestions ?? []).filter(
    (question) =>
      ownerQuestionVisible(question, visibleProjectIds) &&
      (question.status === "open" || question.status === "snoozed"),
  ).length;
  const todayBadgeCount = waitingJobsCount + pendingQuestionsCount;
  const activeSessionCount = new Set(
    workingJobs
      .filter((job) => assistantJobVisible(job, canSeeProject))
      .flatMap((job) => job.sessionIds),
  ).size;
  const navBadges: RoomNavBadges = {
    ...(todayBadgeCount > 0
      ? {
          Today: {
            count: todayBadgeCount,
            countLabel: t("{p0} waiting for you", { p0: todayBadgeCount }),
          },
        }
      : {}),
    ...(activeSessionCount > 0
      ? {
          Sessions: {
            count: activeSessionCount,
            countLabel: t("{p0} active", { p0: activeSessionCount }),
          },
        }
      : {}),
  };

  return (
    <AssistantRoomContext.Provider value={room}>
      <main
        {...surfaceAttributes({ variant: "canvas-chat" }, shell.room)}
        aria-label={identity.room}
      >
        <LiveText
          className="sr-only"
          mode="assertive"
          text={error?.text || readError || projectReadError || ""}
        />
        <LiveText
          className="sr-only"
          text={
            pending?.label ||
            returnMessage ||
            (undo
              ? `${t("Deleted")}: ${undo.label}`
              : deletedNoteWithoutReceipt
                ? `${t("Deleted")}: ${deletedNoteWithoutReceipt}`
                : "")
          }
        />
        <header className={shell.header}>
          <div className={shell.identity}>
            <AssistantAvatarMark
              avatarSize="lg"
              value={snapshot?.profile.avatar}
              name={identity.name}
            />
            <Heading size="page" className={shell.name}>
              {identity.name || identity.title}
            </Heading>
            {snapshot?.profile.setupComplete && (
              <Button
                className={shell.mode}
                variant="ghost"
                label={t("Assistant status")}
                aria-haspopup="dialog"
                expanded={Boolean(healthAnchor)}
                onClick={(event) => setHealthAnchor(event.currentTarget)}
              >
                <StatusDot tone={mode.tone} />
                <span>{mode.label}</span>
                <AssistantPresenceIndicator state={effectivePresence} />
              </Button>
            )}
          </div>
          <div className={shell.actions}>
            {snapshot?.profile.setupComplete && (
              <>
                <Button
                  variant="chip"
                  size="sm"
                  startIcon={<Search className="icon-sm" aria-hidden />}
                  trailing={<ShortcutKeys shortcut="Mod+K" size="xs" />}
                  shortcut="Mod+K"
                  data-room-search-trigger=""
                  onClick={() => setSearchOpen(true)}
                >
                  {t("Search")}
                </Button>
                <Button
                  variant={snapshot.paused ? "secondary" : "ghost"}
                  tone={snapshot.paused ? "neutral" : "danger"}
                  label={snapshot.paused ? t("Resume work") : t("Stop everything")}
                  startIcon={
                    snapshot.paused ? <Play className="icon-sm" /> : <Square className="icon-sm" />
                  }
                  disabled={snapshot.paused && Boolean(pending)}
                  disabledReason={
                    snapshot.paused && pending
                      ? t("Wait for the current action to finish.")
                      : undefined
                  }
                  loading={stopping || pending?.key === "pauseAll"}
                  onClick={() =>
                    snapshot.paused
                      ? void mutate("pauseAll", t("Updating…"), {
                          op: "resumeAll",
                        })
                      : void stopEverything()
                  }
                >
                  {snapshot.paused ? t("Resume") : t("Stop")}
                </Button>
              </>
            )}
            <Button
              iconOnly
              variant="ghost"
              label={t("Settings")}
              onClick={() => setSettings("access")}
              disabled={!snapshot}
              disabledReason={
                snapshot ? undefined : t("Settings open once the assistant has loaded.")
              }
            >
              <Settings className="icon-md" />
            </Button>
            <Button
              iconOnly
              variant="ghost"
              label={t("More options")}
              aria-haspopup="menu"
              aria-expanded={Boolean(menu)}
              onClick={(event) => setMenu(event.currentTarget)}
            >
              <MoreHorizontal className="icon-md" />
            </Button>
            {props.onClose && (
              <Button iconOnly variant="ghost" label={t("Close")} onClick={props.onClose}>
                <X className="icon-md" />
              </Button>
            )}
          </div>
        </header>
        {menu && (
          <DropdownMenu
            anchor={menu}
            label={t("Room options")}
            onClose={() => setMenu(null)}
            onPick={(id) => {
              setMenu(null);
              if (id === "trash") setTrash(true);
              else if (id === "refresh") void refresh();
            }}
            items={[
              {
                kind: "item",
                id: "refresh",
                label: t("Refresh"),
                icon: <RefreshCw className="icon-sm" />,
                disabled: loading,
              },
              {
                kind: "item",
                id: "trash",
                label: t("Recently deleted"),
                icon: <Trash2 className="icon-sm" />,
              },
            ]}
          />
        )}
        {roomPrivacy.error && showsRoom && (
          <ErrorNotice
            variant="banner"
            className={shell.notice}
            title={t("Room privacy protection could not be confirmed.")}
            message={hostBusy ? t("The Host is busy. Try again in a moment.") : undefined}
            detail={roomPrivacy.error}
            action={retryPrivacy ? { label: t("Retry"), onClick: retryPrivacy } : undefined}
          />
        )}
        {roomPrivacy.error && showsRoom && canRebuildPrivacy && (
          <div className={`${shell.notice} ${shell.noticeBody}`}>
            <InlineMessage tone="info">
              {t("Review current project visibility before rebuilding Room privacy protection.")}
            </InlineMessage>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void rebuildClosedRoomPrivacyProjection().catch(() => {});
              }}
            >
              {t("Rebuild Room privacy protection")}
            </Button>
          </div>
        )}
        {/* Without a snapshot the failure panel below owns the message and the one Try again. */}
        {readError && snapshot && (
          <InlineError
            className={shell.notice}
            details={readError}
            retry={{
              onRetry: () => {
                void refresh();
                // One shared failure shows once, so its Retry recovers both reads.
                if (sameReadError) void readProjects();
              },
              pending: loading,
            }}
          >
            {t("Could not refresh the assistant room.")}
          </InlineError>
        )}
        {projectReadError && !sameReadError && snapshot && (
          <InlineError
            className={shell.notice}
            details={projectReadError}
            retry={{ onRetry: () => void readProjects() }}
          >
            {t("Could not load the project list.")}
          </InlineError>
        )}
        {error?.key.startsWith("navigation:") && (
          <InlineError className={shell.notice}>{error.text}</InlineError>
        )}
        {!snapshot || !snapshot.profile.setupComplete ? (
          <section className={shell.stage}>
            {privacyBlocksBody ? (
              <FailureState
                illustration="locked"
                title={t("Room privacy protection could not be confirmed.")}
                description={
                  hostBusy
                    ? t("The Host is busy. Try again in a moment.")
                    : t("Your room stays closed until its privacy protection is confirmed.")
                }
                error={roomPrivacy.error}
                onRetry={retryPrivacy}
                secondaryAction={
                  canRebuildPrivacy
                    ? {
                        label: t("Rebuild Room privacy protection"),
                        onClick: () => {
                          void rebuildClosedRoomPrivacyProjection().catch(() => {});
                        },
                      }
                    : undefined
                }
              />
            ) : !snapshot ? (
              loading ? (
                <div className={shell.stageSkeleton}>
                  <Skeleton
                    label={t("Loading…")}
                    placeholder={
                      <div className={today.workspace}>
                        <div className={today.work}>
                          <SkeletonList rows={3} heading leading="icon" trailing="text" seed={1} />
                        </div>
                        <div className={today.overview}>
                          <SkeletonBar width="8rem" height="0.75rem" />
                          <div className={today.glance}>
                            <div className={today.placeholderTiles}>
                              {[0, 1, 2, 3].map((tile) => (
                                <Surface
                                  key={tile}
                                  variant="card"
                                  frame="card"
                                  radius="card"
                                  padding="sm"
                                >
                                  <div className="grid gap-1.5">
                                    <SkeletonBar width="2.25rem" height="1.25rem" />
                                    <SkeletonBar width="75%" height="0.625rem" />
                                  </div>
                                </Surface>
                              ))}
                            </div>
                          </div>
                          <SkeletonList rows={3} lines={1} heading seed={2} />
                        </div>
                      </div>
                    }
                  />
                </div>
              ) : (
                <FailureState
                  context="panel"
                  illustration="unreachable"
                  title={t("Could not open the assistant room")}
                  description={t("Connect to the local Host to open this room.")}
                  error={readError || undefined}
                  onRetry={() => {
                    void refresh();
                    if (projectReadError) void readProjects();
                  }}
                />
              )
            ) : (
              <EmptyState
                illustration="chat-empty"
                title={t("Set up your personal assistant")}
                description={t("A few quick choices and it is ready to take work.")}
                showDescription
                action={{ label: t("Set up"), onClick: () => setSetup(true) }}
              />
            )}
          </section>
        ) : (
          <>
            <RoomStatusPopovers snapshot={snapshot} />
            {errorFor("presence")}
            {errorFor("presence.return")}
            {returnMessage && (
              <Text
                as="p"
                size="caption"
                tone="secondary"
                leading="inherit"
                className={shell.muted}
              >
                {returnMessage}
              </Text>
            )}
            {errorFor("pauseAll")}
            {snapshot.chiefReview?.blocked && (
              <InlineMessage
                className={shell.notice}
                tone="warning"
                action={{
                  label: snapshot.profile.autonomy === "chief" ? t("Retry review") : t("Settings"),
                  disabled: Boolean(pending),
                  pending: pending?.key === "chief.retry",
                  onClick: () =>
                    snapshot.profile.autonomy === "chief"
                      ? void mutate("chief.retry", t("Updating…"), {
                          op: "chief.retry",
                        })
                      : setSettings("access"),
                }}
              >
                <strong>{t("Supervisor review needs attention")} </strong>
                {snapshot.chiefReview.message}
              </InlineMessage>
            )}
            {errorFor("chief.retry")}
            <div {...surfaceAttributes({ frame: "pane", edge: "block-end" }, shell.tabRow)}>
              <RoomNavigation
                view={view}
                badges={navBadges}
                onChange={(value) => {
                  setView(value);
                  setQuery("");
                  setFilter("");
                }}
              />
            </div>
            <section
              id="assistant-content"
              className={styles.content}
              data-view={view}
              aria-label={viewLabel(view)}
            >
              {view === "Today" && snapshot.workHoursActive === false && (
                <Text
                  as="p"
                  size="caption"
                  tone="secondary"
                  leading="inherit"
                  className={styles.muted}
                >
                  {t("Outside working hours. Accepted turns can finish; new work waits.")}
                </Text>
              )}
              {!(view === "Notes" && room.noteEdit) && <CollectionToolbar snapshot={snapshot} />}
              {view === "Today" && (
                <TodayTab snapshot={snapshot} jobs={<JobsTab snapshot={snapshot} />} />
              )}
              {view === "Conversations" && (
                <ConversationPanel
                  key={privacy.key}
                  request={assistantRequest}
                  environmentId={environmentId}
                  snapshot={{
                    ...snapshot,
                    threads: snapshot.threads.filter((thread) => thread.purpose !== "job-planning"),
                  }}
                  source={canonicalSnapshot!}
                  privacy={privacy}
                  canSeeProject={canSeeProject}
                  projectId={defaultProjectId}
                  projects={projects}
                  sessionId={props.sessionId}
                  query={query}
                  onOpenSession={onOpenSession}
                  onJob={setDetail}
                  isAppQuitting={isAppQuitting}
                />
              )}
              {view === "Sessions" && <SessionsTab snapshot={snapshot} />}
              {view === "Notes" && <NotesTab snapshot={snapshot} />}
              {view === "History" && <HistoryTab snapshot={snapshot} />}
              {view === "Memory" && <MemoryTab snapshot={snapshot} />}
            </section>
          </>
        )}
        <RoomUndoBars />
        {jobEdit &&
          jobEdit.environmentId === environmentId &&
          jobEdit.scopeKey === privacy.key &&
          assistantJobVisible(jobEdit.job, canSeeProject) && (
            <JobOwnerEditDialog
              key={`${jobEdit.environmentId}:${jobEdit.job.id}:${jobEdit.mode}`}
              job={jobEdit.job}
              mode={jobEdit.mode}
              environmentId={jobEdit.environmentId}
              request={ownerRequest}
              current={() =>
                visibility.current.privacy.key === jobEdit.scopeKey &&
                assistantJobVisible(jobEdit.job, canSeeProject)
              }
              onClose={() => setJobEdit(null)}
              onSaved={() => {
                void refresh();
                setJobEdit(null);
              }}
            />
          )}
        {setup && (setup !== "voice" || voiceEnabled) && (
          <AssistantSetup
            voice={setup === "voice"}
            onClose={() => setSetup(false)}
            onConfigured={({ firstSetup, voice }) => {
              if (firstSetup && !voice) setSettings("access");
            }}
          />
        )}
        {settings && snapshot && (
          <AssistantSettings
            initialPage={settings}
            request={assistantRequest}
            environmentId={environmentId}
            snapshot={snapshot}
            manual={manual}
            projects={projects}
            onClose={() => setSettings(false)}
            onSetup={(voice) => {
              setSettings(false);
              setSetup(voice ? "voice" : true);
            }}
          />
        )}
        {trash && snapshot && (
          <TrashPanel
            key={privacy.key}
            request={assistantRequest}
            entries={snapshot.trash}
            onRestored={(id) => setRestoredUndoId({ id, environmentId })}
            onClose={() => setTrash(false)}
          />
        )}
        {memoryEdit && (
          <MemoryEditor
            request={assistantRequest}
            entry={memoryEdit}
            onClose={() => setMemoryEdit(null)}
          />
        )}
        {confirm && confirmPrivacy.current === privacy.key && (
          <ConfirmDialog request={confirm} onSettle={() => setConfirm(null)} />
        )}
        <JobDetailDialog />
        <JobReviewDialog />
        {searchOpen && snapshot && showsRoom && (
          <RoomCommandDialog
            snapshot={snapshot}
            canSeeProject={canSeeProject}
            projectName={projectName}
            loading={loading}
            pending={Boolean(pending)}
            onSelectView={(nextView, options) => {
              setView(nextView);
              setNoteEdit(null);
              setQuery(options?.query ?? "");
              setFilter("");
            }}
            onOpenJob={setDetail}
            onOpenNote={(note) => {
              setView("Notes");
              setFilter("");
              if (note.title.trim()) {
                setNoteEdit(null);
                setQuery(note.title);
              } else {
                setQuery("");
                setNoteEdit(note);
              }
            }}
            onNewNote={() => {
              setView("Notes");
              setQuery("");
              setFilter("");
              setNoteEdit("new");
            }}
            onAddMemory={() => setMemoryEdit("new")}
            onEditMemory={setMemoryEdit}
            onOpenSettings={setSettings}
            onOpenTrash={() => setTrash(true)}
            onRefresh={() => void refresh()}
            onTogglePause={() =>
              snapshot.paused
                ? void mutate("pauseAll", t("Updating…"), { op: "resumeAll" })
                : void stopEverything()
            }
            onClose={() => setSearchOpen(false)}
          />
        )}
      </main>
    </AssistantRoomContext.Provider>
  );
}
