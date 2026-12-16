import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import {
  useId,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";
import { Button } from "../../../../shared/ui/Button";
import { Badge } from "../../../../shared/ui/Badge";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { LiveText } from "../../../../shared/ui/LiveText";
import { motionAttributes } from "../../../../shared/ui/Motion";
import { useOverlay } from "../../../../shared/ui/overlay";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { OverflowTooltip, Tooltip } from "../../../../shared/ui/Tooltip";
import {
  CheckList,
  Globe,
  Maximize2,
  MessageMultiple,
  Mic,
  MicOff,
  Minimize2,
  Minus,
  PanelRight,
  PanelRightClose,
  Square,
  TriangleAlert,
  X,
} from "../../../../shared/ui/icons";
import { formatNumber, t } from "../../../../shared/i18n";
import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import type { VoiceToolActivityEntry } from "../../model/voiceToolActivity";
import { VoiceActionsButton, VoiceToolActivityPanel } from "../VoiceToolActivityPanel";
import { VoiceVisualizer } from "../VoiceVisualizer";
import styles from "../VoiceCompanion.module.css";
import { VoiceCallScene } from "./VoiceCallScene";
import { VoiceCompanionControls } from "./VoiceCompanionControls";
import { VoiceCompanionMoreMenu } from "./VoiceCompanionMoreMenu";
import { useVoiceDeviceContextMenu } from "./voiceDeviceMenus";
import { VoiceCompanionStatus } from "./VoiceCompanionStatus";
import { VoiceDetailsPanel, type VoiceDetailsTab } from "./VoiceDetailsPanel";
import {
  canReconnectVoiceError,
  VoiceErrorMark,
  VoiceErrorNotice,
  voiceErrorTitle,
} from "./VoiceErrorNotice";
import { VoiceSidePanel } from "./VoiceSidePanel";
import { VoiceTargetChip } from "./VoiceTargetChip";
import { VoiceTargetMenu } from "./VoiceTargetMenu";
import type { VoiceChatTurn, VoiceCompanionStatus as Status } from "./voiceCompanionTypes";
import parts from "./VoiceCompanionParts.module.css";
import { callArtworkState } from "./voiceCallArtwork";

export type VoiceCompanionViewProps = {
  compact: boolean;
  fullScreen?: boolean;
  workPanel?: ReactNode;
  showWorkPanel?: boolean;
  workPanelRequest?: number;
  workPanelRef?: RefObject<HTMLDivElement | null>;
  workPanelLabel?: string;
  onToggleWorkPanel?: () => void;
  workPanelToggleRef?: RefObject<HTMLButtonElement | null>;
  onToggleFullScreen?: () => void;
  status: Status;
  /** The drag handle: the orb in compact mode, the grip when expanded. */
  handle: ReactNode;
  /** Pointer handlers that let the whole header, not only the handle, move the panel. */
  headerDrag?: HTMLAttributes<HTMLElement>;
  visualState: Parameters<typeof VoiceVisualizer>[0]["state"];
  working: boolean;
  audioLevel: { readonly current: number };
  /** Loudness of what the speaker plays, for the orb while the assistant speaks. */
  outputLevel?: { readonly current: number };
  /** Whether the orb shows a face while the assistant speaks. */
  face?: boolean | "silhouette";
  title: string;
  /** Assistant name and avatar for the stage; the name is empty before setup. */
  name: string;
  scopeTitle: string;
  targetTitle?: string;
  /** Project of the target session; in the all-projects scope the project new work goes to, if known. */
  projectPath?: string;
  summary: string;
  muted: boolean;
  speakerMuted: boolean;
  manual: boolean;
  statusText: string;
  sessionStatusText: string;
  startDisabled: boolean;
  /** Where audio goes when it leaves this computer; empty for local voice. */
  pushHint: string;
  workspace: boolean;
  globalScope: boolean;
  canDetach: boolean;
  toolActivities: VoiceToolActivityEntry[];
  onReviewApproval?: () => void;
  /** Work the voice assistant started; renders nothing while there is none. */
  voiceWork?: ReactNode;
  /** Whether `voiceWork` lists any rows. */
  hasWork?: boolean;
  activeWorkCount?: number;
  /** Working sessions and subagents; a `VoiceLiveAgents`, figures-only when compact. */
  liveAgents?: ReactNode;
  chatTurns: readonly VoiceChatTurn[];
  error: string;
  speechLossNotice?: string;
  onDismissSpeechLossNotice?: () => void;
  /** The owner acknowledged the error: clear it. */
  onDismissError: () => void;
  /** Replies play, but not on the chosen speaker. It changes no status and no colour. */
  speakerNotice?: string;
  onDismissSpeakerNotice?: () => void;
  liveText: string;
  toggleRef: RefObject<HTMLButtonElement | null>;
  sessionPicker: ReactNode;
  choice: ReactNode;
  jobReview: ReactNode;
  recovery: ReactNode;
  /** The companion element; questions open in a panel placed beside it. */
  panel?: RefObject<HTMLElement | null>;
  /** Id of the open question or review, so a new one scrolls to its actions. */
  sideKey?: string;
  /** Resize grip of the expanded panel, in the header beside the size toggle. */
  resize?: ReactNode;
  onScopeChange: (global: boolean) => void;
  onFloat: () => void;
  onStopWaiting: (id: string) => void;
  onStopWork: () => void;
  onStart: () => void;
  onClose: () => void;
  onDismiss: () => void;
  onToggleCompact: () => void;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onSilence: () => void;
  onFinish: () => void;
  onManualChange: (manual: boolean) => void;
};

/**
 * The companion's panel content. Expanded: a header, the orb with the live words and the call
 * controls. The conversation and the actions open on request in a side panel, and open questions
 * get a panel of their own. Compact: a pill with the live line, mic, end and an overflow menu.
 */
export function VoiceCompanionView({ audioLevel, toggleRef, ...p }: VoiceCompanionViewProps) {
  const live = p.status === "live";
  const canTalk = p.status === "idle" || p.status === "sleeping" || p.status === "ready";
  const microphoneMenu = useVoiceDeviceContextMenu("audioinput");
  const connecting = p.status === "connecting" || p.status === "reconnecting";
  const micLabel = canTalk
    ? p.status === "idle"
      ? t("Start voice")
      : t("Talk")
    : t("Mute microphone");
  const toggleLabel = p.compact
    ? t("Expand voice companion")
    : p.fullScreen
      ? t("Exit full screen")
      : p.onToggleFullScreen
        ? t("Full screen")
        : t("Compact voice companion");
  // Like the phone call screen: only the call by default, the details on request. Kept here,
  // above the compact switch, so the choice survives collapsing the panel. A newer request for
  // the live results replaces it, and an open question or review hides it.
  const [request, setRequest] = useState<{ tab: VoiceDetailsTab; workPanelRequest?: number }>();
  const canShowDrawers = !p.choice && !p.jobReview;
  const details =
    canShowDrawers && request?.workPanelRequest === p.workPanelRequest ? request : undefined;
  const showDetails = (tab: VoiceDetailsTab) =>
    setRequest({ tab, workPanelRequest: p.workPanelRequest });
  const toggleDetails = (tab: VoiceDetailsTab) =>
    details?.tab === tab ? setRequest(undefined) : showDetails(tab);
  const chatToggle = useRef<HTMLButtonElement>(null);
  const actionsToggle = useRef<HTMLButtonElement>(null);
  const detailsDrawer = useRef<HTMLElement>(null);
  const closeDetails = () => {
    const toggle = details?.tab === "actions" ? actionsToggle.current : null;
    setRequest(undefined);
    (toggle ?? chatToggle.current)?.focus();
  };
  useOverlay(
    detailsDrawer,
    false,
    closeDetails,
    Boolean(p.fullScreen && details),
    undefined,
    false,
  );
  const detailsId = useId();
  const workSummary =
    canShowDrawers && p.activeWorkCount ? (
      <Button
        ref={actionsToggle}
        label={p.compact ? `${t("Work")} ${formatNumber(p.activeWorkCount)}` : undefined}
        tooltip={p.compact ? t("Work") : undefined}
        startIcon={p.compact ? <CheckList className="icon-sm" /> : undefined}
        touchTarget="control"
        variant="secondary"
        aria-expanded={details?.tab === "actions" && !p.compact}
        aria-controls={p.fullScreen ? detailsId : undefined}
        onClick={() => {
          if (p.compact) {
            p.onToggleCompact();
            showDetails("actions");
          } else {
            toggleDetails("actions");
          }
        }}
      >
        {p.compact ? (
          formatNumber(p.activeWorkCount)
        ) : (
          <>
            {t("Work")} <Badge size="xs">{formatNumber(p.activeWorkCount)}</Badge>
          </>
        )}
      </Button>
    ) : null;
  const workPanelId = useId();
  const workPanelShown = p.showWorkPanel ?? Boolean(p.workPanel);
  const artwork = callArtworkState(p.status, p.visualState);
  const drawerMotion = motionAttributes(
    {
      enter: canShowDrawers && workPanelShown && !details ? "right" : undefined,
      duration: "standard",
    },
    styles.workDrawer,
  );
  const detailsMotion = motionAttributes(
    { enter: details ? "left" : undefined, duration: "standard" },
    styles.detailsDrawer,
  );
  const lastTurn = p.chatTurns[p.chatTurns.length - 1];
  const drawer = !p.fullScreen
    ? undefined
    : details
      ? "details"
      : canShowDrawers && workPanelShown
        ? "work"
        : undefined;
  const caption = lastTurn?.text ?? "";
  // A question or review shows itself. Any other action that waits for the owner is announced and
  // stays on the call screen, whatever is open.
  const waiting =
    canShowDrawers &&
    (p.onReviewApproval || p.toolActivities.some((entry) => entry.state === "waiting-owner"));
  const waitingText = t("An action is waiting for you");
  const detailsPanel = details ? (
    <VoiceDetailsPanel
      tab={details.tab}
      turns={p.chatTurns}
      work={p.voiceWork}
      hasWork={Boolean(p.hasWork)}
      activities={p.toolActivities}
      onTabChange={showDetails}
      onStopWaiting={p.onStopWaiting}
      onClose={closeDetails}
    />
  ) : null;
  const scope = p.workspace ? (
    <SegmentedControl
      label={t("Voice scope")}
      value={p.globalScope ? "global" : "session"}
      onValueChange={(value) => p.onScopeChange(value === "global")}
      options={[
        { value: "global", label: t("All projects"), icon: <Globe className="icon-sm" /> },
        {
          value: "session",
          label: t("This project"),
          icon: <MessageMultiple className="icon-sm" />,
        },
      ]}
    />
  ) : null;
  return (
    <>
      <VoiceCallScene
        part="backdrop"
        state={artwork}
        level={audioLevel}
        outputLevel={p.outputLevel}
        expanded={p.fullScreen}
      />
      <header
        {...surfaceAttributes(
          { frame: p.compact ? "none" : "pane", edge: "block-end" },
          styles.header,
        )}
        {...p.headerDrag}
      >
        {p.handle}
        {/* The expanded panel shows the error notice itself; the mark only stands in when compact. */}
        {p.error && p.compact ? (
          <VoiceErrorMark error={p.error} onShow={p.onToggleCompact} />
        ) : null}
        {waiting && p.compact ? (
          <Button
            iconOnly
            variant="ghost"
            tone="warning"
            data-voice-waiting=""
            label={waitingText}
            onClick={() => {
              showDetails("actions");
              p.onToggleCompact();
            }}
          >
            <TriangleAlert className="icon-sm" />
          </Button>
        ) : null}
        {p.compact ? (
          <Text as="div" size="inherit" tone="inherit" leading="snug" className={styles.heading}>
            <Tooltip
              asChild
              label={p.targetTitle}
              when={p.targetTitle && p.targetTitle !== p.scopeTitle ? "always" : "overflow"}
            >
              <SectionLabel as="h2" className={styles.title}>
                <span>{p.name || p.title}</span> <span>{p.scopeTitle}</span>
              </SectionLabel>
            </Tooltip>
            <OverflowTooltip label={p.summary}>
              <Text
                truncate
                size="caption"
                tone="secondary"
                leading="inherit"
                className={styles.summary}
                aria-hidden="true"
              >
                {truncateGraphemes(p.summary, 96)}
              </Text>
            </OverflowTooltip>
          </Text>
        ) : (
          <Text as="div" size="inherit" tone="inherit" leading="snug" className={styles.heading}>
            <SectionLabel as="h2" className={styles.title}>
              {p.title}
            </SectionLabel>
            {!p.startDisabled && (scope || p.sessionPicker) ? (
              <VoiceTargetMenu
                projectPath={p.projectPath}
                sessionTitle={p.targetTitle}
                allProjects={p.workspace && p.globalScope}
              >
                {scope}
                {p.sessionPicker}
              </VoiceTargetMenu>
            ) : p.projectPath ? (
              <VoiceTargetChip
                projectPath={p.projectPath}
                sessionTitle={p.targetTitle}
                allProjects={false}
              />
            ) : null}
          </Text>
        )}
        {p.compact ? (
          <>
            {p.liveAgents}
            {workSummary}
            <Button
              touchTarget="control"
              iconOnly
              variant={canTalk || (live && !p.muted) ? "primary" : "secondary"}
              tone={p.muted ? "danger" : undefined}
              label={micLabel}
              loading={connecting}
              disabled={canTalk ? p.startDisabled : !live}
              disabledReason={
                canTalk && p.startDisabled
                  ? t("Select a workspace or session to start voice.")
                  : undefined
              }
              selected={live && p.muted}
              pressed={canTalk ? undefined : p.muted}
              onClick={() => (canTalk ? p.onStart() : p.onToggleMute())}
              {...microphoneMenu.trigger}
            >
              {p.muted || p.status === "ready" || p.status === "sleeping" ? (
                <MicOff className="icon-sm" />
              ) : (
                <Mic className="icon-sm" />
              )}
            </Button>
            {microphoneMenu.menu}
            {p.status !== "idle" && (
              <Button
                touchTarget="control"
                iconOnly
                tone="danger"
                label={t("Disconnect voice")}
                onClick={p.onClose}
              >
                <Square className="icon-sm" />
              </Button>
            )}
            <VoiceCompanionMoreMenu
              compact
              live={live}
              manual={p.manual}
              muted={p.muted}
              speakerMuted={p.speakerMuted}
              onFinish={p.onFinish}
              onToggleSpeaker={p.onToggleSpeaker}
            />
          </>
        ) : (
          <>
            {/* A question or review hides the details, so its action keeps Stop waiting here. */}
            {!canShowDrawers ? (
              <VoiceToolActivityPanel
                touchTarget="control"
                entries={p.toolActivities}
                onStopWaiting={p.onStopWaiting}
              />
            ) : (
              (workSummary ??
              (p.toolActivities.length || p.hasWork ? (
                <VoiceActionsButton
                  ref={actionsToggle}
                  touchTarget="control"
                  entries={p.toolActivities}
                  aria-expanded={details?.tab === "actions"}
                  aria-controls={p.fullScreen ? detailsId : undefined}
                  onClick={() => toggleDetails("actions")}
                />
              ) : null))
            )}
            <VoiceCompanionMoreMenu
              compact={false}
              live={live}
              manual={p.manual}
              muted={p.muted}
              speakerMuted={p.speakerMuted}
              onFinish={p.onFinish}
              onToggleSpeaker={p.onToggleSpeaker}
              onFloat={p.canDetach ? p.onFloat : undefined}
            />
            {p.fullScreen && canShowDrawers && p.onToggleWorkPanel ? (
              <Button
                ref={p.workPanelToggleRef}
                touchTarget="control"
                iconOnly
                label={p.workPanelLabel ?? t("Live results")}
                aria-expanded={workPanelShown && !details}
                aria-controls={workPanelId}
                onClick={() => {
                  setRequest(undefined);
                  if (!details || !workPanelShown) p.onToggleWorkPanel?.();
                }}
              >
                {workPanelShown && !details ? (
                  <PanelRightClose className="icon-sm" />
                ) : (
                  <PanelRight className="icon-sm" />
                )}
              </Button>
            ) : null}
            {p.resize}
            {p.onToggleFullScreen ? (
              <Button
                touchTarget="control"
                iconOnly
                label={t("Compact voice companion")}
                onClick={p.onToggleCompact}
              >
                <Minus className="icon-sm" />
              </Button>
            ) : null}
          </>
        )}
        <Button
          touchTarget="control"
          ref={toggleRef}
          iconOnly
          label={toggleLabel}
          aria-expanded={p.compact || !p.onToggleFullScreen ? !p.compact : undefined}
          aria-pressed={!p.compact && p.onToggleFullScreen ? Boolean(p.fullScreen) : undefined}
          onClick={!p.compact && p.onToggleFullScreen ? p.onToggleFullScreen : p.onToggleCompact}
        >
          {p.compact || (p.onToggleFullScreen && !p.fullScreen) ? (
            <Maximize2 className="icon-sm" />
          ) : (
            <Minimize2 className="icon-sm" />
          )}
        </Button>
        {!p.compact && !p.fullScreen && (
          <Button
            touchTarget="control"
            iconOnly
            label={t("Close voice companion")}
            onClick={p.onDismiss}
          >
            <X className="icon-sm" />
          </Button>
        )}
      </header>
      <LiveText {...surfaceAttributes({ frame: "none" }, "sr-only")} text={p.liveText} />
      {p.compact ? (
        <>
          <LiveText
            mode="assertive"
            {...surfaceAttributes({ frame: "none" }, "sr-only")}
            text={waiting ? waitingText : ""}
          />
          <LiveText
            {...surfaceAttributes({ frame: "none" }, "sr-only")}
            text={p.speechLossNotice ?? ""}
          />
          <LiveText
            {...surfaceAttributes({ frame: "none" }, "sr-only")}
            text={p.speakerNotice ?? ""}
          />
        </>
      ) : null}
      {/* Unmounted when compact so open menus and popovers close with the expanded panel. */}
      {!p.compact && (
        <>
          <div className={styles.body} data-call-stage="" data-call-live={live || undefined}>
            <VoiceCompanionStatus
              artwork={artwork}
              fullScreen={p.fullScreen}
              working={p.working}
              audioLevel={audioLevel}
              outputLevel={p.outputLevel}
              face={p.face}
              statusText={p.error ? voiceErrorTitle(p.error) : p.statusText}
              statusError={Boolean(p.error)}
              drawer={drawer}
              sessionStatusText={p.sessionStatusText}
              yielding={!p.fullScreen && !live && Boolean(p.error)}
              caption={caption}
              captionPartial={Boolean(lastTurn?.utterance)}
              onStopWork={p.onStopWork}
            />
            {/* Voice cannot start before a session is chosen, so the choice comes first here. */}
            {p.startDisabled ? p.sessionPicker : null}
            {p.error ? <VoiceErrorNotice error={p.error} onDismiss={p.onDismissError} /> : null}
            <LiveText
              mode="assertive"
              {...surfaceAttributes({ frame: "none" }, "sr-only")}
              text={[...new Set(p.error ? [voiceErrorTitle(p.error), p.error] : [])].join(": ")}
            />
            {p.recovery}
            {p.fullScreen && (p.choice || p.jobReview) ? (
              <div className={styles.decision}>
                {p.choice}
                {p.jobReview}
              </div>
            ) : null}
            {p.pushHint ? (
              <Text as="p" size="caption" tone="secondary" leading="snug" className={parts.caption}>
                {p.pushHint}
              </Text>
            ) : null}
          </div>
          {/* Questions, job review and the details open in a panel beside the companion, so the
              call stays in view. */}
          {!p.fullScreen && (p.choice || p.jobReview) && p.panel ? (
            <VoiceSidePanel
              key="decision"
              panel={p.panel}
              label={p.choice ? t("Question") : t("Review jobs before starting")}
              openKey={p.sideKey ?? ""}
            >
              {p.choice}
              {p.jobReview}
            </VoiceSidePanel>
          ) : !p.fullScreen && detailsPanel && p.panel ? (
            <VoiceSidePanel key="details" panel={p.panel} label={t("Voice details")}>
              {detailsPanel}
            </VoiceSidePanel>
          ) : null}
          {p.fullScreen && (
            <section
              ref={detailsDrawer}
              id={detailsId}
              aria-label={t("Voice details")}
              hidden={!details}
              {...detailsMotion}
              {...surfaceAttributes(
                { variant: "opaque-canvas", frame: "pane", edge: "responsive-end" },
                detailsMotion.className,
              )}
            >
              {detailsPanel}
            </section>
          )}
          {p.fullScreen && (
            <div
              id={workPanelId}
              ref={p.workPanelRef}
              hidden={!canShowDrawers || !workPanelShown || Boolean(details)}
              {...drawerMotion}
              {...surfaceAttributes(
                { variant: "opaque-canvas", frame: "pane", edge: "responsive-start" },
                drawerMotion.className,
              )}
            >
              {p.workPanel}
            </div>
          )}
          <div
            data-call-dock=""
            data-waiting={waiting || undefined}
            data-notice={p.speechLossNotice || p.speakerNotice ? "" : undefined}
            {...surfaceAttributes({ frame: "none" }, styles.actions)}
          >
            {waiting ? (
              <InlineMessage
                tone="warning"
                live="assertive"
                className="justify-self-center"
                action={
                  p.onReviewApproval
                    ? { label: t("Review"), onClick: p.onReviewApproval }
                    : details?.tab === "actions"
                      ? undefined
                      : { label: t("Show actions"), onClick: () => showDetails("actions") }
                }
              >
                {waitingText}
              </InlineMessage>
            ) : null}
            {p.speechLossNotice ? (
              <InlineMessage
                tone="warning"
                className="justify-self-center"
                action={
                  p.onDismissSpeechLossNotice
                    ? { label: t("Dismiss"), onClick: p.onDismissSpeechLossNotice }
                    : undefined
                }
              >
                {p.speechLossNotice}
              </InlineMessage>
            ) : null}
            {p.speakerNotice ? (
              <InlineMessage
                className="justify-self-center"
                action={
                  p.onDismissSpeakerNotice
                    ? { label: t("Dismiss"), onClick: p.onDismissSpeakerNotice }
                    : undefined
                }
              >
                {p.speakerNotice}
              </InlineMessage>
            ) : null}
            {p.liveAgents}
            <VoiceCompanionControls
              status={p.status}
              startDisabled={p.startDisabled}
              muted={p.muted}
              speakerMuted={p.speakerMuted}
              manual={p.manual}
              chatShown={details?.tab === "conversation"}
              chatToggleRef={chatToggle}
              chatPanelId={p.fullScreen ? detailsId : undefined}
              onToggleChat={() => toggleDetails("conversation")}
              chatHidden={!canShowDrawers}
              reconnect={Boolean(p.error) && canReconnectVoiceError(p.error)}
              onStart={() => {
                // Reconnect starts over, so the standing failure is acknowledged first.
                // Setup and actionable errors stay visible so their guidance survives a failed start.
                if (p.error && canReconnectVoiceError(p.error)) p.onDismissError();
                p.onStart();
              }}
              onClose={p.onClose}
              onToggleMute={p.onToggleMute}
              onToggleSpeaker={p.onToggleSpeaker}
              onSilence={p.onSilence}
              onFinish={p.onFinish}
              onManualChange={p.onManualChange}
            />
          </div>
        </>
      )}
    </>
  );
}
