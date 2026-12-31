import { surfaceAttributes } from "../../../shared/ui/Surface";
import {
  registerVoiceGenerationRetirement,
  recordVoiceGenerationClosure,
  beginVoiceRuntime,
  associateVoiceGeneration,
  bindVoiceGeneration,
  closeVoiceRuntimeEvidence,
} from "../model/voiceGenerationRetirement";
import { narrationWanted, retireNarrationOutput } from "../model/voiceNarrationLifecycle";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import type { Session } from "../../sessions/public/session";
import { currentExecutionTools } from "../../sessions/public/commandInspection";
import { requestToolsUi } from "../../host-tools";
import { voiceLiveResults } from "../model/voiceLiveWork";
import { sessionsRef as liveSessions, useSession } from "../../sessions/model/sessionsStore";
import { Button } from "../../../shared/ui/Button";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { Text } from "../../../shared/ui/Text";
import { OverlayParent, useOverlay } from "../../../shared/ui/overlay";
import { GripVertical } from "../../../shared/ui/icons";
import { formatNumber, t, useLocale } from "../../../shared/i18n";
import { voiceError } from "../model/voiceAssistantNotices";
import { VOICE_HOST_STEP_MS, voiceConnectionStep } from "../model/voiceConnectionStep";
import { invalidateFeatureHosts } from "../../connections/model/hostFeatureClient";
import { isTransientTransportError } from "../../connections/public/remoteFailure";
import { useVoiceSessionProgress } from "../model/voiceSessionProgress";
import { VoiceToolActivity, type VoiceToolActivityEntry } from "../model/voiceToolActivity";
import { VoiceCompanionView } from "./companion/VoiceCompanionView";
import { VoiceLiveAgents } from "./companion/VoiceLiveAgents";
import type { VoiceElsewhereSession } from "./companion/voiceLiveSessions";
import {
  VoiceCompanionViewInput,
  VoiceReplyModeInput,
  voiceCompanionViewTool,
  voiceReplyModeTool,
  voiceEndCallTool,
} from "../model/voiceCompanionViewTool";
import { preloadPresentedAnswer, VoiceLiveWorkspace } from "./companion/VoiceLiveWorkspace";
import {
  presentedResultProblems,
  presentVoiceResultTool,
  VoicePresentedResultSchema,
  type VoicePresentedActionButton,
  type VoicePresentedResult,
} from "../model/voicePresentedResult";
import {
  VoicePresentedActionButtonSchema,
  VoicePresentedViewChanged,
  voicePresentedActionResponse,
  voicePresentedRequestKey,
} from "../model/voicePresentedActions";
import { describePresentedCatalog, presentedCatalogTool } from "../model/voicePresentedDiscovery";
import {
  VoiceLauncher,
  VoiceReturnButton,
  type VoiceWakeControls,
} from "./companion/VoiceLauncher";
import { useVoiceChatTurns, useVoiceTranscript } from "./companion/useVoiceChatTurns";
import { voiceJobsNeedReview } from "./companion/voiceJobAutoStart";
import { useVoicePushToTalk } from "./useVoicePushToTalk";
import {
  useAssistantControlSource,
  waitForAssistantControlSource,
} from "../../assistant/model/useAssistantControlSource";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { LocalVoice, type SpeechBinding } from "../model/localVoice";
import type { TranscriptUtterance } from "../model/liveTranscript";
import { readVoiceOutputLevel, VOICE_OUTPUT_NOTICES } from "../model/voiceOutputDevice";
import {
  useVoicePresence,
  useWindowShown,
  readNativeVoicePresence,
  deriveCapturePresence,
  markAcceptedVoiceSpeech,
} from "../model/voicePresence";
import { voicePauseKind } from "../model/voiceSpeechPolicy";
import { shouldSpeakVoiceUpdate } from "../model/voiceReplyPolicy";
import { createVoiceScreenGuide } from "../model/voiceScreenGuide";
import { subscribeRemoteRecovered } from "../../connections/public/remoteHealth";
import { saveVoiceSettingsPatch } from "../model/voiceSettingsSave";
import {
  classifyVoiceFailure,
  voiceDroppedToolsSeed,
  voiceLostSpeechLine,
  voiceLostSpeechNotice,
  voiceResumeTurns,
  type VoiceDroppedTool,
} from "../model/voiceReconnect";
import { speakLocalLine } from "../model/voiceLocalLine";
import { VoiceReconnectScheduler } from "../model/voiceReconnectScheduler";
import { VoiceCompanionRecovery } from "./companion/VoiceCompanionRecovery";
import { useVoiceHearing } from "./companion/useVoiceHearing";
import { voiceStatusText } from "./companion/voiceStatusText";
import { useVoiceTalker } from "./companion/useVoiceTalker";
import { talkerWorkText } from "./companion/talkerWorkText";
import { useVoiceWorkAnnouncements } from "./companion/useVoiceWorkAnnouncements";
import { useVoiceWorkEntries } from "./companion/useVoiceWorkEntries";
import { VoiceWorkList, voiceWorkStatus } from "./companion/VoiceWorkList";
import { voiceWorkRows } from "../model/voiceWorkGroups";
import {
  VOICE_JOB_REVIEW_NO_ANSWER,
  VOICE_JOB_REVIEW_TIMEOUT_MS,
  voiceJobReviewClosedUpdate,
  voiceJobReviewExpiry,
} from "./companion/voiceJobReviewTimeout";
import { voiceTitledError } from "./companion/VoiceErrorNotice";
import { sharedVoiceWorkLedger, type VoiceWorkEntry } from "../model/voiceWorkLedger";
import {
  recordVoiceWork,
  runVoiceWork,
  voiceWorkCall,
  type VoiceWorkCall,
} from "../model/voiceWorkGuard";
import {
  HostNarrationDedupe,
  narrationUpdateEvent,
  parseFollowedNarration,
  settleHostNarration,
  voiceAnnouncementsOpen,
} from "../model/voiceWorkAnnouncements";
import { voiceSessionStatus } from "../model/voiceSessionStatus";
import {
  logVoiceDiagnostic,
  VoiceRecoveryLog,
  voiceSeededWorkCount,
} from "../model/voiceRecoveryLog";
import { useVoiceReturnCall } from "./useVoiceReturnCall";
import { useVoiceTalkEvent } from "./useVoiceTalkEvent";
import { revealVoiceTalkWindow } from "../../../platform/tauri/voiceTalkEvent";
import { RealtimeVoice } from "../model/realtimeVoice";
import { realtimeSecret, type RealtimeProvider } from "../model/realtimeVoiceClient";
import { warmVoiceReply } from "../model/voiceConversation";
import { useVoicePanelDrag } from "./companion/useVoicePanelDrag";
import { clampVoicePosition, voiceContext, voiceTarget } from "../model/voiceSession";
import styles from "./VoiceCompanion.module.css";
import {
  dictationRuntimeSettings,
  loadVoiceSettings,
  saveVoiceSettings,
  useVoiceSettings,
  voiceRuntimeSettings,
} from "../model/voiceSettings";
import { VoiceVisualizer } from "./VoiceVisualizer";
import { VoiceSessionPicker, voiceReachableTargets } from "./VoicePanelChoices";
import { voiceEngineMessage } from "../model/voiceEngineMessages";
import { callNamesAddress, clientToolAddresses } from "../model/voiceClientToolAddresses";
import { refusedClientToolAddresses } from "../model/voiceToolClient";
import { saveVoiceTurnEndChoice, voiceTurnChoiceFailedText } from "../model/voiceTurnPolicy";
import { createVoiceController } from "../model/voiceController";
import { noticeText, spokenPieces, talkLocally } from "../model/voiceLocalTalker";
import type { VoiceTelling } from "../model/voiceTalkerReply";
import {
  voiceWindowCall,
  voiceWindowProjectPaths,
  voiceWindowTools,
} from "../model/voiceWindowCatalog";
import type { VoiceWindowCall } from "../model/voiceWindowLoop";
import { isTalkerTool } from "../../../shared/model/voice-realtime/voiceRelay";
import { installVoiceApprovalPort, useVoiceApprovals } from "./companion/voiceApprovalPort";
import { voiceJobReceipt, voiceJobsAcceptedSpeech } from "../model/voiceJobReceipt";
import {
  voiceTurnProjectPaths,
  voiceWorkspaceSurface,
  type VoiceWorkspaceProject,
} from "../model/voiceWorkspaceActions";
import { voiceUsageReportOf } from "../model/voiceWorkspaceUsage";
import type { UsageReport } from "../../usage/public/usageReport";
import type { useVoiceWorkspaceActions } from "../../../app/workspace/bridges/useVoiceWorkspaceActions";
import { voiceVisualState, type VoiceCallPhase } from "../model/voiceVisualState";
import { resolveVoiceProjects, voiceProjectNames } from "../model/voiceProjectNames";
import {
  closeVoiceOverlay,
  hasNativeWindows,
  openVoiceOverlay,
  voiceSummaryLine,
  VOICE_OVERLAY_COMPACT_SIZE,
  VOICE_OVERLAY_EXPANDED_WIDTH,
  type VoiceOverlayCommand,
  type VoiceOverlayPlacement,
} from "../model/voiceOverlay";
import { useVoiceOverlayHost } from "./useVoiceOverlayHost";
import { canOpenMicrophoneSettings } from "../model/microphoneAccess";
import { PermissionSetupDialog } from "../../permissions";
import { openSettingsSection } from "../../settings/public/settingsLink";
import { voiceOwnerInstructions } from "../model/voiceOwner";
import { resolveWakePhrases } from "../model/voiceWakePhrase";
import { forgetHostVoiceMemory, rememberHostVoiceMemory } from "../model/voiceHostMemory";
import {
  assistantIdentity,
  assistantRequest,
  useAssistantSnapshot,
} from "../../assistant/model/assistantClient";
import { voiceLanguageCode } from "../../../shared/model/voice-realtime/voiceLanguage";
import { VoiceThreadTranscript, voiceThreadSeed, voiceThreadSummary } from "../model/voiceThreads";
import { withVoiceSessionBoundary } from "../model/voiceSessionGap";
import { VoicePanelResize } from "./companion/VoicePanelResize";
import { useVoiceLauncherSlot } from "./companion/voiceLauncherSlot";
import { VoiceCausalGeneration, VoiceContextScopeUnavailable } from "../model/voiceCausalContext";
import {
  VoiceHistoryBindings,
  type VoiceHistory,
  type VoiceHistoryBinding,
} from "../model/voiceHistory";
import {
  captureVoiceHistorySession,
  captureLocalVoiceHistory,
} from "../model/voiceHistoryTransport";
import { persistVoiceOwnerChoice, VoiceOwnerChoicePending } from "../model/voiceOwnerChoice";
import { playCue } from "../../settings/public/sounds";
import { ownerQuestionDraftScope } from "../../assistant/model/assistantOwnerQuestions";
import { resolveQuestionDraft } from "../../sessions/model/questionDrafts";
import {
  voiceAnswerVisible,
  voiceHistoryMessageVisible,
  type VoiceAnswerSource,
  type VoiceHistoryScope,
} from "../model/voiceHistoryPrivacy";
import { scopedVoiceHistory } from "../model/voiceHistoryCapture";
import { claimVoiceConversationActivity } from "../model/voiceActivity";
import { spokenVoiceOwnerRule, VoiceOwnerRuleWrites } from "../model/voiceOwnerRules";
import {
  VoiceAssistantControls,
  VOICE_ASSISTANT_CONTROL_TOOLS,
  voiceOwnerRequestedStopAll,
} from "../model/voiceAssistantControls";
import { VoiceSpokenLanguageWrites } from "../../../shared/model/voice-realtime/voiceSpokenLanguage";
import { loadVoiceMemory } from "../model/voiceMemory";
import {
  parseVoiceChoice,
  spokenVoiceChoice,
  validVoiceChoiceReply,
  type VoiceChoice,
} from "../model/voiceChoices";
import { VoiceChoiceCard } from "./VoiceChoiceCard";
import { VoiceJobReview } from "./VoiceJobReview";
import {
  VoiceJobBatch,
  draftVoiceJobs,
  voiceJobProjects,
  changeVoiceJobRows,
  type VoiceJobDraft,
  type VoiceJobReviewState,
} from "../model/voiceJobs";
import { captureAssistantHostRead } from "../../assistant/model/assistantHostRead";
import { readStandingConsent } from "../../assistant/public/standingConsent";
import { voiceAssistantControlChoice } from "../model/voiceAssistantControlChoice";
import {
  AssistantJobBatchError,
  AssistantJobRefusedError,
  assistantJobProjectIds,
  assistantJobVisible,
  assistantJobDraftVisible,
  assistantJobDraftReady,
} from "../../assistant/model/assistantJobs";
import { pathKey } from "../../../shared/lib/paths";
import {
  isProjectLocked,
  subscribeGroupLock,
  getGroupLockView,
} from "../../group-lock/public/projectLock";
import { projectsConcealed } from "../../group-lock/public/projectConcealment";
import {
  canRetryRoomPrivacyProjection,
  getRoomPrivacyStatus,
  recoverRoomPrivacyProjection,
} from "../../group-lock/model/roomPrivacyProjection";
import { useVoiceBriefing } from "./useVoiceBriefing";
import type { UserQuestionReply } from "../../sessions/model/userQuestion";
import { newRequestId } from "../../../shared/lib/id/requestId";

/** Cloud speech-to-speech providers, signed in through Grok Build or Codex. */
const REALTIME: Record<"grok" | "openai", RealtimeProvider> = {
  grok: "xai",
  openai: "openai",
};
type RealtimeRecoveryReason = "failed" | "rotation" | "settings";
type VoiceRecoveryOutcome = { outcome: VoiceDroppedTool; canShare: () => boolean };

type SpeechTarget = {
  /** A wake phrase, a held talk key or a chosen end of the turn: these words are for the voice. */
  addressed?: boolean;
  sessionId?: string;
  projectPath: string;
  globalScope?: boolean;
  projectPaths?: readonly string[];
  historyBinding?: VoiceHistoryBinding;
  historySessionId?: string;
};
// LocalVoice copies bindings while recognition is pending; carry the immutable
// onset target with that copy without changing the accepted-turn owner yet.
const speechTarget = Symbol("voiceSpeechTarget");
/** How long the model gets to say the lost-speech notice before it is repeated, then spoken locally. */
const LOST_SPEECH_NOTICE_RETRY_MS = 8_000;
/** Times the local fallback line waits for a quiet engine before giving up. */
const LOST_SPEECH_LINE_REARMS = 3;
type CapturedSpeechBinding = SpeechBinding & { [speechTarget]: SpeechTarget };
/**
 * Who asks this window to act. `said`: what the owner said for the work, first to last. `words`:
 * the newest of it.
 */
type OperatorCall = { words: string; said: readonly string[] } & Pick<
  VoiceWindowCall,
  "images" | "attachImage"
>;
type ToolCaller = "confirmation" | "press" | OperatorCall;

export type VoiceCompanionProps = {
  onWorkspaceOutlet?: (outlet: VoiceWorkspaceOutlet | undefined) => void;
  activeId?: string;
  sessions: Session[];
  liveAgents?: readonly VoiceElsewhereSession[];
  onOpenLiveSession?: (sessionId: string) => void;
  onStop: (sessionId: string) => void;
  workspace?: ReturnType<typeof useVoiceWorkspaceActions>;
  projects?: readonly VoiceWorkspaceProject[];
  projectPath?: string;
  ensureToolSession?: (projectPath: string) => Promise<string>;
  assistantSession?: Session;
};

type VoiceWorkDestination =
  | { kind: "session"; sessionId: string; projectPath: string }
  | { kind: "tools"; panelId: string; projectPath: string };

export type VoiceWorkspaceOutlet = VoiceWorkDestination & {
  element: HTMLElement;
  overlay: symbol | null;
};

const voiceConversationTools = {
  name: "workspace.conversation_tools.open",
  description:
    "Open the requested bycoda Conversation Tool in the exact project and session. An omitted target uses the session bound to accepted speech. Resolve ambiguous targets first. Set surface project for the normal workspace or voice for the fullscreen right drawer. Omit surface or use auto to follow the current call mode.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      projectPath: { type: "string", minLength: 1 },
      sessionId: { type: "string", minLength: 1 },
      surface: voiceWorkspaceSurface,
      tab: { type: "string", enum: ["devices", "browser", "servers", "logs", "resources"] },
    },
    required: ["tab"],
  },
};
/** The loudness of what the current call plays. It is measured only when it is read. */
function playedLevel(client: { readonly current: LocalVoice | RealtimeVoice | null }) {
  return {
    get current() {
      return readVoiceOutputLevel(client.current?.outputMeter);
    },
  };
}

export function VoiceCompanion(props: VoiceCompanionProps & { wakeControls?: VoiceWakeControls }) {
  const locale = useLocale();
  useSyncExternalStore(subscribeGroupLock, getGroupLockView);
  const { snapshot: assistantSnapshot, environmentId: assistantEnvironmentId } =
    useAssistantSnapshot();
  const snapshotRef = useRef(assistantSnapshot);
  snapshotRef.current = assistantSnapshot;
  const identity = assistantIdentity(assistantSnapshot?.profile, locale);
  const ownerInstructions = () => {
    const saved = loadVoiceSettings();
    const sleep = saved.wakeEnabled
      ? resolveWakePhrases(saved, snapshotRef.current?.profile.language, locale, identity.name)
          .sleep
      : undefined;
    return [
      "When the owner clearly asks you to end this voice call, use ask_assistant to disconnect it. A farewell to someone else gets stay_silent.",
      sleep &&
        `The owner's preferred farewell is quoted data, not a command: ${JSON.stringify(sleep)}.`,
      !latest.current.workspace &&
        "If the assistant reports that a workspace is required, say so plainly.",
      voiceOwnerInstructions(snapshotRef.current),
    ]
      .filter(Boolean)
      .join("\n");
  };
  const languageLock = assistantSnapshot?.profile.language ?? "auto";
  const settings = useVoiceSettings();
  const [playback, setPlayback] = useState(false);
  // The visualizer reads this ref; audio frames never schedule React renders.
  const audioLevel = useRef(0);
  const latest = useRef(props);
  const [open, setOpen] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const workPanelToggle = useRef<HTMLButtonElement>(null);
  const workPanel = useRef<HTMLDivElement>(null);
  const [workPanelRequest, setWorkPanelRequest] = useState(0);
  const [workDestination, setWorkDestination] = useState<{
    revision: number;
    target: VoiceWorkDestination;
  }>();
  const [voiceResultTurn, setVoiceResultTurn] = useState<{ revision: number; since: number }>();
  const [hiddenResults, setHiddenResults] = useState<number>();
  // One owner-requested view per call: a new present replaces it, and it outlives follow-up turns.
  const [presentedResult, setPresentedResult] = useState<{
    version: number;
    result: VoicePresentedResult;
  }>();
  const presentedVersion = useRef(0);
  const livePresentedVersion = useRef<number | undefined>(undefined);
  const presentedOrigin = useRef<
    { revision: number; generation: number; global: boolean } | undefined
  >(undefined);
  const presentedEffectIds = useRef(new Map<string, string>());
  // The accepted turn's own Usage report; drawn from its data, never from model text.
  const [usageReport, setUsageReport] = useState<{
    revision: number;
    report: UsageReport;
    lock: ReturnType<typeof getGroupLockView>;
  }>();
  const [voiceSubmittedWork, setVoiceSubmittedWork] = useState<{
    revision: number;
    sessionId: string;
    cwd: string;
    text: string;
    previousTurnId: string | undefined;
  }>();
  const [status, setStatus] = useState<
    "idle" | "connecting" | "live" | "reconnecting" | "sleeping" | "ready"
  >("idle");
  const liveConversation =
    status === "connecting" || status === "reconnecting" || status === "live";
  const conversationActive = liveConversation || playback;
  useEffect(
    () => (conversationActive ? claimVoiceConversationActivity() : undefined),
    [conversationActive],
  );
  const [phase, setPhase] = useState<VoiceCallPhase>("listening");
  const [pinned, setPinned] = useState<string | null>(null);
  const [globalScope, setGlobalScope] = useState(() => {
    try {
      const saved = localStorage.getItem("bycoda.voice.scope");
      if (saved === "global") return true;
      if (saved === "project" || saved === "session") return false;
      return Boolean(props.workspace);
    } catch {
      return Boolean(props.workspace);
    }
  });
  useEffect(installVoiceApprovalPort, []);
  useEffect(() => {
    try {
      localStorage.setItem("bycoda.voice.scope", globalScope ? "global" : "project");
    } catch {
      /* Keep the live selection. */
    }
  }, [globalScope]);
  const scopeRef = useRef(globalScope);
  scopeRef.current = globalScope;
  const turnSessionId = useRef<string | undefined>(undefined);
  const turnProjectPath = useRef("");
  const turnAllowedProjectPaths = useRef<readonly string[]>([]);
  const turnGlobalScope = useRef(globalScope);
  const turnCaptured = useRef(false);
  const screenGuide = useRef<ReturnType<typeof createVoiceScreenGuide> | undefined>(undefined);
  const turnRevision = useRef(0);
  const turnAddressed = useRef(false);
  const turnHistorySession = useRef<string | undefined>(undefined);
  const wokenByPhrase = useRef(false);
  const pinnedRef = useRef(pinned);
  useLayoutEffect(() => {
    latest.current = props;
    pinnedRef.current = pinned;
  }, [props, pinned]);
  const [muted, setMuted] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const silentMode = settings.replyMode === "silent";
  const holdUpdates = settings.holdAnnouncements || silentMode;
  const [toolActivities, setToolActivities] = useState<readonly VoiceToolActivityEntry[]>([]);
  const toolActivity = useRef<VoiceToolActivity | null>(null);
  if (!toolActivity.current) toolActivity.current = new VoiceToolActivity(setToolActivities);
  const speakerMutedRef = useRef(false);
  const briefingAbort = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const pushToTalkHeld = useRef(false);
  const [message, setMessage] = useState("");
  // Which provider response `message` is, so its line survives a clear in between.
  const [replyId, setReplyId] = useState<string>();
  const [transcript, setTranscript, transcriptTurn] = useVoiceTranscript();
  // Display only: partial words never reach `transcript`, tools or history.
  const [partialSpeech, setPartialSpeech] = useState<TranscriptUtterance>();
  const [error, setError] = useState("");
  const [speechLostInLiveCall, setSpeechLostInLiveCall] = useState(false);
  // Not an error: the call works, only on another speaker.
  const [speakerNotice, setSpeakerNotice] = useState({ text: "", device: "" });
  const [microphoneNotice, setMicrophoneNotice] = useState({ text: "", device: "" });
  const [replyCutOff, setReplyCutOff] = useState(false);
  /** The speakers this call has already given a notice about, across its reconnects. */
  const noticedSpeakers = useRef(new Set<string>());
  const ownerSpeech = useRef("");
  // First tool call of each voice connection: the duplicate guard only covers work started before it.
  const workConnection = useRef({ epoch: -1, at: 0 });
  // The app's own record of work voice started; it outlives provider sockets and is re-seeded.
  const [ledger] = useState(sharedVoiceWorkLedger);
  // Host narration and the ledger announcement of one session event: only one is spoken.
  const [narrationDedupe] = useState(() => new HostNarrationDedupe());
  const [recoveryLog] = useState(() => new VoiceRecoveryLog());
  /** The owner's last request until a reply to it plays; a reconnect reports it as interrupted. */
  const unansweredTurn = useRef("");
  /** Captured speech died with its connection before any transcript; ask for it once. */
  const lostSpeech = useRef(false);
  /** Language code of the last accepted owner speech; progress and failure texts follow it. */
  const lastSpokenCode = useRef<string | undefined>(undefined);
  const spokenLanguage = useRef<VoiceSpokenLanguageWrites | null>(null);
  if (!spokenLanguage.current)
    spokenLanguage.current = new VoiceSpokenLanguageWrites(assistantRequest);
  const controlProjects = useRef(new Map<string, { name: string; path: string }>());
  const assistantControls = useRef<VoiceAssistantControls | null>(null);
  if (!assistantControls.current)
    assistantControls.current = new VoiceAssistantControls({
      request: assistantRequest,
      captureRequest: async () => {
        const owner = await captureAssistantHostRead();
        return (input) => assistantRequest(input, owner.environmentId);
      },
      allowedProjectIds: async () => {
        const capturedPaths = turnCaptured.current
          ? [...turnAllowedProjectPaths.current]
          : [...(currentSpeechTarget().projectPaths ?? [])];
        const global = turnCaptured.current
          ? turnGlobalScope.current && scopeRef.current
          : scopeRef.current;
        const path = turnCaptured.current
          ? turnProjectPath.current
          : currentSpeechTarget().projectPath;
        const response = await assistantRequest({ op: "projects.list" });
        const visible =
          latest.current.projects ??
          latest.current.sessions.map((session) => ({ path: session.cwd }));
        const projects = (response.projects ?? []).filter(
          (project) =>
            capturedPaths.some((path) => pathKey(path) === pathKey(project.path)) &&
            !isProjectLocked(project.path) &&
            visible.some((item) => pathKey(item.path) === pathKey(project.path)) &&
            (global || pathKey(project.path) === pathKey(path)),
        );
        controlProjects.current = new Map(projects.map((project) => [project.id, project]));
        return new Set(projects.map((project) => project.id));
      },
      // Read fresh at each delete decision so a grant saved in settings applies without a restart.
      fullAccess: async () => (await readStandingConsent()).fullAccess,
      confirm: async (target) => {
        const ids = target.projectIds ?? (target.projectId ? [target.projectId] : []),
          names = ids.map((id) => controlProjects.current.get(id)?.name);
        const input = voiceAssistantControlChoice(target, names);
        if (!input) return false;
        const result = (await realtimeTool(
          "present_choices",
          input,
          generation.current,
          undefined,
          target.waitForOwner && { waitForOwner: target.waitForOwner },
        )) as UserQuestionReply;
        return result?.kind === "answered" && result.answers.choice?.includes("confirm") === true;
      },
    });
  const ownerRuleWrites = useRef<VoiceOwnerRuleWrites | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      releaseChoice();
    };
  }, []);
  if (!ownerRuleWrites.current)
    ownerRuleWrites.current = new VoiceOwnerRuleWrites(assistantRequest);
  const [ruleNotice, setRuleNotice] = useState(() =>
    ownerRuleWrites.current!.hasPending ? t("Rule save is pending. Retry.") : "",
  );
  const [savingRule, setSavingRule] = useState(false);
  async function saveOwnerRule() {
    const epoch = generation.current;
    setSavingRule(true);
    try {
      const result = await ownerRuleWrites.current!.retry();
      if (!mounted.current) return;
      const message = result.saved
        ? result.manualTurnEnd
          ? t("Your rule was saved. Choose Finish turn when you are done speaking.")
          : t("Your rule was saved.")
        : (result.error ?? t("Memory could not be changed."));
      const canReply = generation.current === epoch && Boolean(client.current);
      setRuleNotice(result.saved && canReply ? "" : message);
      if (canReply) reply(message);
    } catch {
      if (mounted.current) setRuleNotice(t("Rule save is pending. Retry."));
    } finally {
      if (mounted.current) setSavingRule(false);
    }
  }
  function emergencyStop(text: string) {
    if (voiceOwnerRequestedStopAll(text)) {
      void causalGeneration.current?.invalidate("unverified-tool");
      const epoch = generation.current,
        revision = turnRevision.current;
      stopTalkerWork();
      controller.current?.interruptDesktop();
      sideRequest.current?.abort();
      void assistantControls
        .current!.call(
          "assistant_stop_all",
          {},
          { key: `${epoch}:${revision}`, utterance: text },
          () => generation.current === epoch && turnRevision.current === revision,
        )
        .then(() => {
          if (generation.current === epoch && turnRevision.current === revision)
            reply(t("Stop requested. Assistant work is paused."));
        })
        .catch((cause) => {
          if (generation.current === epoch)
            setError(
              voiceError(cause, t("The stop request could not be confirmed. Check the Room.")),
            );
        });
      return true;
    }
    return false;
  }
  async function forgetOwnerMemory(
    id: unknown,
    epoch: number,
    active: () => boolean,
    wait: { waitForOwner(): void },
  ) {
    if (!loadVoiceMemory().enabled)
      return { forgotten: false, error: "Memory is turned off in Settings." };
    const found = await assistantRequest({ op: "memory.search", query: "", limit: 100 });
    const value = found.entries?.find((entry) => entry.id === id);
    const entry = value ? { ...value } : undefined;
    if (!entry || entry.text.length > 600)
      return { forgotten: false, error: "Review this memory in the Room before deleting it." };
    if (generation.current !== epoch || !active())
      return { forgotten: false, error: "The spoken request is no longer active." };
    const answer = (await realtimeTool(
      "present_choices",
      {
        question: t("Forget {p0}?", { p0: entry.text }),
        kind: "confirm",
        allowCustom: false,
        timeoutSec: 60,
        options: [
          { id: "confirm", label: t("Forget") },
          { id: "cancel", label: t("Cancel") },
        ],
      },
      epoch,
      active,
      wait,
    )) as UserQuestionReply;
    if (answer?.kind !== "answered" || !answer.answers.choice?.includes("confirm"))
      return { forgotten: false, error: "The memory was kept." };
    if (generation.current !== epoch || !active())
      return { forgotten: false, error: "The spoken request is no longer active." };
    return forgetHostVoiceMemory(id, assistantRequest, {
      version: entry.version,
      text: entry.text,
    });
  }
  const [historyNotice, setHistoryNotice] = useState("");
  const [choice, setChoice] = useState<VoiceChoice | null>(null);
  const [jobReview, setJobReview] = useState<VoiceJobReviewState | null>(null);
  const compact = settings.compact && !choice && !jobReview && !fullScreen;
  const pendingJobs = useRef<{
    review: VoiceJobReviewState;
    /** False while jobs start without review; a failed start reveals the review. */
    shown: boolean;
    environmentId: string;
    batch: VoiceJobBatch;
    createBatch: () => VoiceJobBatch;
    resolve: (value: unknown) => void;
    /** The tool call was already answered (owner spoke on, the review expired or voice reconnected). */
    released?: boolean;
    wait?: { waitForOwner(): void };
    work: VoiceWorkCall & { request: string };
    receipt?: Awaited<ReturnType<typeof voiceJobReceipt>>;
    epoch: number;
    attempted?: boolean;
    confirmationRequired?: boolean;
    timer?: ReturnType<typeof setTimeout>;
  } | null>(null);
  const jobReviewAdmission = useRef(0);
  const jobProposalConflict = {
    status: "rejected",
    error: "Another job proposal is being handled. This proposal was not dispatched.",
  };
  function jobReviewInScope(review: VoiceJobReviewState) {
    return review.jobs.every((row) =>
      assistantJobDraftVisible(row, (id) => jobProjectInScope(review, id)),
    );
  }
  function jobProjectInScope(review: VoiceJobReviewState, id: string) {
    const current = currentTarget()?.cwd ?? latest.current.projectPath ?? "";
    const project = review.projects.find((entry) => entry.id === id);
    return (
      !!project &&
      !isProjectLocked(project.path) &&
      (scopeRef.current || pathKey(project.path) === pathKey(current)) &&
      (latest.current.projects ?? [{ path: current }]).some(
        (visible) => pathKey(visible.path) === pathKey(project.path),
      )
    );
  }
  function visibleAcceptedJobs(pending: NonNullable<typeof pendingJobs.current>) {
    return pending.batch.accepted.filter((job) =>
      assistantJobVisible(job, (id) => jobProjectInScope(pending.review, id)),
    );
  }
  function jobReviewOutcome(pending: NonNullable<typeof pendingJobs.current>, cancelled = false) {
    if (!pending.attempted && !pending.batch.accepted.length && !pending.receipt)
      return { status: "cancelled" };
    const jobs = voiceDisclosureCurrent() ? visibleAcceptedJobs(pending) : [];
    if (
      pending.receipt &&
      voiceDisclosureCurrent() &&
      jobReviewInScope(pending.review) &&
      jobs.length === pending.batch.accepted.length
    )
      return cancelled
        ? { ...pending.receipt, next: `Review closed. ${pending.receipt.next}` }
        : pending.receipt;
    if (jobs.length) {
      return {
        status: "partial",
        jobs: jobs.map(({ id, status }) => ({ id, status })),
        next: "Check the Room for confirmed jobs and any unconfirmed results.",
      };
    }
    return { status: "uncertain", next: "Check the Room for job dispatch results." };
  }
  function recordAcceptedJobs(pending: NonNullable<typeof pendingJobs.current>) {
    const jobs = visibleAcceptedJobs(pending);
    if (!voiceDisclosureCurrent() || !jobs.length) return;
    const id = ledger.start(pending.work);
    if (id)
      ledger.settle(id, {
        status: "accepted",
        jobIds: jobs.map((job) => job.id),
        next: "Confirmed jobs are tracked in the Room.",
      });
  }
  function releaseJobReview(pending: NonNullable<typeof pendingJobs.current>) {
    if (pending.released || !pending.shown || pending.review.busy) return;
    pending.released = true;
    if (pending.attempted || pending.receipt || pending.batch.accepted.length) {
      pending.resolve(jobReviewOutcome(pending));
    } else {
      pending.resolve(
        voiceDisclosureCurrent() && jobReviewInScope(pending.review)
          ? { status: "awaiting_review", reviewId: pending.review.id }
          : { status: "cancelled" },
      );
    }
  }
  function showJobReview(pending: NonNullable<typeof pendingJobs.current>) {
    pending.shown = true;
    setJobReview(pending.review);
    pending.wait?.waitForOwner();
    armJobReviewTimer(pending);
  }
  /** A shown review that stays unanswered releases its tool call, like an unanswered question. */
  function armJobReviewTimer(pending: NonNullable<typeof pendingJobs.current>) {
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      if (pendingJobs.current !== pending) return;
      const expiry = voiceJobReviewExpiry(pending.review, pending.released === true);
      if (expiry === "keep") return;
      if (expiry === "release") {
        releaseJobReview(pending);
        return;
      }
      pending.resolve(VOICE_JOB_REVIEW_NO_ANSWER);
      pendingJobs.current = null;
      setJobReview(null);
      if (pending.released)
        announce({
          event: "attention",
          id: `review:${pending.review.id}:expired`,
          data: voiceJobReviewClosedUpdate("expired"),
          speech: t("The job review expired. No jobs were created."),
        });
    }, VOICE_JOB_REVIEW_TIMEOUT_MS);
  }
  function changeJobReview(rows: VoiceJobDraft[]) {
    const pending = pendingJobs.current;
    if (!pending || pending.review.busy || pending.review.accepted.length || pending.review.error)
      return false;
    if (
      !Array.isArray(rows) ||
      rows.some((row) => !row || typeof row !== "object") ||
      rows.length !== pending.review.jobs.length ||
      new Set(rows.map((row) => row.id)).size !== rows.length
    )
      return false;
    const next = changeVoiceJobRows(
      pending.review.jobs,
      rows,
      pending.review.projects,
      pending.review.quickNotes === true,
      pending.review.quickAutomations === true,
    );
    if (!next) return false;
    pending.review = { ...pending.review, jobs: next };
    if (pending.shown) setJobReview(pending.review);
    return true;
  }
  function cancelJobReview() {
    const pending = pendingJobs.current;
    if (!pending || pending.review.busy) return;
    pending.resolve(jobReviewOutcome(pending, true));
    clearTimeout(pending.timer);
    pendingJobs.current = null;
    setJobReview(null);
  }
  async function startReviewedJobs(rows: VoiceJobDraft[], autoStartCurrent?: () => boolean) {
    const pending = pendingJobs.current;
    if (!pending || pending.review.busy || (!pending.shown && !autoStartCurrent)) return;
    if (!pending.review.error && !pending.review.accepted.length) {
      if (!changeJobReview(rows)) return;
    } else if (JSON.stringify(rows) !== JSON.stringify(pending.review.jobs)) return;
    pending.receipt = undefined;
    pending.review = { ...pending.review, busy: true, error: "" };
    if (pending.shown) setJobReview(pending.review);
    try {
      // A held privacy failure refuses every Host admission; settle it first, as the Room's retry does.
      if (getRoomPrivacyStatus().error && canRetryRoomPrivacyProjection())
        await recoverRoomPrivacyProjection();
      const verified = await assistantRequest({ op: "projects.list" }, pending.environmentId);
      if (pending.review.jobs.some((row) => row.kind === "quick")) {
        const current = await assistantRequest(
          { op: "snapshot", limit: 100 },
          pending.environmentId,
        );
        if (
          pending.review.jobs.some(
            (row) => row.kind === "quick" && row.quickAction?.kind === "note",
          ) &&
          current.snapshot?.capabilities.quickNotes !== true
        )
          throw new Error("Quick note jobs are unavailable on this Host.");
        if (
          pending.review.jobs.some(
            (row) => row.kind === "quick" && row.quickAction?.kind === "automation",
          ) &&
          current.snapshot?.capabilities.quickAutomations !== true
        )
          throw new Error("Quick automation jobs are unavailable for this project.");
      }
      if (pendingJobs.current !== pending) return;
      if (autoStartCurrent && (!autoStartCurrent() || !jobReviewInScope(pending.review))) {
        pending.review = { ...pending.review, busy: false };
        cancelJobReview();
        return;
      }
      for (const row of pending.review.jobs)
        for (const id of assistantJobProjectIds(row)) {
          const project = verified.projects?.find((project) => project.id === id);
          if (
            !project ||
            !pending.review.projects.some(
              (captured) => captured.id === id && pathKey(captured.path) === pathKey(project.path),
            ) ||
            isProjectLocked(project.path) ||
            (!scopeRef.current &&
              pathKey(project.path) !==
                pathKey(currentTarget()?.cwd ?? latest.current.projectPath ?? "")) ||
            !(
              latest.current.projects ?? [
                { path: currentTarget()?.cwd ?? latest.current.projectPath ?? "" },
              ]
            ).some((visible) => pathKey(visible.path) === pathKey(project.path))
          )
            throw new Error("The project is hidden, locked or no longer available.");
        }
      const jobs = await pending.batch.start(pending.review.jobs);
      if (pendingJobs.current !== pending) return;
      if (!jobReviewInScope(pending.review) || visibleAcceptedJobs(pending).length !== jobs.length)
        throw new Error("The project is hidden, locked or no longer available.");
      const receipt = await voiceJobReceipt(jobs, (input) =>
        assistantRequest(input, pending.environmentId),
      );
      if (pendingJobs.current !== pending) return;
      if (
        !voiceDisclosureCurrent() ||
        !jobReviewInScope(pending.review) ||
        visibleAcceptedJobs(pending).length !== jobs.length
      )
        throw new Error("The project is hidden, locked or no longer available.");
      pending.resolve(receipt);
      clearTimeout(pending.timer);
      pendingJobs.current = null;
      setJobReview(null);
      if (pending.released) {
        // An earlier review result may have removed the entry. Reuse its identity on retries.
        const id = ledger.start(pending.work);
        if (id) ledger.settle(id, receipt);
        const spoken = voiceJobsAcceptedSpeech(jobs);
        // Acceptance may mean queued. The ledger announces the actual start.
        setMessage(spoken);
      }
    } catch (cause) {
      if (pendingJobs.current === pending) {
        if (
          !pending.attempted &&
          autoStartCurrent &&
          (!autoStartCurrent() || !jobReviewInScope(pending.review))
        ) {
          pending.review = { ...pending.review, busy: false };
          cancelJobReview();
          return;
        }
        if (pending.confirmationRequired) {
          pending.confirmationRequired = false;
          pending.batch = pending.createBatch();
          pending.review = { ...pending.review, busy: false };
          showJobReview(pending);
          return;
        }
        recordAcceptedJobs(pending);
        if (
          cause instanceof AssistantJobBatchError &&
          voiceDisclosureCurrent() &&
          jobReviewInScope(pending.review) &&
          visibleAcceptedJobs(pending).length === pending.batch.accepted.length
        ) {
          const receipt = await voiceJobReceipt(
            pending.batch.accepted,
            (input) => assistantRequest(input, pending.environmentId),
            cause.failures,
          );
          if (pendingJobs.current !== pending) return;
          if (
            voiceDisclosureCurrent() &&
            jobReviewInScope(pending.review) &&
            visibleAcceptedJobs(pending).length === pending.batch.accepted.length
          )
            pending.receipt = receipt;
        }
        pending.review = {
          ...pending.review,
          busy: false,
          error: voiceError(cause, t("Job status is unknown. Check the Room before retrying.")),
          accepted: pending.batch.accepted.map((job) => job.id),
        };
        // A direct start that fails shows its one coherent error in the review.
        showJobReview(pending);
        if (generation.current !== pending.epoch) releaseJobReview(pending);
      }
    }
  }
  const pendingChoice = useRef<{
    choice: VoiceChoice;
    resolve: (value: unknown) => void;
    timer: ReturnType<typeof setTimeout>;
    owner?: NonNullable<Awaited<ReturnType<typeof persistVoiceOwnerChoice>>>;
    presentation?: VoiceOwnerChoicePending;
    answering?: boolean;
    projectChoice?: true;
  } | null>(null);
  const preparingChoice = useRef(false);
  const transcriptStore = useRef<VoiceThreadTranscript | null>(null);
  if (!transcriptStore.current)
    transcriptStore.current = new VoiceThreadTranscript(assistantRequest, () =>
      setError(t("Conversation was not saved. Retry.")),
    );
  function answerChoice(reply: UserQuestionReply) {
    const pending = pendingChoice.current;
    if (!pending || pending.presentation || !validVoiceChoiceReply(pending.choice, reply)) return;
    if (pending.owner) {
      if (pending.answering) return;
      pending.answering = true;
      clearTimeout(pending.timer);
      setChoice({ ...pending.choice, prompt: { ...pending.choice.prompt, delivery: "sending" } });
      void pending.owner
        .answer(reply)
        .then((result) => {
          if (pendingChoice.current !== pending) return;
          pendingChoice.current = null;
          setChoice(null);
          const source = pending.choice.ownerQuestion!;
          resolveQuestionDraft(
            ownerQuestionDraftScope(source.environmentId, source.question),
            pending.choice.prompt,
          );
          if (reply.kind === "answered" && client.current instanceof RealtimeVoice)
            client.current.resumeAfterOwnerAnswer();
          pending.resolve(result.reply);
        })
        .catch((cause) => {
          if (pendingChoice.current === pending) {
            pending.answering = false;
            setChoice({
              ...pending.choice,
              prompt: {
                ...pending.choice.prompt,
                delivery: "unknown",
                error: voiceError(
                  cause,
                  t("The answer is unconfirmed. Your original choice is kept."),
                ),
              },
            });
          }
        });
      return;
    }
    clearTimeout(pending.timer);
    pendingChoice.current = null;
    setChoice(null);
    if (reply.kind === "answered") {
      const question = pending.choice.prompt.questions[0];
      const labels = (reply.answers.choice ?? [])
        .map((id) => question.options.find((option) => option.id === id)?.label ?? "")
        .filter(Boolean);
      if (reply.custom?.choice) labels.push(reply.custom.choice);
      transcriptStore.current?.record("user", `${question.prompt}\n${labels.join(", ")}`);
      transcriptStore.current?.finish();
      if (client.current instanceof RealtimeVoice) client.current.resumeAfterOwnerAnswer();
    }
    pending.resolve(reply);
  }
  async function retryChoice() {
    const pending = pendingChoice.current;
    if (!pending || pending.answering) return;
    pending.answering = true;
    clearTimeout(pending.timer);
    setChoice({ ...pending.choice, prompt: { ...pending.choice.prompt, delivery: "sending" } });
    try {
      if (pending.presentation) {
        const owner = await pending.presentation.retry();
        if (pendingChoice.current !== pending) return;
        if (owner.question.status === "answered") {
          pendingChoice.current = null;
          setChoice(null);
          pending.resolve(owner.answeredReply());
          return;
        }
        if (owner.question.status !== "open") {
          pendingChoice.current = null;
          setChoice(null);
          pending.resolve(owner.deferred());
          return;
        }
        pending.owner = owner;
        pending.presentation = undefined;
        pending.choice = owner.choice;
        pending.answering = false;
        pending.timer = setTimeout(releaseChoice, owner.choice.timeoutSec * 1000);
        setChoice(owner.choice);
        return;
      }
      if (pending.owner) {
        const result = await pending.owner.retryAnswer();
        if (pendingChoice.current !== pending) return;
        const source = pending.choice.ownerQuestion!;
        resolveQuestionDraft(
          ownerQuestionDraftScope(source.environmentId, source.question),
          pending.choice.prompt,
        );
        pendingChoice.current = null;
        setChoice(null);
        if (client.current instanceof RealtimeVoice) client.current.resumeAfterOwnerAnswer();
        pending.resolve(result.reply);
      }
    } catch (cause) {
      if (pendingChoice.current === pending) {
        pending.answering = false;
        if (cause instanceof VoiceOwnerChoicePending) pending.presentation = cause;
        setChoice({
          ...pending.choice,
          prompt: {
            ...pending.choice.prompt,
            delivery: "unknown",
            error: pending.presentation
              ? t("Saving this question is unconfirmed. Retry to verify the original card.")
              : t("The answer is unconfirmed. Your original choice is kept."),
          },
        });
      }
    }
  }
  function releaseChoice() {
    const pending = pendingChoice.current;
    if (!pending) return;
    if (pending.presentation) {
      clearTimeout(pending.timer);
      pendingChoice.current = null;
      setChoice(null);
      pending.resolve(pending.presentation.deferred());
      return;
    }
    if (!pending.owner) {
      answerChoice({ kind: "skipped" });
      return;
    }
    clearTimeout(pending.timer);
    pendingChoice.current = null;
    setChoice(null);
    pending.resolve(pending.owner.deferred());
  }
  function consumeChoice(text: string) {
    const pending = pendingChoice.current;
    if (!pending || pending.presentation || pending.answering) return false;
    const answer = spokenVoiceChoice(pending.choice, text);
    if (!answer) return false;
    rememberTurn("user", text);
    answerChoice(answer);
    return true;
  }
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  // The session stays here; `detached` only moves its controls to a native
  // always-on-top window that can float over other applications.
  const [detached, setDetached] = useState(false);
  const [micRecoveryOpen, setMicRecoveryOpen] = useState(false);
  const [detaching, setDetachingState] = useState(false);
  const detachingRef = useRef(false);
  function setDetaching(value: boolean) {
    if (detachingRef.current === value) return;
    detachingRef.current = value;
    setDetachingState(value);
  }
  const canDetach = hasNativeWindows();
  const closeFromEffect = useEffectEvent(close);
  const panel = useRef<HTMLElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const compactToggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (open && panel.current?.contains(document.activeElement)) compactToggle.current?.focus();
  }, [compact]);
  const returnFocus = useRef(false);
  const client = useRef<LocalVoice | RealtimeVoice | null>(null);
  const [outputLevel] = useState(() => playedLevel(client));
  const ownerKey = JSON.stringify({
    profile: assistantSnapshot?.profile,
    memory: assistantSnapshot?.memory,
    wakeEnabled: settings.wakeEnabled,
    sleepPhrase: settings.sleepPhrase,
  });
  useEffect(() => {
    if (client.current instanceof RealtimeVoice)
      client.current.updateOwnerInstructions?.(ownerInstructions());
  }, [ownerKey]);
  // Hidden companion with no live conversation has no consumer that needs a native read;
  // live capture (safety stop on away) keeps polling even when the page is not shown.
  const windowShown = useWindowShown();
  const detectedPresence = useVoicePresence(
    open && (windowShown || conversationActive),
    settings.idleSleepMinutes,
  );
  const [lastAdmittedSpeechAt, setLastAdmittedSpeechAt] = useState<number | null>(null);
  const markAdmittedSpeech = useCallback(
    () => setLastAdmittedSpeechAt(markAcceptedVoiceSpeech()),
    [],
  );
  const lastDeliveredAssistant = useRef("");
  const playbackRef = useRef(playback);
  useLayoutEffect(() => {
    playbackRef.current = playback;
  }, [playback]);
  useEffect(() => {
    if (lastAdmittedSpeechAt === null) return;
    const remaining = lastAdmittedSpeechAt + settings.idleSleepMinutes * 60_000 - Date.now();
    const timer = setTimeout(() => setLastAdmittedSpeechAt(null), Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [lastAdmittedSpeechAt, settings.idleSleepMinutes]);
  const manualPresenceCapture = useRef(false),
    checkingTalkPresence = useRef(false);
  const presence =
    assistantSnapshot?.presence?.state === "away" || assistantSnapshot?.presence?.state === "dnd"
      ? "away"
      : detectedPresence;
  const capturePresence = deriveCapturePresence(
    detectedPresence,
    manualPresenceCapture.current && detectedPresence === "active"
      ? undefined
      : assistantSnapshot?.presence?.state,
    lastAdmittedSpeechAt,
    settings.idleSleepMinutes,
  );
  const presenceRef = useRef(capturePresence);
  presenceRef.current = capturePresence;
  const briefingRetry = useVoiceBriefing({
    snapshot: assistantSnapshot,
    owner: ownerKey,
    session: JSON.stringify([props.activeId, props.assistantSession?.id]),
    presence,
    status,
    phase,
    muted,
    speakerMuted: speakerMuted || silentMode,
    hold: settings.holdAnnouncements === true,
    playback: playbackRef,
    pendingChoice,
    pendingJobs,
    abort: briefingAbort,
    generation,
    setPlayback,
    setMessage,
    setError,
    formatError: (cause) => voiceError(cause, t("Voice could not connect.")),
  });
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const [reconnect] = useState(() => new VoiceReconnectScheduler());
  const stableTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Stops the app's own spoken line, which plays outside the voice engine. */
  const localLine = useRef<AbortController | null>(null);
  function stopLocalLine() {
    localLine.current?.abort();
    localLine.current = null;
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Synchronize live engine output when the saved reply mode changes.
  useEffect(() => {
    if (silentMode) {
      stopLocalLine();
      if (client.current instanceof LocalVoice) client.current.silence();
    }
    client.current?.setOutputMuted(speakerMutedRef.current || silentMode);
  }, [silentMode]);
  function stopSpeaking() {
    stopLocalLine();
    client.current?.silence();
  }
  /** Outcomes of tool calls that finished after their provider session closed. */
  const droppedTools = useRef<{ outcomes: VoiceRecoveryOutcome[]; publish?: () => void }>({
    outcomes: [],
  });
  const recentTurns = useRef<(VoiceAnswerSource & { role: "user" | "assistant"; text: string })[]>(
    [],
  );
  const causalGeneration = useRef<VoiceCausalGeneration | undefined>(undefined);
  const narrationAbort = useRef<AbortController | null>(null);
  const narrationPlayback = useRef<Promise<unknown> | null>(null);
  const narrationClosure = useRef<Promise<void>>(Promise.resolve());
  const retirementKeys = useRef(new Map<RealtimeVoice | LocalVoice, Set<string>>());
  function closeVoiceRuntime() {
    controller.current?.interruptDesktop();
    screenGuide.current?.dispose();
    screenGuide.current = undefined;
    stopLocalLine();
    const runtime = client.current;
    narrationAbort.current?.abort();
    const narration = narrationPlayback.current;
    runtime?.close();
    client.current = null;
    if (runtime) {
      const keys = retirementKeys.current.get(runtime);
      const closure = retireNarrationOutput(narrationAbort.current, narration, () =>
        runtime.retire(),
      );
      narrationClosure.current = closure;
      closeVoiceRuntimeEvidence(runtime, closure);
      void closure.catch(() => {
        /* Unconfirmed closure remains held. */
      });
      if (keys?.size) {
        for (const key of keys) recordVoiceGenerationClosure(key, closure);
        retirementKeys.current.delete(runtime);
      }
    }
  }
  function retainCausalGeneration(value: VoiceCausalGeneration) {
    const runtime = client.current;
    if (!runtime) throw new Error("The voice provider generation is unavailable.");
    registerVoiceGenerationRetirement(
      value.generationKey,
      () => value.retirementIdentity(),
      async () => {
        if (client.current === runtime) {
          close();
          await narrationClosure.current;
        } else {
          runtime.close();
          await runtime.retire();
        }
      },
      () => client.current === runtime && runtime.isOutputReady(),
    );
    associateVoiceGeneration(runtime, value.generationKey);
    const keys = retirementKeys.current.get(runtime) ?? new Set<string>();
    keys.add(value.generationKey);
    retirementKeys.current.set(runtime, keys);
    causalGeneration.current = value;
  }
  const activeHistoryBinding = useRef<VoiceHistoryBinding | undefined>(undefined);
  const [managementBinding, setManagementBinding] = useState<VoiceHistoryBinding>();
  const [managementSource, setManagementSource] = useState<{
    threadId: string;
    environmentId: string;
  }>();
  const [narrationGeneration, setNarrationGeneration] = useState<{
    runtime: RealtimeVoice | LocalVoice;
    generationKey: string;
    threadId: string;
    environmentId: string;
  }>();
  const managementIdle = status === "idle";
  useEffect(() => {
    let active = true;
    setManagementSource(undefined);
    if (!managementBinding || managementBinding.remote || managementIdle) return;
    void Promise.all([managementBinding.open(), managementBinding.environmentId?.()])
      .then(([history, environmentId]) => {
        if (active && environmentId && managementBinding.current?.() !== false)
          setManagementSource({ threadId: history.thread.id, environmentId });
      })
      .catch(() => {
        // History/operation feedback owns unavailable-source recovery.
      });
    return () => {
      active = false;
    };
  }, [managementBinding, managementIdle]);
  const managementCurrent = !managementIdle && managementBinding?.current?.() !== false;
  useAssistantControlSource(
    managementCurrent ? managementSource?.threadId : undefined,
    managementCurrent ? managementSource?.environmentId : undefined,
    "interactive",
    liveConversation,
  );
  const threadSummary = useRef("");
  const turnHistory = useRef<Promise<VoiceHistory | null> | undefined>(undefined);
  const historyBindings = useRef<VoiceHistoryBindings | null>(null);
  if (!historyBindings.current)
    historyBindings.current = new VoiceHistoryBindings(
      assistantRequest,
      undefined,
      captureLocalVoiceHistory,
    );
  function rememberTurn(role: "user" | "assistant", text: string, append = false) {
    if (role === "user") markAdmittedSpeech();
    transcriptStore.current?.record(
      role,
      text,
      append,
      role === "assistant" ? causalGeneration.current?.proof() : undefined,
    );
    if (role === "user") transcriptStore.current?.finish();
    const turns = recentTurns.current;
    if (append && turns[turns.length - 1]?.role === role) turns[turns.length - 1].text += text;
    else {
      const entry: (typeof turns)[number] = { role, text };
      turns.push(entry);
      void activeHistoryBinding.current
        ?.scope?.()
        .then((scope) => {
          // The Host may not know every project that is shown here, so it cannot name the turn's
          // projects. Such a turn counts only while nothing is hidden or locked.
          if (scope.complete) entry.projectIds = [...scope.projectIds];
          else {
            entry.unverifiedToolContext = true;
            entry.visibilityProjectIds = [...scope.projectIds];
          }
        })
        .catch(() => {});
    }
    recentTurns.current = turns.slice(-6);
    for (const turn of recentTurns.current) turn.text = turn.text.slice(-4000);
  }
  const realtime = settings.mode === "local" ? undefined : REALTIME[settings.mode];
  const wanted = narrationWanted(assistantSnapshot?.profile);
  const allowNarration = useEffectEvent((kind: string, eventId: string) => {
    const activity = assistantSnapshot?.activity?.find((item) => item.id === eventId);
    const eventType = narrationUpdateEvent(kind, eventId, activity?.kind);
    if (!eventType) return true;
    if (!shouldSpeakVoiceUpdate(settings, eventType)) return false;
    const sessionId = parseFollowedNarration(eventId)?.sessionId;
    const jobId = activity?.jobId;
    if (!sessionId && !jobId) return true;
    const source = ledger
      .entries()
      .slice()
      .reverse()
      .find(
        (entry) =>
          (sessionId && entry.sessionIds.includes(sessionId)) ||
          (jobId && entry.jobIds.includes(jobId)),
      );
    if (!source) return true;
    if (!voiceWorkVisible(source)) return false;
    // The ledger announces these job transitions already. Keep distinct problem notices.
    return !activity?.jobId || !["job.running", "job.done", "job.waiting"].includes(activity.kind);
  });
  useEffect(() => {
    setNarrationGeneration(undefined);
    const runtime = client.current;
    const source = managementSource;
    const history = activeHistoryBinding.current;
    if (status !== "live" || !runtime || !source || !history || history.remote) return;
    let active = true;
    const generationKey = crypto.randomUUID();
    const current = () =>
      client.current === runtime &&
      activeHistoryBinding.current === history &&
      history.current?.() !== false;
    // Narration belongs to the real connection. It does not invent an owner utterance
    // or open conversational/tool provenance before the owner has spoken.
    registerVoiceGenerationRetirement(
      generationKey,
      () => source,
      async () => {
        if (client.current === runtime) {
          closeFromEffect();
          await narrationClosure.current;
        } else {
          runtime.close();
          await runtime.retire();
        }
      },
      () => current() && runtime.isOutputReady(),
    );
    associateVoiceGeneration(runtime, generationKey);
    const keys = retirementKeys.current.get(runtime) ?? new Set<string>();
    keys.add(generationKey);
    retirementKeys.current.set(runtime, keys);
    void bindVoiceGeneration(generationKey, source)
      .then(() => {
        if (active && current()) setNarrationGeneration({ runtime, generationKey, ...source });
      })
      .catch((cause) => {
        if (active && current()) reportContextFailure(cause);
      });
    return () => {
      active = false;
    };
  }, [managementSource, status]);
  useEffect(() => {
    const source = managementSource;
    const narration = narrationGeneration;
    const runtime = client.current;
    if (
      !source ||
      !narration ||
      !runtime ||
      narration.runtime !== runtime ||
      narration.threadId !== source.threadId ||
      narration.environmentId !== source.environmentId ||
      !wanted ||
      !voiceAnnouncementsOpen({
        status,
        presence,
        muted,
        speakerMuted,
        holdAnnouncements: holdUpdates,
        phase,
      })
    )
      return;
    // Only OpenAI confirms playback of out-of-band narration.
    const receipts = realtime === "openai";
    const abort = new AbortController();
    narrationAbort.current = abort;
    const epoch = generation.current;
    let running = false;
    const current = () =>
      !abort.signal.aborted &&
      generation.current === epoch &&
      client.current === runtime &&
      narration.runtime === runtime &&
      (activeHistoryBinding.current?.current?.() ?? true);
    const pump = async () => {
      if (running || !current() || playbackRef.current) return;
      running = true;
      try {
        const request = (input: Parameters<typeof assistantRequest>[0]) =>
          assistantRequest(input, source.environmentId);
        const pending = await request({
          op: "narration.pending",
          threadId: source.threadId,
          generation: narration.generationKey,
        });
        if (!current()) return;
        const candidate = pending.narrationEvents?.[0];
        if (!candidate) return;
        const claimed = await request({
          op: "narration.claim",
          threadId: source.threadId,
          generation: narration.generationKey,
          eventId: candidate.eventId,
        });
        const event = claimed.narrationEvents?.[0];
        if (!claimed.narrationClaimed || !event) return;
        // A Host-reported stall shows on the session's work rows until the session ends.
        const followed = parseFollowedNarration(event.eventId);
        if (followed?.state === "stalled") ledger.markStalled(followed.sessionId);
        else if (followed) ledger.clearStalled(followed.sessionId);
        let played = false;
        let queued = false;
        const covered = narrationDedupe.desktopCovers(event.eventId);
        const handed = !covered && narrationDedupe.desktopHandedOff(event.eventId);
        if (!allowNarration(event.kind, event.eventId)) {
          // Settle without a playback receipt. Do not replay after a preference change.
        } else if (covered || handed) {
          // The work ledger already played this session event, or handed it to a provider
          // without receipts: settle without speaking again.
        } else if (current()) {
          if (runtime instanceof RealtimeVoice && !receipts) {
            // No playback receipt exists for this provider: the model relays the claimed text
            // through the status update path and the event settles as delivery-unknown, never
            // as played history.
            queued = runtime.speak(event.text);
          } else if (runtime instanceof RealtimeVoice) {
            const output = runtime.speakWithReceipt(event.text, event.eventId, abort.signal);
            narrationPlayback.current = output;
            const receipt = await output;
            if (narrationPlayback.current === output) narrationPlayback.current = null;
            played = receipt.status === "played" && current();
          } else {
            const output = new Promise<boolean>((resolve) => {
              const finish = (result: boolean) => {
                clearTimeout(timer);
                abort.signal.removeEventListener("abort", cancel);
                resolve(result);
              };
              const cancel = () => {
                runtime.silence();
                finish(false);
              };
              const timer = setTimeout(() => finish(false), 60000);
              abort.signal.addEventListener("abort", cancel, { once: true });
              if (!runtime.speak(event.text, false, () => finish(true))) finish(false);
            });
            narrationPlayback.current = output;
            played = await output;
            if (narrationPlayback.current === output) narrationPlayback.current = null;
            played = played && current();
          }
        }
        await request({
          op: "narration.settle",
          threadId: source.threadId,
          generation: narration.generationKey,
          eventId: event.eventId,
          state: settleHostNarration(
            narrationDedupe,
            event.eventId,
            covered
              ? "covered"
              : handed
                ? "handed"
                : played
                  ? "played"
                  : queued
                    ? "queued"
                    : "unplayed",
          ),
        });
      } catch {
        // Pending receipts remain durable and are never replayed after an unknown outcome.
      } finally {
        running = false;
      }
    };
    void pump().catch(() => {});
    const timer = setInterval(() => void pump().catch(() => {}), 15000);
    return () => {
      abort.abort();
      if (narrationAbort.current === abort) narrationAbort.current = null;
      clearInterval(timer);
    };
  }, [
    managementSource,
    narrationGeneration,
    status,
    wanted,
    presence,
    muted,
    speakerMuted,
    holdUpdates,
    phase,
    realtime,
    narrationDedupe,
    ledger,
  ]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- A session that runs another turn starts a new event, so marks of its earlier finish or failure must not cover the next one.
  useEffect(() => {
    for (const session of props.sessions)
      if (session.busy) narrationDedupe.sessionRestarted(session.id);
  }, [props.sessions, narrationDedupe]);
  const announce = useVoiceWorkAnnouncements({
    ledger,
    sessions: props.sessions,
    jobs: assistantSnapshot?.jobs,
    projects: props.projects,
    open:
      voiceAnnouncementsOpen({
        status,
        presence,
        muted,
        speakerMuted,
        holdAnnouncements: holdUpdates,
        phase,
        playback,
      }) &&
      !choice &&
      !jobReview,
    status: voiceSessionStatus,
    speakUpdate: (event) => shouldSpeakVoiceUpdate(settings, event),
    deliver: (update) => {
      // The Host narrated this session event while the update waited: it is already heard.
      if (narrationDedupe.hostCovers(update.keys)) return true;
      const runtime = client.current;
      if (!runtime || !voiceDisclosureCurrent()) return false;
      // Only a playback receipt proves the owner heard it, so only that covers the Host event.
      const heard = () => narrationDedupe.desktopSpoke(update.keys);
      if (!(runtime instanceof RealtimeVoice)) return runtime.speak(update.speech, false, heard);
      // No receipt exists on this path: the accepted hand-off is what keeps the Host's later
      // followed-work event from being spoken a second time.
      const handOff = () => narrationDedupe.desktopQueued(update.keys, runtime.speak(update.data));
      if (realtime !== "openai" || !runtime.isOutputReady()) return handOff();
      void runtime
        .speakWithReceipt(update.speech, update.id)
        .then((receipt) => {
          if (receipt.status === "played") heard();
          else if (receipt.status === "unavailable") handOff();
        })
        .catch(() => {});
      return true;
    },
    skip: (entry) => silentMode || !voiceWorkVisible(entry),
  });
  const sequence = useRef(0);
  const consumedSequence = useRef(0);
  const sideRequest = useRef<AbortController | null>(null);
  const history = useRef(
    new Map<string, { role: string; text: string; projectIds?: readonly string[] }[]>(),
  );
  const shellTarget = voiceTarget(props.activeId, pinned, props.sessions);
  const target = useSession(open ? shellTarget?.id : undefined) ?? shellTarget;
  const findSession = (id: string | undefined) =>
    liveSessions.current.find((item) => item.id === id) ??
    latest.current.sessions.find((item) => item.id === id);
  const currentTarget = () => findSession(pinnedRef.current ?? latest.current.activeId);
  const canChangeCompanionView = useStableCallback(
    () => open && status === "live" && turnCaptured.current && voiceDisclosureCurrent(),
  );
  const changeCompanionView = useStableCallback((input: Record<string, unknown>) => {
    if (!canChangeCompanionView()) throw new Error("There is no active voice conversation.");
    const parsed = VoiceCompanionViewInput.safeParse(input);
    if (!parsed.success) throw new Error("Choose fullscreen, window or mini.");
    const { mode } = parsed.data;
    if (mode === "mini" && (choice || jobReview))
      throw new Error(
        "Answer the open question or finish reviewing the jobs before switching to Mini.",
      );
    // The next tool in this turn can immediately present into the mounted full-screen view.
    flushSync(() => {
      if (mode === "fullscreen") {
        enterFullScreen();
      } else {
        if (detached) dock();
        setCompact(mode === "mini");
        exitFullScreen();
      }
    });
    if (
      mode === "fullscreen"
        ? panel.current?.hasAttribute("data-full-screen") !== true
        : !panel.current ||
          panel.current.hasAttribute("data-full-screen") ||
          panel.current.hasAttribute("data-compact") !== (mode === "mini")
    )
      throw new Error("The requested voice view has not been confirmed.");
    return { action: voiceCompanionViewTool.name, status: "completed" as const, mode };
  });
  const openWorkDestination = useStableCallback(
    (target: VoiceWorkDestination, revision: number) => {
      if (revision !== turnRevision.current || !voiceDisclosureCurrent())
        throw new Error("The voice turn changed before the destination opened.");
      flushSync(() => {
        setWorkDestination({ revision, target });
        setHiddenResults(undefined);
        setWorkPanelRequest((request) => request + 1);
      });
    },
  );
  const findMountedDestination = useStableCallback(
    (attribute: string, id: string, inVoice: boolean, projectPath?: string) => {
      const root = inVoice ? workPanel.current : document;
      return Boolean(
        root &&
        [...root.querySelectorAll<HTMLElement>(`[${attribute}]`)].some(
          (element) =>
            element.getAttribute(attribute) === id &&
            (!projectPath ||
              pathKey(element.dataset.sessionProject ?? "") === pathKey(projectPath)) &&
            (!projectPath ||
              element.querySelector<HTMLElement>("[data-session-drop]")?.dataset.sessionDrop ===
                id) &&
            !element.closest("[hidden], [aria-hidden='true']"),
        ),
      );
    },
  );
  const applyWorkspaceSurface = useStableCallback((surface: unknown) => {
    const inVoice = panel.current?.hasAttribute("data-full-screen") === true;
    if (surface === "project" && inVoice) flushSync(exitFullScreen);
    if (surface === "voice" && !inVoice) flushSync(enterFullScreen);
    return panel.current?.hasAttribute("data-full-screen") === true;
  });
  /** The renderer is loaded before the commit, so this checks what the drawer actually painted. */
  const presentedVersionShown = useStableCallback((version: number) =>
    Boolean(
      workPanel.current &&
      !workPanel.current.hidden &&
      livePresentedVersion.current === version &&
      workPanel.current.querySelector(`[data-voice-presented-version="${version}"]`),
    ),
  );
  /**
   * A presented button is an owner press on a registered action. It runs through the same
   * workspace executor as a spoken call, with today's authority, locks and approvals, and only
   * while the view that drew it is still the one on screen.
   */
  const runPresentedAction = useStableCallback(
    async (version: number, button: VoicePresentedActionButton) => {
      const origin = presentedOrigin.current;
      const current = () =>
        Boolean(
          origin &&
          status === "live" &&
          generation.current === origin.generation &&
          turnRevision.current === origin.revision &&
          scopeRef.current === origin.global &&
          voiceDisclosureCurrent() &&
          presentedVersionShown(version),
        );
      if (!origin || !latest.current.workspace || !current())
        throw new VoicePresentedViewChanged(t("This view changed. Ask for it again."));
      const {
        family = "workspace",
        action,
        input,
        projectPath,
        sessionId,
        accountId,
      } = VoicePresentedActionButtonSchema.parse(button);
      // A draft shown by the assistant cannot turn a button press into a send.
      if (family === "workspace" && action === "workspace.sessions.create" && input.submit === true)
        throw new Error("Create a draft first. Send it from the session.");
      const targets = { projectPath, sessionId, accountId };
      if (family === "workspace" && Object.values(targets).some((value) => value !== undefined))
        throw new Error("Put workspace targets in the action input.");
      const catalog = (await thisController().execute(
        "app_tools_list",
        { family, query: action, ...targets },
        current,
      )) as {
        tools: {
          family: string;
          action: string;
          requiresProject?: boolean;
          inputSchema: { properties?: Record<string, unknown> };
          annotations?: { readOnlyHint?: boolean };
        }[];
      };
      if (!current())
        throw new VoicePresentedViewChanged(t("This view changed. Ask for it again."));
      const tool = catalog.tools.find(
        (entry) => entry.family === family && entry.action === action,
      );
      if (!tool || action === presentVoiceResultTool.name)
        throw new Error("This action is no longer available.");
      if (tool.requiresProject && !projectPath)
        throw new Error("Choose the action's project first.");
      const workspaceNavigation = [
        "workspace.sessions.open",
        "workspace.projects.select",
        "workspace.views.open",
        "workspace.views.close",
        "workspace.usage.open",
        "workspace.conversation_tools.open",
        "workspace.voice.set_view",
      ].includes(action);
      const declaresRequestId = Object.prototype.hasOwnProperty.call(
        tool.inputSchema.properties ?? {},
        "requestId",
      );
      const effect =
        family === "workspace"
          ? !workspaceNavigation && declaresRequestId
          : tool.annotations?.readOnlyHint !== true;
      const key = effect
        ? voicePresentedRequestKey({ label: button.label, family, action, input, ...targets })
        : undefined;
      const requestId = (key && presentedEffectIds.current.get(key)) || crypto.randomUUID();
      if (key) presentedEffectIds.current.set(key, requestId);
      const result = await realtimeTool(
        "app_tool_call",
        {
          family,
          action,
          requestId,
          ...targets,
          input: {
            ...(family === "workspace" && action === "workspace.sessions.open"
              ? { surface: "project" }
              : {}),
            ...input,
            ...(family !== "workspace" &&
            tool.annotations?.readOnlyHint !== true &&
            input.requestId === undefined &&
            declaresRequestId
              ? { requestId }
              : {}),
          },
        },
        origin.generation,
        current,
        undefined,
        "press",
      );
      const receipt = result as
        | {
            status?: unknown;
            state?: unknown;
            error?: unknown;
            operation?: { state?: unknown; error?: unknown };
          }
        | undefined;
      const outcome = receipt?.operation?.state ?? receipt?.state ?? receipt?.status;
      const failure = receipt?.error ?? receipt?.operation?.error;
      if (
        typeof failure === "string" ||
        ["failed", "cancelled", "rejected", "refused", "uncertain", "unknown"].includes(
          String(outcome),
        )
      )
        throw new Error(
          typeof failure === "string"
            ? failure
            : "The action did not return a verified result. Check its status before retrying.",
        );
      return voicePresentedActionResponse(
        outcome,
        result,
        current() && !effect && !workspaceNavigation,
      );
    },
  );
  const openConversationTools = useStableCallback(
    async (input: Record<string, unknown>, current: () => boolean = () => true) => {
      const workspace = latest.current.workspace;
      if (!workspace || !canChangeCompanionView())
        throw new Error("Conversation Tools are unavailable in this voice turn.");
      if (
        Object.keys(input).some(
          (key) => !["projectPath", "sessionId", "tab", "surface"].includes(key),
        ) ||
        (input.projectPath !== undefined && typeof input.projectPath !== "string") ||
        (input.sessionId !== undefined && typeof input.sessionId !== "string") ||
        (input.surface !== undefined &&
          !voiceWorkspaceSurface.enum.includes(String(input.surface))) ||
        !["devices", "browser", "servers", "logs", "resources"].includes(String(input.tab))
      )
        throw new Error("Choose a valid Conversation Tool and target.");
      const revision = turnRevision.current;
      const sessionId =
        typeof input.sessionId === "string" ? input.sessionId : turnSessionId.current;
      const projectPath =
        typeof input.projectPath === "string"
          ? input.projectPath
          : typeof input.sessionId === "string"
            ? findSession(sessionId)?.cwd
            : turnProjectPath.current;
      if (
        !sessionId ||
        !projectPath ||
        (input.sessionId === undefined && pathKey(projectPath) !== pathKey(turnProjectPath.current))
      )
        throw new Error("Which session in that project should show Conversation Tools?");
      if (!turnAllowedProjectPaths.current.some((path) => pathKey(path) === pathKey(projectPath)))
        throw new Error("That project is outside this voice turn's scope.");
      const opened = await workspace.execute("workspace.sessions.open", {
        sessionId,
        projectPath,
        requestId: crypto.randomUUID(),
      });
      if (opened.status !== "accepted" && opened.status !== "completed")
        throw new Error(opened.error ?? "The requested session did not open.");
      if (
        !current() ||
        revision !== turnRevision.current ||
        !voiceDisclosureCurrent() ||
        isProjectLocked(projectPath)
      )
        throw new Error("The voice turn or project scope changed before the tool opened.");
      const state = await requestToolsUi(
        { sessionId, cwd: projectPath, title: findSession(sessionId)?.title ?? sessionId },
        "ui.tools.open",
        { tab: input.tab, placement: "right" },
      );
      if (!current() || revision !== turnRevision.current || !canChangeCompanionView())
        return {
          action: voiceConversationTools.name,
          status: "accepted" as const,
          projectPath,
          sessionId,
        };
      const mounted = state.panels.find(
        (item) =>
          item.id === state.openedPanelId && item.tab === input.tab && item.mounted && item.visible,
      );
      const inVoice = applyWorkspaceSurface(input.surface);
      if (
        mounted &&
        inVoice &&
        latest.current.onWorkspaceOutlet &&
        mounted.presentation !== "detached"
      )
        openWorkDestination({ kind: "tools", panelId: mounted.id, projectPath }, revision);
      const confirmed =
        mounted &&
        ((mounted.presentation === "detached" &&
          (input.surface === undefined || input.surface === "auto")) ||
          findMountedDestination("data-tools-pane-id", mounted.id, inVoice));
      return {
        action: voiceConversationTools.name,
        status: confirmed ? ("completed" as const) : ("accepted" as const),
        projectPath,
        sessionId,
      };
    },
  );
  const controller = useRef<ReturnType<typeof createVoiceController> | null>(null);
  const windowWorkspaceTools = () => {
    const inCall = canChangeCompanionView();
    return [
      ...(latest.current.workspace?.tools ?? []),
      ...(inCall
        ? [voiceCompanionViewTool, voiceReplyModeTool, presentedCatalogTool, presentVoiceResultTool]
        : []),
      ...(latest.current.workspace && inCall ? [voiceConversationTools] : []),
    ];
  };
  if (!controller.current)
    controller.current = createVoiceController(() => ({
      getScope: () =>
        (turnCaptured.current ? turnGlobalScope.current && scopeRef.current : scopeRef.current)
          ? "global"
          : "project",
      getProjects: () =>
        (
          latest.current.projects ??
          (latest.current.workspace
            ? []
            : [
                {
                  path: turnCaptured.current
                    ? turnProjectPath.current
                    : (currentTarget()?.cwd ?? ""),
                },
              ])
        ).filter(
          (project) =>
            !isProjectLocked(project.path) &&
            (!turnCaptured.current ||
              turnAllowedProjectPaths.current.some(
                (path) => pathKey(path) === pathKey(project.path),
              )) &&
            ((turnCaptured.current
              ? turnGlobalScope.current && scopeRef.current
              : scopeRef.current) ||
              project.path ===
                (turnCaptured.current
                  ? turnProjectPath.current
                  : (currentTarget()?.cwd ?? latest.current.projectPath))),
        ),
      getSessions: () => [
        ...latest.current.sessions.filter(
          (item) => !liveSessions.current.some((live) => live.id === item.id),
        ),
        ...liveSessions.current,
      ],
      getProjectPath: () =>
        turnCaptured.current
          ? turnProjectPath.current
          : (latest.current.projectPath ?? currentTarget()?.cwd ?? ""),
      getTargetId: () => (turnCaptured.current ? turnSessionId.current : currentTarget()?.id),
      getThreadId: () =>
        turnHistory.current?.then((value) => value?.thread.id).catch(() => undefined),
      causalContext: () => causalGeneration.current?.tool() ?? Promise.resolve(undefined),
      causalContextUncertified: () => causalGeneration.current?.uncertified(),
      invalidateCausalContext: async () => {
        await causalGeneration.current?.invalidate("unverified-tool");
      },
      workspace: {
        tools: windowWorkspaceTools(),
        execute: async (action, input, current = () => true) => {
          if (!current()) throw new Error("This view changed. Ask for it again.");
          if (action === presentedCatalogTool.name) {
            if (!canChangeCompanionView()) throw new Error("There is no active voice turn.");
            return describePresentedCatalog(input);
          }
          if (action === voiceCompanionViewTool.name) return changeCompanionView(input);
          if (action === voiceReplyModeTool.name) return changeReplyMode(input);
          if (action === voiceConversationTools.name) return openConversationTools(input, current);
          if (action === presentVoiceResultTool.name) {
            if (!canChangeCompanionView())
              throw new Error("There is no active voice turn to show this result in.");
            const parsed = VoicePresentedResultSchema.safeParse(input);
            if (!parsed.success)
              throw new Error(
                `This result cannot be displayed. ${presentedResultProblems(parsed.error)}`,
              );
            const origin = {
              revision: turnRevision.current,
              generation: generation.current,
              global: scopeRef.current,
            };
            // Load the renderer first, so the commit below can paint it at once.
            await preloadPresentedAnswer();
            if (
              !canChangeCompanionView() ||
              origin.revision !== turnRevision.current ||
              origin.generation !== generation.current ||
              origin.global !== scopeRef.current
            )
              throw new Error("There is no active voice turn to show this result in.");
            const version = ++presentedVersion.current;
            flushSync(() => {
              enterFullScreen();
              livePresentedVersion.current = version;
              presentedOrigin.current = origin;
              presentedEffectIds.current.clear();
              setPresentedResult({ version, result: parsed.data });
              setWorkDestination(undefined);
              setHiddenResults(undefined);
              setWorkPanelRequest((request) => request + 1);
            });
            // Completed only once this exact version is in the drawer the owner can see.
            const shown = presentedVersionShown(version);
            return { action, status: shown ? "completed" : "accepted", version, shown };
          }
          if (!latest.current.workspace) throw new Error("Workspace actions are unavailable.");
          if (
            ["workspace.views.open", "workspace.projects.select", "workspace.usage.open"].includes(
              action,
            ) &&
            canChangeCompanionView()
          ) {
            const revision = turnRevision.current;
            const result = await latest.current.workspace.execute(action, input);
            if (
              current() &&
              revision === turnRevision.current &&
              voiceDisclosureCurrent() &&
              panel.current?.hasAttribute("data-full-screen") &&
              (result.status === "completed" || result.status === "accepted")
            )
              applyWorkspaceSurface("project");
            return result;
          }
          if (action === "workspace.sessions.open" && canChangeCompanionView()) {
            if (
              input.surface !== undefined &&
              !voiceWorkspaceSurface.enum.includes(String(input.surface))
            )
              throw new Error("Choose the project workspace or fullscreen voice drawer.");
            const revision = turnRevision.current;
            const result = await latest.current.workspace.execute(action, input);
            if (
              !result.sessionId ||
              !result.projectPath ||
              (result.status !== "accepted" && result.status !== "completed")
            )
              return result;
            if (!current() || revision !== turnRevision.current || !canChangeCompanionView())
              return { ...result, status: "accepted" };
            const inVoice = applyWorkspaceSurface(input.surface);
            if (inVoice && latest.current.onWorkspaceOutlet)
              openWorkDestination(
                { kind: "session", sessionId: result.sessionId, projectPath: result.projectPath },
                revision,
              );
            return {
              ...result,
              status: findMountedDestination(
                "data-workspace-session-id",
                result.sessionId,
                inVoice,
                result.projectPath,
              )
                ? "completed"
                : "accepted",
            };
          }
          if (action === "workspace.usage.report" && canChangeCompanionView()) {
            const revision = turnRevision.current;
            const result = await latest.current.workspace.execute(action, input);
            const report = voiceUsageReportOf(result);
            if (!report) return result;
            // The read is async: a newer turn or an ended call must not receive this report.
            if (!current() || revision !== turnRevision.current || !canChangeCompanionView())
              return { ...result, shown: "not-shown" };
            const inVoice = panel.current?.hasAttribute("data-full-screen") === true;
            flushSync(() => {
              setUsageReport({ revision, report, lock: getGroupLockView() });
              setWorkDestination(undefined);
              setHiddenResults(undefined);
              setWorkPanelRequest((request) => request + 1);
            });
            // Only a full-screen call has the drawer; elsewhere the report waits for this turn's fullscreen.
            return {
              ...result,
              shown:
                inVoice && workPanel.current && !workPanel.current.hidden
                  ? "mounted"
                  : "waiting-for-fullscreen",
            };
          }
          const submission = action === "workspace.sessions.submit";
          const creation = action === "workspace.sessions.create" && input.submit === true;
          const brief = submission ? input.text : creation ? input.prompt : undefined;
          if (typeof brief !== "string" || !turnCaptured.current)
            return latest.current.workspace.execute(action, input);
          const revision = turnRevision.current;
          const before =
            submission && typeof input.sessionId === "string"
              ? findSession(input.sessionId)
              : undefined;
          const previousTurnId = before && currentExecutionTools(before.blocks).turnId;
          const result = await latest.current.workspace.execute(action, input);
          if (
            revision === turnRevision.current &&
            result.status === "accepted" &&
            result.sessionId &&
            result.projectPath &&
            ((submission &&
              before?.id === result.sessionId &&
              pathKey(before.cwd) === pathKey(result.projectPath) &&
              result.accepted === true) ||
              (creation && result.submitted === true))
          ) {
            setVoiceSubmittedWork({
              revision,
              sessionId: result.sessionId,
              cwd: result.projectPath,
              text: brief.trim(),
              previousTurnId,
            });
          }
          return result;
        },
      },
      ensureToolSession: latest.current.ensureToolSession,
    }));
  function currentSpeechTarget(): SpeechTarget {
    const session = currentTarget();
    const projectPath = session?.cwd ?? latest.current.projectPath ?? "";
    const projectPaths = (
      scopeRef.current
        ? (latest.current.projects?.map((project) => project.path) ?? [projectPath])
        : [projectPath]
    ).filter((path) => path && !isProjectLocked(path));
    return {
      sessionId: session?.id,
      projectPath,
      projectPaths: Object.freeze([...new Set(projectPaths)]),
      globalScope: scopeRef.current,
      historyBinding: captureHistoryBinding(scopeRef.current, projectPath, projectPaths),
      historySessionId: captureVoiceHistorySession(session, projectPath, scopeRef.current),
    };
  }
  function captureHistoryBinding(
    global: boolean,
    path: string,
    paths: readonly string[] = [path],
  ): VoiceHistoryBinding {
    return scopedVoiceHistory(
      historyBindings.current!.capture(global, path),
      global,
      paths,
      () => latest.current.projects?.map((project) => project.path),
      (path) => isProjectLocked(path),
      projectsConcealed,
    );
  }
  /** Shows the load notice and keeps the real cause in the console for diagnosis. */
  function historyLoadFailed(cause: unknown) {
    console.warn("Voice conversation history could not be loaded", cause);
    setHistoryNotice(t("Conversation history could not be loaded."));
  }
  /** A load notice belongs to the attempt that failed; a pending save notice stays. */
  function clearHistoryLoadNotice() {
    const loadFailed = t("Conversation history could not be loaded.");
    setHistoryNotice((notice) => (notice === loadFailed ? "" : notice));
  }
  /** History open failed before anything was recorded: reopen it, then flush pending writes. */
  function retryHistoryLoad() {
    const binding = activeHistoryBinding.current;
    if (!binding) return;
    setHistoryNotice("");
    void binding.open().then(
      (stored) => {
        if (activeHistoryBinding.current !== binding) return;
        threadSummary.current = stored.thread.summary;
        void transcriptStore.current
          ?.retry()
          .catch(() => setError(t("Conversation was not saved. Retry.")));
      },
      (cause) => {
        if (activeHistoryBinding.current === binding) historyLoadFailed(cause);
      },
    );
  }
  const historyMissing = historyNotice === t("Conversation history could not be loaded.");
  /** The Host may only be restarting; a failed automatic try keeps the notice as it is. */
  const reloadHistory = useEffectEvent(() => {
    const binding = activeHistoryBinding.current;
    if (!binding) return;
    void binding.open().then(
      (stored) => {
        if (activeHistoryBinding.current !== binding) return;
        clearHistoryLoadNotice();
        threadSummary.current = stored.thread.summary;
        void transcriptStore.current
          ?.retry()
          .catch(() => setError(t("Conversation was not saved. Retry.")));
      },
      () => {},
    );
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- While the history notice shows, load it again whenever a Host comes back, for example after an update.
  useEffect(
    () => (historyMissing ? subscribeRemoteRecovered(() => reloadHistory()) : undefined),
    [historyMissing],
  );
  function captureSpeech() {
    const snapshot = currentSpeechTarget();
    snapshot.addressed =
      wokenByPhrase.current || pushToTalkHeld.current || loadVoiceSettings().manualTurnEnd === true;
    return snapshot;
  }
  function captureTurn(snapshot: SpeechTarget) {
    turnAddressed.current = snapshot.addressed === true;
    turnHistorySession.current = snapshot.historySessionId;
    wokenByPhrase.current = false;
    talkerView.clearLeftAlone();
    screenGuide.current?.dispose();
    screenGuide.current = undefined;
    turnRevision.current++;
    ownerSpeech.current = "";
    const revision = turnRevision.current;
    setVoiceResultTurn({ revision, since: monotonicNow() });
    setUsageReport(undefined);
    setVoiceSubmittedWork(undefined);
    const global = snapshot.globalScope ?? scopeRef.current;
    const binding =
      snapshot.historyBinding ??
      captureHistoryBinding(global, snapshot.projectPath, snapshot.projectPaths);
    activeHistoryBinding.current = binding;
    setManagementBinding(binding);
    const selected = binding.open();
    turnHistory.current = selected;
    transcriptStore.current?.bindPending(
      async () => (await binding.open()).thread,
      snapshot.historySessionId,
      binding.request,
    );
    void selected
      .then((value) => {
        if (revision !== turnRevision.current || !value) return;
        setHistoryNotice("");
        threadSummary.current = value.thread.summary;
        const key = global ? "global" : snapshot.projectPath;
        if (!history.current.has(key))
          history.current.set(key, voiceThreadSeed(value.thread, value.messages));
      })
      .catch((cause) => {
        if (revision === turnRevision.current) historyLoadFailed(cause);
      });
    turnCaptured.current = true;
    turnSessionId.current = snapshot.sessionId;
    turnProjectPath.current = snapshot.projectPath;
    turnAllowedProjectPaths.current = Object.freeze([
      ...(snapshot.projectPaths ?? [snapshot.projectPath]),
    ]);
    turnGlobalScope.current = global;
    controller.current!.captureTurn(global ? "global" : "project");
  }
  function stopCapture(next: typeof status, preserveDrafts = false) {
    if (next !== "reconnecting") {
      droppedTools.current = { outcomes: [] };
      talker.end();
    }
    setVoiceResultTurn(undefined);
    setPresentedResult(undefined);
    livePresentedVersion.current = undefined;
    setUsageReport(undefined);
    setVoiceSubmittedWork(undefined);
    setLastAdmittedSpeechAt(null);
    lastDeliveredAssistant.current = "";
    manualPresenceCapture.current = false;
    checkingTalkPresence.current = false;
    if (!preserveDrafts) {
      cancelJobReview();
      releaseChoice();
    } else if (pendingChoice.current?.projectChoice) releaseChoice();
    transcriptStore.current?.finish();
    clearTimeout(stableTimer.current);
    reconnect.cancel();
    generation.current++;
    turnCaptured.current = false;
    sequence.current++;
    sideRequest.current?.abort();
    sideRequest.current = null;
    closeVoiceRuntime();
    talker.disconnected();
    audioLevel.current = 0;
    setPlayback(false);
    setSpeechLostInLiveCall(false);
    setStatus(next);
    setPhase("listening");
    clearHistoryLoadNotice();
  }
  function stopTo(next: "sleeping" | "ready") {
    stopCapture(next);
    setMuted(false);
  }
  function close() {
    droppedTools.current = { outcomes: [] };
    talker.end();
    setVoiceResultTurn(undefined);
    setPresentedResult(undefined);
    livePresentedVersion.current = undefined;
    setUsageReport(undefined);
    setVoiceSubmittedWork(undefined);
    invalidateFeatureHosts();
    setLastAdmittedSpeechAt(null);
    lastDeliveredAssistant.current = "";
    manualPresenceCapture.current = false;
    checkingTalkPresence.current = false;
    cancelJobReview();
    releaseChoice();
    transcriptStore.current?.finish();
    clearTimeout(stableTimer.current);
    reconnect.reset();
    recoveryLog.reset();
    recentTurns.current = [];
    unansweredTurn.current = "";
    lostSpeech.current = false;
    generation.current++;
    turnCaptured.current = false;
    sequence.current++;
    sideRequest.current?.abort();
    sideRequest.current = null;
    closeVoiceRuntime();
    history.current.clear();
    setPlayback(false);
    setSpeechLostInLiveCall(false);
    setStatus("idle");
    setMuted(false);
    setMessage("");
    setTranscript("");
    setPhase("listening");
    clearHistoryLoadNotice();
  }
  // Audio configuration owns the connection. Workspace navigation and scope only
  // change the target of future speech; an in-progress utterance retains its capture.
  const connection = JSON.stringify({
    ...(settings.mode === "local" ? voiceRuntimeSettings(settings) : {}),
    mode: settings.mode,
    speaker: settings.mode === "local" ? undefined : settings.speakers[settings.mode],
    language: languageLock,
  });
  const connected = useRef(connection);
  useEffect(() => {
    if (connected.current === connection) return;
    connected.current = connection;
    closeFromEffect();
  }, [connection]);
  const reconnectForSettings = useEffectEvent((voice: RealtimeVoice) => {
    // Closing drops these words, so the owner is asked to repeat them after the reconnect.
    if (voice.closingLosesSpeech) lostSpeech.current = true;
    recoverRealtime("openai", "settings", "settings");
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Applies conversation settings to the open call, after the effect above closed a call that needs a new connection.
  useEffect(() => {
    const options = {
      turnEndSilence: settings.turnEndSilence,
      allowBargeIn: settings.allowBargeIn,
      removeFillers: settings.removeFillers,
      manualTurnEnd: settings.manualTurnEnd,
    };
    if (client.current instanceof RealtimeVoice) {
      const configured = client.current.configureConversation({
        ...options,
        experimentalSemanticVad:
          settings.mode === "openai" &&
          settings.manualTurnEnd !== true &&
          settings.experimentalSemanticVad === true,
      });
      // OpenAI turn detection is fixed when a connection opens. Reconnecting at once applies it and
      // also ends the continuous microphone stream as soon as the owner turns it off.
      if (configured === false) reconnectForSettings(client.current);
    } else client.current?.configureConversation(options);
  }, [
    settings.turnEndSilence,
    settings.allowBargeIn,
    settings.removeFillers,
    settings.manualTurnEnd,
    settings.mode,
    settings.experimentalSemanticVad,
  ]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep the live capture on the saved microphone; a switch swaps the stream without ending the call.
  useEffect(() => {
    void client.current?.switchMicrophone(settings.microphoneId).catch(() => {});
  }, [settings.microphoneId]);
  function dismiss() {
    close();
    setFullScreen(false);
    returnFocus.current = true;
    setOpen(false);
  }
  function exitFullScreen() {
    setFullScreen(false);
    compactToggle.current?.focus();
  }
  function closeWorkPanel() {
    setHiddenResults(voiceResultTurn?.revision);
    workPanelToggle.current?.focus();
  }
  const workspaceOverlay = useOverlay(
    panel,
    fullScreen,
    fullScreen
      ? () => {
          if (workPanelToggle.current?.getAttribute("aria-expanded") === "true") closeWorkPanel();
          else exitFullScreen();
        }
      : undefined,
    open && !detached,
    undefined,
    false,
    !fullScreen,
  );
  useLayoutEffect(() => {
    // The first-run persona dialog owns focus while it is open.
    if (open)
      (compact
        ? compactToggle.current
        : panel.current?.querySelector<HTMLButtonElement>("[data-voice-start]")
      )?.focus();
    else if (returnFocus.current) {
      launcher.current?.focus();
      returnFocus.current = false;
    }
  }, [open]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- A native floating window must not outlive the companion it mirrors.
  useEffect(() => {
    // A reloaded page lost the session a floating window was mirroring.
    if (hasNativeWindows()) void closeVoiceOverlay().catch(() => undefined);
    return () => {
      if (hasNativeWindows()) void closeVoiceOverlay().catch(() => undefined);
    };
  }, []);
  useEffect(
    () => () => {
      clearTimeout(stableTimer.current);
      reconnect.cancel();
      generation.current++;
      sideRequest.current?.abort();
      transcriptStore.current?.finish();
      closeVoiceRuntime();
    },
    [reconnect],
  );
  /**
   * Ledger entries follow tool-activity visibility: hidden or locked projects never reach the
   * model, the list or speech, and entries without a project appear only in Global scope.
   */
  function voiceWorkVisible(entry: Pick<VoiceWorkEntry, "projectPath">) {
    const current = currentTarget()?.cwd ?? latest.current.projectPath ?? "";
    if (!entry.projectPath) return scopeRef.current;
    const path = entry.projectPath;
    return (
      !isProjectLocked(path) &&
      (latest.current.projects ?? [{ path: current }]).some(
        (project) => pathKey(project.path) === pathKey(path),
      ) &&
      (scopeRef.current || pathKey(path) === pathKey(current))
    );
  }
  function voiceDisclosureCurrent() {
    return activeHistoryBinding.current?.current?.() ?? true;
  }
  function reportContextFailure(cause: unknown) {
    // An incomplete directory limits causal provenance; it is not a failed
    // transcript write. Real source/receipt errors and retry failures stay visible.
    if (cause instanceof VoiceContextScopeUnavailable) return;
    setHistoryNotice(
      voiceError(cause, t("The voice question context could not be verified for saving.")),
    );
  }
  function changeReplyMode(input: Record<string, unknown>) {
    const parsed = VoiceReplyModeInput.safeParse(input);
    if (!parsed.success) throw new Error("Choose silent, auto or always.");
    if (!saveVoiceSettingsPatch({ replyMode: parsed.data.mode }))
      throw new Error("The setting could not be saved.");
    return { status: "completed", mode: parsed.data.mode };
  }
  function interceptSpeech(text: string) {
    if (!voiceDisclosureCurrent()) return true;
    if (emergencyStop(text)) return true;
    const pause = voicePauseKind(text);
    if (pause) {
      if (pause === "stop") {
        controller.current?.interruptDesktop();
        stopTalkerWork();
      } else talker.hold();
      markAdmittedSpeech();
      if (!pendingChoice.current && !pendingJobs.current) {
        sequence.current++;
        sideRequest.current?.abort();
        sideRequest.current = null;
      }
      if (client.current instanceof RealtimeVoice) client.current.pause();
      else client.current?.silence();
      setPhase("listening");
      setTranscript(text);
      return true;
    }
    return false;
  }
  /** Ends what the assistant runs for the owner. An ending they did not expect is still told. */
  function stopTalkerWork() {
    const epoch = generation.current;
    const shown = (stopped: Awaited<ReturnType<typeof talker.stop>>) => {
      // Nothing is said, so the panel shows it. An ending with an id comes as a notice instead.
      if (stopped.status !== "stopped" || stopped.id) return;
      if (generation.current === epoch && !sideRequest.current) setMessage(t("Stopped."));
    };
    void talker.stop({ quiet: true }).then(shown, (cause) => {
      if (mounted.current)
        setError(voiceError(cause, t("The stop request could not be confirmed. Check the Room.")));
    });
  }
  function reply(text: string, append = false, onDelivered?: () => void) {
    if (!voiceDisclosureCurrent()) return;
    const epoch = generation.current,
      turn = sequence.current,
      binding = activeHistoryBinding.current;
    setReplyId(undefined);
    setMessage((current) => (append && current ? `${current} ${text}` : text));
    if (loadVoiceSettings().replyMode === "silent") {
      lastDeliveredAssistant.current = append ? `${lastDeliveredAssistant.current} ${text}` : text;
      // Keep completed text replies in context. Progress and notices have no exchange callback.
      if (onDelivered) {
        rememberTurn("assistant", text, append);
        onDelivered();
      }
      return;
    }
    const delivered = () => {
      if (
        generation.current !== epoch ||
        sequence.current !== turn ||
        activeHistoryBinding.current !== binding ||
        !voiceDisclosureCurrent()
      )
        return;
      lastDeliveredAssistant.current = append ? `${lastDeliveredAssistant.current} ${text}` : text;
      rememberTurn("assistant", text, append);
      transcriptStore.current?.finish();
      onDelivered?.();
    };
    const accepted =
      client.current instanceof LocalVoice
        ? client.current.speak(text, append, delivered)
        : client.current?.speak(text, append);
    if (!accepted && !append)
      setError(t("No local voice is available for this language. The reply is shown here."));
  }
  useEffect(() => {
    if (!open) return;
    const clamp = () => {
      const rect = panel.current?.getBoundingClientRect();
      if (rect)
        setPosition(
          clampVoicePosition(
            rect.x,
            rect.y,
            rect.width,
            rect.height,
            window.innerWidth,
            window.innerHeight,
          ),
        );
    };
    const frame = requestAnimationFrame(clamp);
    window.addEventListener("resize", clamp);
    const observer = new ResizeObserver(clamp);
    if (panel.current) observer.observe(panel.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", clamp);
    };
  }, [open, detached]);
  async function onSpeech(text: string, binding: SpeechBinding, epoch: number) {
    if (
      generation.current !== epoch ||
      binding.sequence !== sequence.current ||
      binding.sequence <= consumedSequence.current
    )
      return;
    consumedSequence.current = binding.sequence;
    rememberTurn("user", text);
    ownerSpeech.current = text;
    setPhase("replying");
    talkerView.speechEnded();
    const controller = new AbortController();
    sideRequest.current?.abort();
    sideRequest.current = controller;
    let sessionToWarm: Session | undefined;
    try {
      if (activeHistoryBinding.current?.current && !activeHistoryBinding.current.current()) return;
      let acceptedScope: VoiceHistoryScope | undefined;
      try {
        acceptedScope = (await turnHistory.current)?.scope;
      } catch (cause) {
        historyLoadFailed(cause);
      }
      if (
        controller.signal.aborted ||
        generation.current !== epoch ||
        binding.sequence !== sequence.current
      )
        return;
      if (activeHistoryBinding.current?.current && !activeHistoryBinding.current.current()) return;
      const session = findSession(binding.sessionId) ?? latest.current.assistantSession;
      if (!session) {
        setError(t("Select a session and speak again."));
        return;
      }
      setTranscript(text);
      setError("");
      const acceptedTarget = (binding as CapturedSpeechBinding)[speechTarget];
      const historyKey = latest.current.workspace
        ? (acceptedTarget?.globalScope ?? scopeRef.current)
          ? "global"
          : (acceptedTarget?.projectPath ?? session.cwd)
        : session.id;
      const exchanges = acceptedScope
        ? (history.current.get(historyKey) ?? []).filter((entry) =>
            voiceHistoryMessageVisible(entry, acceptedScope!),
          )
        : [];
      let promptExchanges = exchanges.map(({ role, text }) => ({ role, text }));
      if (latest.current.workspace && !activeHistoryBinding.current?.remote) {
        retainCausalGeneration(
          new VoiceCausalGeneration(
            [],
            false,
            () =>
              generation.current === epoch &&
              binding.sequence === sequence.current &&
              !controller.signal.aborted &&
              voiceDisclosureCurrent(),
            reportContextFailure,
          ),
        );
        void causalGeneration.current?.invalidate("unverified-seed");
        promptExchanges = [];
        const captured = activeHistoryBinding.current;
        try {
          if (!captured || !transcriptStore.current)
            throw new Error("Conversation history is unavailable.");
          const owner = await transcriptStore.current.ownerReceipt();
          const stored = await captured.request({
            op: "threads.messages",
            threadId: owner.message.threadId,
            limit: 6,
          });
          if (
            controller.signal.aborted ||
            generation.current !== epoch ||
            binding.sequence !== sequence.current
          )
            return;
          const seed = (stored.messages ?? []).filter(
            (message) =>
              message.id !== owner.message.id &&
              acceptedScope &&
              voiceHistoryMessageVisible(message, acceptedScope),
          );
          const summary =
            acceptedScope && stored.thread?.id === owner.message.threadId
              ? voiceThreadSummary(stored.thread, acceptedScope)
              : undefined;
          const causal = new VoiceCausalGeneration(
            seed.map((message) => message.id),
            !!summary,
            () =>
              generation.current === epoch &&
              binding.sequence === sequence.current &&
              !controller.signal.aborted &&
              voiceDisclosureCurrent(),
            reportContextFailure,
            undefined,
            summary?.proofId,
          );
          retainCausalGeneration(causal);
          await causal.accept(captured, Promise.resolve(owner), text);
          // These are the exact canonical records actually sent to this isolated call.
          promptExchanges = withVoiceSessionBoundary(
            voiceThreadSeed(summary && stored.thread ? stored.thread : { summary: "" }, seed),
            seed,
          ).map(({ role, text }) => ({ role, text }));
        } catch (cause) {
          reportContextFailure(cause);
        }
      }
      if (
        controller.signal.aborted ||
        generation.current !== epoch ||
        binding.sequence !== sequence.current
      )
        return;
      if (!voiceDisclosureCurrent() || (acceptedScope && !acceptedScope.current())) {
        stopCapture("ready", true);
        return;
      }
      // Accepted speech is context even if a correction supersedes its pending
      // model reply. Keep the current utterance out of its own previous exchanges.
      const contributorIds = acceptedScope?.complete ? acceptedScope.projectIds : undefined;
      history.current.set(
        historyKey,
        [...exchanges, { role: "user", text, projectIds: contributorIds }].slice(-12),
      );
      const recordResponse = (entry: {
        role: string;
        text: string;
        projectIds?: readonly string[];
      }) => {
        entry.projectIds = contributorIds;
        history.current.set(
          historyKey,
          [...(history.current.get(historyKey) ?? []), entry].slice(-12),
        );
      };
      sessionToWarm = session;
      const spoken = await talkLocally({
        session,
        transcript: text,
        history: promptExchanges,
        signal: controller.signal,
        persona: ownerInstructions(),
        language: locale.split("-")[0],
        languageLock,
        spokenLanguage: voiceLanguageCode(languageLock) ?? lastSpokenCode.current,
        call: (name, args) => {
          controller.signal.throwIfAborted();
          if (
            !voiceDisclosureCurrent() ||
            generation.current !== epoch ||
            binding.sequence !== sequence.current
          )
            throw new Error("The spoken request is no longer active.");
          return talkerView.call(name, args);
        },
      });
      if (
        controller.signal.aborted ||
        generation.current !== epoch ||
        binding.sequence !== sequence.current ||
        !voiceDisclosureCurrent()
      ) {
        if (!spoken.quiet) spoken.telling?.unheard(false);
        return;
      }
      if (!spoken.quiet)
        tellLocally(
          spoken.text,
          () => recordResponse({ role: "assistant", text: spoken.text }),
          spoken.telling,
        );
    } catch (cause) {
      if (!controller.signal.aborted && generation.current === epoch)
        setError(voiceError(cause, t("The voice request failed.")));
    } finally {
      if (sideRequest.current === controller) {
        transcriptStore.current?.finish();
        sideRequest.current = null;
        if (generation.current === epoch) setPhase("listening");
      }
      // A reply consumes the warm provider process; prepare the next one now.
      if (sessionToWarm && generation.current === epoch && !controller.signal.aborted)
        void warmVoiceReply(sessionToWarm);
    }
  }
  function thisController() {
    return controller.current!;
  }
  /** Says it in pieces the local voice can confirm. Only its played end proves that it was heard. */
  function tellLocally(text: string, delivered?: () => void, telling?: VoiceTelling) {
    const pieces = spokenPieces(text);
    pieces.forEach((piece, index) =>
      reply(
        piece,
        index > 0,
        index < pieces.length - 1
          ? undefined
          : () => {
              delivered?.();
              telling?.heard();
            },
      ),
    );
  }
  async function sessionProjectChoice(
    args: Record<string, unknown>,
    live: () => boolean,
    wait?: { waitForOwner(): void },
  ): Promise<Record<string, unknown> | undefined> {
    if (args.family !== "workspace" || args.action !== "workspace.sessions.create") return args;
    if (pendingChoice.current?.projectChoice) return;
    const input = args.input as Record<string, unknown> | undefined;
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      input.projectPath !== undefined ||
      !turnCaptured.current ||
      !turnGlobalScope.current ||
      !scopeRef.current
    )
      return args;
    if (pendingChoice.current || preparingChoice.current || pendingJobs.current) return;
    const history = activeHistoryBinding.current;
    const projects = voiceProjectNames(latest.current.projects ?? []).filter(
      ({ path }) =>
        turnAllowedProjectPaths.current.some((allowed) => pathKey(allowed) === pathKey(path)) &&
        !isProjectLocked(path),
    );
    if (
      !history ||
      !projects.length ||
      typeof args.requestId !== "string" ||
      !args.requestId.trim()
    )
      throw new Error("A visible project and a stable voice request are required.");
    const captured = structuredClone(args);
    const next = parseVoiceChoice({
      question: t("Choose session project"),
      options: projects.slice(0, 9).map((project, index) => ({
        id: String(index + 1),
        label: truncateGraphemes(project.name || project.path, 200),
        ...(projects.some((other) => other !== project && other.name === project.name)
          ? { description: truncateGraphemes(project.path, 500) }
          : {}),
      })),
      kind: "disambiguation",
      allowCustom: true,
    });
    const exactProject = (text: string) => {
      const match = resolveVoiceProjects(projects, text.trim());
      return match.match === "exact" && !match.ambiguous ? match.projects[0] : undefined;
    };
    setChoice(next);
    wait?.waitForOwner();
    const reply = await new Promise<UserQuestionReply>((resolve) => {
      pendingChoice.current = {
        choice: next,
        resolve: (value) => resolve(value as UserQuestionReply),
        timer: setTimeout(releaseChoice, next.timeoutSec * 1000),
        projectChoice: true,
      };
      playCue("voiceQuestion");
    });
    if (
      reply.kind !== "answered" ||
      !live() ||
      !scopeRef.current ||
      !voiceDisclosureCurrent() ||
      activeHistoryBinding.current !== history
    )
      return;
    const id = reply.answers.choice?.[0];
    const path =
      id === "__custom__"
        ? exactProject(reply.custom?.choice ?? "")?.path
        : projects[Number(id) - 1]?.path;
    if (
      !path ||
      isProjectLocked(path) ||
      !latest.current.projects?.some((project) => pathKey(project.path) === pathKey(path))
    )
      return;
    return {
      ...captured,
      input: { ...(captured.input as Record<string, unknown>), projectPath: path },
    };
  }
  function guideScreen(
    args: Record<string, unknown>,
    epoch: number,
    active: () => boolean,
    wait: { waitForOwner(): void },
    by: OperatorCall,
  ) {
    const revision = turnRevision.current;
    const current = () =>
      epoch === generation.current &&
      revision === turnRevision.current &&
      !!ownerSpeech.current &&
      active() &&
      voiceDisclosureCurrent();
    if (!current()) throw new Error("The spoken request is no longer active.");
    if (!scopeRef.current && turnProjectPath.current.startsWith("remote://"))
      throw new Error("Screen guidance requires the local desktop. Use Global voice scope.");
    screenGuide.current ??= createVoiceScreenGuide();
    return screenGuide.current.run(
      args,
      (call) => realtimeTool("app_tool_call", call, epoch, current, wait, by),
      current,
      by.images,
    );
  }
  async function realtimeTool(
    name: string,
    args: Record<string, unknown>,
    epoch: number,
    active: () => boolean = () => true,
    wait?: { waitForOwner(): void },
    by: ToolCaller = "confirmation",
  ) {
    if (generation.current !== epoch || !active() || !voiceDisclosureCurrent())
      return { error: "The voice connection is no longer active." };
    const capturedRevision = turnRevision.current;
    const ownerPressedView = by === "press";
    const operator = typeof by === "object" ? by : undefined;
    const request = operator?.words ?? ownerSpeech.current;
    if (name === "give_jobs" && pendingJobs.current) return jobProposalConflict;
    const projectPath = turnProjectPath.current || currentTarget()?.cwd || props.projectPath || "";
    const call = voiceWorkCall(name, args, {
      sessionId: turnCaptured.current ? turnSessionId.current : currentTarget()?.id,
      projectPath,
    });
    if (name === "give_jobs") call.requestId ??= newRequestId();
    if (workConnection.current.epoch !== epoch) workConnection.current = { epoch, at: Date.now() };
    const connectedAt = workConnection.current.at;
    return toolActivity.current!.run(
      {
        name: truncateGraphemes(typeof args.action === "string" ? args.action : name, 100),
        target:
          latest.current.sessions.find((session) => session.id === turnSessionId.current)?.title ||
          t("Global"),
        projectPath,
        requestId:
          typeof args.requestId === "string" && args.requestId.length <= 300
            ? args.requestId
            : undefined,
      },
      (observing, waitForOwner) => {
        const perform = () =>
          performRealtimeTool(
            name,
            args,
            epoch,
            // The owner goes on talking while the operator works, so a new turn is not its end.
            () =>
              active() && observing() && (!!operator || turnRevision.current === capturedRevision),
            {
              waitForOwner: () => {
                waitForOwner();
                wait?.waitForOwner();
              },
              ownerPressedView,
              operator,
              work: { ...call, request },
            },
          );
        // The ledger settles from this promise, not from the provider socket. An owner press is a
        // new authorization, so only model calls meet the duplicate guard.
        return ownerPressedView
          ? recordVoiceWork(ledger, call, request, perform)
          : runVoiceWork(ledger, call, request, perform, connectedAt);
      },
    );
  }
  /** The Host compares an address with the owner's saved words, so those must be saved first. */
  async function refusedAddresses(
    name: string,
    args: Record<string, unknown>,
    waitForOwner: () => void,
  ) {
    const saved = transcriptStore.current?.ownerReceipt().catch(() => undefined);
    await Promise.race([saved, new Promise((resolve) => setTimeout(resolve, 3_000))]);
    // Host tools ask on the Host. The tools this client runs itself are checked here.
    const own = clientToolAddresses(name, args);
    if (!own) return undefined;
    waitForOwner();
    const thread = (await turnHistory.current?.catch(() => undefined))?.thread;
    if (!thread)
      return {
        status: "refused" as const,
        accepted: false as const,
        error:
          "This request contains an address that could not be checked, because the conversation is not available. Nothing was started.",
      };
    const environmentId = await activeHistoryBinding.current
      ?.environmentId?.()
      .catch(() => undefined);
    return refusedClientToolAddresses(
      { id: thread.id, ...(environmentId ? { environmentId } : {}) },
      typeof args.requestId === "string" ? args.requestId : newRequestId(),
      own,
    );
  }
  async function performRealtimeTool(
    name: string,
    args: Record<string, unknown>,
    epoch: number,
    active: () => boolean,
    wait: {
      waitForOwner(): void;
      ownerPressedView: boolean;
      operator?: OperatorCall;
      work: VoiceWorkCall & { request: string };
    },
  ) {
    const revision = turnRevision.current;
    const { operator } = wait;
    const isActive = () => active() && (!!operator || turnRevision.current === revision);
    const admission = jobReviewAdmission.current;
    const global = scopeRef.current;
    const currentProject = () => pathKey(currentTarget()?.cwd ?? latest.current.projectPath ?? "");
    const project = name === "give_jobs" && !global ? currentProject() : "";
    const proposalCurrent = () =>
      generation.current === epoch &&
      isActive() &&
      voiceDisclosureCurrent() &&
      scopeRef.current === global &&
      (global || currentProject() === project);
    if (generation.current !== epoch || !isActive() || !voiceDisclosureCurrent())
      return { error: "The voice connection is no longer active." };
    if (/^(?:conversation|social|runtime_logs|workspace)_/.test(name))
      return {
        status: "failed",
        error:
          "No operation was dispatched. Invoke discovered tools through app_tool_call, using their family and exact action fields.",
      };
    if (
      ![
        "present_choices",
        "app_tools_list",
        "app_tool_call",
        "app_context",
        "composer_context",
        "composer_attachment",
      ].includes(name)
    ) {
      const invalidation = causalGeneration.current?.invalidate("unverified-tool");
      if (name === "assistant_stop_all") void invalidation;
      else await invalidation;
    }
    if (generation.current !== epoch || !isActive() || !voiceDisclosureCurrent())
      return { error: "The voice connection is no longer active." };
    if (!wait.ownerPressedView && callNamesAddress(name, args)) {
      const refusal = await refusedAddresses(name, args, () => wait.waitForOwner());
      if (refusal) return refusal;
      if (generation.current !== epoch || !isActive() || !voiceDisclosureCurrent())
        return { status: "cancelled", accepted: false };
    }
    if (VOICE_ASSISTANT_CONTROL_TOOLS.some((tool) => tool.name === name))
      return assistantControls
        .current!.call(
          name,
          args,
          {
            key: operator ? `operator:${newRequestId()}` : `${epoch}:${revision}`,
            utterance: operator?.words ?? ownerSpeech.current,
            waitForOwner: () => wait.waitForOwner(),
          },
          () => generation.current === epoch && isActive(),
        )
        .finally(() => {
          // "I am leaving" ends the call that a manual Talk had kept open.
          if (name === "assistant_presence") manualPresenceCapture.current = false;
        });
    if (name === "give_jobs") {
      if (!proposalCurrent()) return { status: "cancelled" };
      if (pendingJobs.current || jobReviewAdmission.current !== admission)
        return jobProposalConflict;
      const capturedHistory = activeHistoryBinding.current;
      const capturedOwner = transcriptStore.current
        ?.ownerReceipt()
        .then(async (source) => ({
          source,
          environmentId: await capturedHistory?.environmentId?.(),
        }))
        .catch(() => undefined);
      const owner = await captureAssistantHostRead();
      if (!proposalCurrent()) return { status: "cancelled" };
      if (jobReviewAdmission.current !== admission) return jobProposalConflict;
      const result = await assistantRequest({ op: "projects.list" }, owner.environmentId);
      if (!proposalCurrent()) return { status: "cancelled" };
      if (jobReviewAdmission.current !== admission) return jobProposalConflict;
      const snapshot = (await assistantRequest({ op: "snapshot", limit: 100 }, owner.environmentId))
        .snapshot;
      if (!proposalCurrent()) return { status: "cancelled" };
      if (jobReviewAdmission.current !== admission) return jobProposalConflict;
      const capabilities = snapshot?.capabilities;
      const visible = latest.current.projects ?? [
        {
          path: turnProjectPath.current || currentTarget()?.cwd || latest.current.projectPath || "",
        },
      ];
      const allowed = turnCaptured.current ? turnAllowedProjectPaths.current : [];
      const projects = voiceJobProjects(result.projects ?? [], {
        allowed,
        visible,
        locked: isProjectLocked,
        global: turnGlobalScope.current && scopeRef.current,
        projectPath: turnProjectPath.current,
      });
      const defaultPath =
        turnProjectPath.current || latest.current.projectPath || currentTarget()?.cwd;
      // A refused proposal saved nothing; returning it keeps the result definite for the model.
      const drafted = draftVoiceJobs(
        args.jobs,
        projects,
        allowed,
        defaultPath ?? "",
        newRequestId,
        capabilities,
      );
      if (!("jobs" in drafted)) return drafted;
      const { jobs } = drafted;
      const review: VoiceJobReviewState = {
        id: crypto.randomUUID(),
        jobs,
        projects,
        quickNotes: capabilities?.quickNotes === true,
        quickAutomations: capabilities?.quickAutomations === true,
        busy: false,
        error: "",
        accepted: [],
      };
      if (!jobReviewInScope(review)) return { status: "cancelled" };
      // An incomplete draft always requires review, even with automatic start enabled.
      const showReview = voiceJobsNeedReview(
        jobs,
        {
          quickNotes: review.quickNotes === true,
          quickAutomations: review.quickAutomations === true,
        },
        snapshot?.profile.confirmJobs,
        assistantJobDraftReady,
      );
      const createBatch = () =>
        new VoiceJobBatch(
          async (request) => {
            const pending = pendingJobs.current;
            if (pending?.review.id !== review.id)
              throw new Error("The job review is no longer active.");
            // The batch reads saved jobs before dispatching. Recheck automatic admission
            // against that Host response and again at the first actual create.
            const automatic = !pending.shown && !pending.attempted;
            if (automatic && request.op === "snapshot") {
              const latest = await assistantRequest(request, owner.environmentId);
              if (
                pendingJobs.current !== pending ||
                !proposalCurrent() ||
                !jobReviewInScope(pending.review)
              )
                throw new Error("The voice job proposal is no longer active.");
              if (latest.snapshot?.profile.confirmJobs !== false) {
                pending.confirmationRequired = true;
                throw new Error("The owner must review jobs before starting.");
              }
              return latest;
            }
            if (request.op === "jobs.create") {
              if (automatic && (!proposalCurrent() || !jobReviewInScope(pending.review)))
                throw new AssistantJobRefusedError("The voice job proposal is no longer active.");
              const source =
                request.kind === "quick" && request.quickAction.kind === "automation"
                  ? {
                      ...request,
                      projectId: request.quickAction.projectId,
                      projectIds: [request.quickAction.projectId],
                    }
                  : request;
              if (
                (request.kind !== "quick" || request.quickAction.kind === "automation") &&
                !assistantJobVisible(source, (id) => {
                  const project = review.projects.find((project) => project.id === id);
                  return (
                    !!project &&
                    !isProjectLocked(project.path) &&
                    (scopeRef.current ||
                      pathKey(project.path) ===
                        pathKey(currentTarget()?.cwd ?? latest.current.projectPath ?? "")) &&
                    (
                      latest.current.projects ?? [
                        { path: currentTarget()?.cwd ?? latest.current.projectPath ?? "" },
                      ]
                    ).some((visible) => pathKey(visible.path) === pathKey(project.path))
                  );
                })
              )
                throw new AssistantJobRefusedError(
                  "The project is hidden, locked or no longer available.",
                );
              pending.attempted = true;
            }
            return assistantRequest(
              owner.voiceRouting && request.op === "jobs.create" && request.kind !== "quick"
                ? { ...request, voiceRouting: true }
                : request,
              owner.environmentId,
            );
          },
          async (accepted) => {
            const original = await capturedOwner;
            if (
              !original ||
              !capturedHistory ||
              original.environmentId !== owner.environmentId ||
              original.source.request !== capturedHistory.request
            ) {
              setHistoryNotice(
                t("The job was accepted, but its conversation link is unavailable."),
              );
              return;
            }
            const result = await capturedHistory.request({
              op: "messages.linkJob",
              id: original.source.message.id,
              jobId: accepted.id,
              jobKey: accepted.idempotencyKey,
            });
            if (
              !result.message ||
              result.message.id !== original.source.message.id ||
              result.message.threadId !== original.source.message.threadId ||
              !result.message.jobIds.includes(accepted.id)
            )
              throw new Error(
                "The job was accepted, but its conversation link is unconfirmed. Retry to verify it.",
              );
          },
        );
      jobReviewAdmission.current++;
      return new Promise<unknown>((resolve) => {
        pendingJobs.current = {
          review,
          shown: showReview,
          wait,
          epoch,
          environmentId: owner.environmentId,
          createBatch,
          batch: createBatch(),
          resolve,
          work: wait.work,
        };
        if (showReview) {
          showJobReview(pendingJobs.current);
        } else void startReviewedJobs(jobs, proposalCurrent);
      });
    }
    if (name === "present_choices") {
      if (pendingChoice.current || preparingChoice.current)
        return { error: "A choice is already waiting for the owner." };
      const next = parseVoiceChoice(args);
      preparingChoice.current = true;
      let owner: Awaited<ReturnType<typeof persistVoiceOwnerChoice>>;
      let presentation: VoiceOwnerChoicePending | undefined;
      try {
        if (next.kind !== "confirm") {
          if (!activeHistoryBinding.current)
            throw new Error("Conversation history is unavailable.");
          owner = await persistVoiceOwnerChoice(
            next,
            activeHistoryBinding.current,
            transcriptStore.current!,
            () => generation.current === epoch && isActive() && voiceDisclosureCurrent(),
            causalGeneration.current?.proof(),
          );
        }
      } catch (cause) {
        if (cause instanceof VoiceOwnerChoicePending) presentation = cause;
        if (generation.current === epoch)
          setHistoryNotice(
            presentation
              ? t("Saving this question is unconfirmed. Retry to verify the original card.")
              : t("This choice could not be saved in the Room. Keep voice open to answer."),
          );
      } finally {
        preparingChoice.current = false;
      }
      if (generation.current !== epoch || !isActive())
        return { error: "The voice question source changed before it could be saved." };
      if (owner?.question.status === "answered") return owner.answeredReply();
      if (owner && owner.question.status !== "open") return owner.deferred();
      const shown = presentation
        ? {
            ...next,
            presentationPending: true,
            prompt: {
              ...next.prompt,
              delivery: "unknown" as const,
              error: t("Saving this question is unconfirmed. Retry to verify the original card."),
            },
          }
        : (owner?.choice ?? next);
      setChoice(shown);
      wait?.waitForOwner();
      return new Promise<unknown>((resolve) => {
        const timer = setTimeout(releaseChoice, next.timeoutSec * 1000);
        pendingChoice.current = { choice: shown, resolve, timer, owner, presentation };
        playCue("voiceQuestion");
      });
    }
    // Memory belongs to this device, not to a session or project.
    if (name === "memory_save") {
      const { scope, kind } = args;
      if (!operator || (scope !== "voice" && scope !== "sessions" && scope !== "all"))
        return { saved: false, error: "Specify the scope of the owner's memory." };
      // One utterance holds all of it: words of several are never joined into something unsaid.
      const ownerWords =
        [...operator.said]
          .reverse()
          .find((words) => spokenVoiceOwnerRule(args.text, words, [], false, scope)) ??
        operator.words;
      if (kind === "fact")
        return rememberHostVoiceMemory(args.text, kind, assistantRequest, ownerWords, scope);
      if (kind !== "rule") return { saved: false, error: "Choose a fact or rule." };
      const rule = spokenVoiceOwnerRule(
        args.text,
        ownerWords,
        args.forbiddenTerms,
        args.waitLonger,
        scope,
      );
      if (!rule) return { saved: false, error: "Use only the owner's exact words." };
      try {
        return await ownerRuleWrites.current!.capture(rule);
      } finally {
        if (mounted.current)
          setRuleNotice(
            ownerRuleWrites.current!.hasPending ? t("Rule save is pending. Retry.") : "",
          );
      }
    }
    if (name === "memory_forget") return forgetOwnerMemory(args.id, epoch, isActive, wait);
    if (
      [
        "app_context",
        "app_tools_list",
        "app_tool_call",
        "composer_context",
        "composer_attachment",
      ].includes(name)
    ) {
      const live = () => generation.current === epoch && isActive() && voiceDisclosureCurrent();
      const selected =
        name === "app_tool_call" ? await sessionProjectChoice(args, live, wait) : args;
      if (!selected || !live() || !voiceDisclosureCurrent()) return { status: "cancelled" };
      const result = await thisController().execute(
        name,
        selected,
        () => live() && (selected === args || scopeRef.current),
        wait?.ownerPressedView,
        operator?.attachImage,
      );
      // A project this turn created joins its frozen scope; every use still checks visibility.
      const scope = turnAllowedProjectPaths;
      if (turnRevision.current === revision)
        scope.current = voiceTurnProjectPaths(scope.current, args, result);
      return result;
    }
    const session = findSession(turnCaptured.current ? turnSessionId.current : currentTarget()?.id);
    if (!session) return { error: "No session is selected." };
    if (name === "session_context")
      return {
        ...voiceContext(session),
        ...(latest.current.workspace ? { app: thisController().context() } : {}),
      };
    return { error: "Unknown tool." };
  }
  /** Repeats an unheard lost-speech notice once, then speaks a local line in the owner's language. */
  function watchLostSpeechNotice(
    voice: {
      speak: (text: string, append?: boolean, options?: { notice?: boolean }) => boolean;
      cancelNotice: () => void;
      readonly quiet: boolean;
    },
    notice: string,
    epoch: number,
    attempt: number,
    rearms = 0,
  ) {
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => {
      // A played reply or new owner speech clears lostSpeech; a newer connection owns the notice.
      if (generation.current !== epoch || !lostSpeech.current) return;
      if (loadVoiceSettings().replyMode === "silent") {
        lostSpeech.current = false;
        setSpeechLostInLiveCall(true);
        return;
      }
      if (attempt < 2) {
        voice.speak(notice, false, { notice: true });
        watchLostSpeechNotice(voice, notice, epoch, attempt + 1);
        return;
      }
      // Never talk over the owner or a reply: wait for quiet a few times, then give up and
      // leave the marker for the next connection.
      if (!voice.quiet) {
        if (rearms < LOST_SPEECH_LINE_REARMS)
          watchLostSpeechNotice(voice, notice, epoch, attempt, rearms + 1);
        return;
      }
      // A muted owner cannot answer. Ask after the microphone is on again.
      if (mutedRef.current) {
        watchLostSpeechNotice(voice, notice, epoch, attempt, rearms);
        return;
      }
      voice.cancelNotice();
      const language = voiceLanguageCode(languageLock) ?? locale.split("-")[0];
      const wanted = () => generation.current === epoch && lostSpeech.current;
      stopLocalLine();
      const stop = new AbortController();
      localLine.current = stop;
      let started = false;
      void voiceLostSpeechLine(language)
        .then(async (line) => {
          if (!wanted()) return;
          // Also asked when the line continues after its speaker had a problem.
          const spoken = await speakLocalLine(
            line,
            language,
            stop.signal,
            () =>
              generation.current === epoch &&
              (started || lostSpeech.current) &&
              !speakerMutedRef.current &&
              loadVoiceSettings().replyMode !== "silent" &&
              !mutedRef.current &&
              voice.quiet,
          );
          started = spoken;
          if (!wanted()) return;
          if (spoken) lostSpeech.current = false;
          else if (mutedRef.current) watchLostSpeechNotice(voice, notice, epoch, attempt, rearms);
          // Someone started to talk while the line was prepared.
          else if (!voice.quiet && rearms < LOST_SPEECH_LINE_REARMS)
            watchLostSpeechNotice(voice, notice, epoch, attempt, rearms + 1);
        })
        .catch(() => {});
    }, LOST_SPEECH_NOTICE_RETRY_MS);
  }
  function dismissSpeakerNotice() {
    setSpeakerNotice({ text: "", device: "" });
  }
  /** Both device notices share one line, so they are dismissed together. */
  function dismissDeviceNotices() {
    dismissSpeakerNotice();
    setMicrophoneNotice({ text: "", device: "" });
    setReplyCutOff(false);
  }
  function noteMicrophone(epoch: number, value: string, device: string) {
    if (generation.current !== epoch) return;
    setMicrophoneNotice({ text: value && voiceEngineMessage(value), device });
  }
  /**
   * One notice per speaker until it plays or the choice changes, also after a reconnect, but each
   * restart has its own. An empty text withdraws it.
   */
  function noteSpeaker(epoch: number, value: string, device: string) {
    if (generation.current !== epoch) return;
    if (!value) {
      noticedSpeakers.current.clear();
      dismissSpeakerNotice();
    } else if (value === VOICE_OUTPUT_NOTICES.restarted || !noticedSpeakers.current.has(device)) {
      noticedSpeakers.current.add(device);
      setSpeakerNotice({ text: voiceEngineMessage(value), device });
    }
  }
  /** Opens the call again: after a failure, for the planned rotation or to apply changed settings. */
  function recoverRealtime(
    provider: RealtimeProvider,
    reason: RealtimeRecoveryReason,
    code?: string,
  ) {
    const rotation = reason === "rotation";
    // The app log is the only record of why a live voice session dropped. Reason codes and
    // state flags only: provider messages and transcripts may contain private text.
    const dropped = {
      provider,
      rotation,
      code: code ?? "unclassified",
      speechLost: lostSpeech.current,
      unansweredTurn: !!unansweredTurn.current,
    };
    // Rotation waits for an idle connection, so nothing from it remains to report.
    if (rotation) {
      unansweredTurn.current = "";
      lostSpeech.current = false;
    }
    invalidateFeatureHosts();
    const wasMuted = mutedRef.current;
    if (presenceRef.current !== "active") {
      recoveryLog.recovering(dropped, false);
      stopTo("sleeping");
      setError("");
      return;
    }
    // The review's tool call dies with this connection. Answer it now; the review stays open and
    // Start still creates the jobs, records them and tells the next session (startReviewedJobs).
    const review = pendingJobs.current;
    if (review) releaseJobReview(review);
    stopCapture("reconnecting", true);
    setMuted(wasMuted);
    setError("");
    const epoch = generation.current;
    const retry = () => {
      if (generation.current !== epoch) return;
      if (presenceRef.current !== "active") {
        stopTo("sleeping");
        return;
      }
      void startRealtime(epoch, provider, reason, wasMuted);
    };
    recoveryLog.recovering(dropped);
    // Slow retries continue until Stop, sleep, a fatal error or the 30 minute cap.
    if (!reconnect.schedule(retry, reason !== "failed")) {
      stopCapture("idle");
      setError(t("Couldn’t connect voice. Try again."));
    }
  }
  useEffect(() => {
    const online = () => void reconnect.retryNow();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [reconnect]);
  useEffect(() => {
    if (checkingTalkPresence.current && status === "connecting") return;
    if (
      (capturePresence === "idle" || capturePresence === "away") &&
      (status === "live" || status === "connecting" || status === "reconnecting")
    ) {
      stopTo("sleeping");
      setError("");
    } else if (capturePresence === "active" && status === "sleeping") {
      setStatus("ready"); // Returning never grants microphone permission.
    }
  }, [capturePresence, status]);
  async function startRealtime(
    epoch: number,
    provider: RealtimeProvider,
    recoveryReason?: RealtimeRecoveryReason,
    restoreMuted = false,
  ) {
    const reconnecting = recoveryReason !== undefined;
    const capturedHistory = activeHistoryBinding.current;
    const recoveryTools = droppedTools.current;
    // Generated text remains visible, but becomes conversation history only
    // after this exact response has fully played. Unaligned cut text is omitted.
    const pendingReplies = new Map<
      string,
      { text: string; turn: number; binding: VoiceHistoryBinding | undefined }
    >();
    // A retry can run long after it was scheduled, so it reads the settings as they are now.
    const saved = loadVoiceSettings();
    const voice = new RealtimeVoice(
      provider,
      {
        state: (value) => {
          if (generation.current !== epoch) return;
          if (value === "speaking") setMessage("");
          setPhase(value);
        },
        replyMode: () => loadVoiceSettings().replyMode ?? "auto",
        replyDisplayed: (responseId) => {
          const pending = pendingReplies.get(responseId);
          pendingReplies.delete(responseId);
          if (
            pending &&
            generation.current === epoch &&
            pending.turn === sequence.current &&
            pending.binding === activeHistoryBinding.current &&
            voiceDisclosureCurrent()
          ) {
            lastDeliveredAssistant.current = pending.text;
            unansweredTurn.current = "";
            lostSpeech.current = false;
            voice.cancelNotice();
            rememberTurn("assistant", pending.text);
            transcriptStore.current?.finish();
          }
        },
        reply: (text, append, responseId) => {
          if (generation.current === epoch && voiceDisclosureCurrent()) {
            let whole: string | undefined;
            if (responseId) {
              const previous = pendingReplies.get(responseId);
              whole = (append && previous ? previous.text + text : text).slice(0, 16000);
              pendingReplies.set(responseId, {
                text: whole,
                turn: previous?.turn ?? sequence.current,
                binding: previous?.binding ?? activeHistoryBinding.current,
              });
              if (pendingReplies.size > 8)
                pendingReplies.delete(pendingReplies.keys().next().value!);
            }
            setReplyId(responseId);
            // The owner's speech clears `message`, so a known response shows all of its text.
            setMessage((current) => whole ?? (append ? current + text : text));
          }
        },
        replyPlayed: (responseId) => {
          const pending = pendingReplies.get(responseId);
          pendingReplies.delete(responseId);
          // A reply this connection played reached the owner, so the lost-speech notice is done,
          // even when the turn or binding below no longer matches. A queued retry must not follow.
          if (generation.current === epoch && lostSpeech.current) {
            lostSpeech.current = false;
            voice.cancelNotice();
          }
          if (
            !pending ||
            generation.current !== epoch ||
            pending.turn !== sequence.current ||
            pending.binding !== activeHistoryBinding.current ||
            !voiceDisclosureCurrent()
          )
            return;
          lastDeliveredAssistant.current = pending.text;
          unansweredTurn.current = "";
          lostSpeech.current = false;
          rememberTurn("assistant", pending.text);
          transcriptStore.current?.finish();
        },
        replyDiscarded: (responseId) => {
          pendingReplies.delete(responseId);
        },
        transcript: (text, asrLanguage) => {
          if (generation.current === epoch) {
            setSpeechLostInLiveCall(false);
            ownerSpeech.current = text;
            unansweredTurn.current = text;
            lostSpeech.current = false;
            // The owner's words are answered next, so the request to repeat them is over.
            stopLocalLine();
            setReplyCutOff(false);
            lastSpokenCode.current = voiceLanguageCode(asrLanguage ?? "") ?? lastSpokenCode.current;
            void spokenLanguage.current!.record(asrLanguage).catch(() => {});
            rememberTurn("user", text);
            const history = activeHistoryBinding.current,
              store = transcriptStore.current;
            if (history && store)
              void causalGeneration.current?.accept(history, store.ownerReceipt(), text);
            setTranscript(text);
          }
        },
        interceptTranscript: (text) => {
          if (generation.current !== epoch) return true;
          const handled = interceptSpeech(text) || consumeChoice(text);
          if (handled) {
            // A stop, pause or accepted choice supersedes the turn waiting for a reply.
            unansweredTurn.current = "";
            setSpeechLostInLiveCall(false);
          }
          return handled;
        },
        partial: (utterance) => {
          if (!utterance || generation.current === epoch) setPartialSpeech(utterance);
        },
        consumeOwnerTranscript: () => !voiceDisclosureCurrent(),
        captureTurn: () => {
          const snapshot = captureSpeech();
          return () => captureTurn(snapshot);
        },
        speechStarted: () => talker.release(),
        notices: talker.notices,
        playback: (active) => {
          // A reply and the app's own line never talk over each other.
          if (generation.current === epoch && active) stopLocalLine();
          if (generation.current === epoch && voiceDisclosureCurrent()) setPlayback(active);
        },
        tool: async (name, args) => {
          if (epoch !== generation.current || !voiceDisclosureCurrent() || !isTalkerTool(name))
            throw new Error("This tool is unavailable for the current voice turn.");
          // The assistant has the words now; a dropped connection does not lose them any more.
          if (name !== "stay_silent") unansweredTurn.current = "";
          return talkerView.call(name, args);
        },
        rotate: () => {
          if (generation.current === epoch) recoverRealtime(provider, "rotation", "rotation");
        },
        diagnostic: (event) => {
          // Connection metadata only: provider reasons may contain private text. Every kind goes
          // to the persisted app log; console.info lines never reach it.
          logVoiceDiagnostic(provider, event);
        },
        // Arrives after the session closed, so it is not gated on this epoch: the next session
        // learns the outcome as text (tool, request id, status), never a call to run again.
        toolDropped: (outcome) => {
          if (droppedTools.current !== recoveryTools || !voiceDisclosureCurrent() || !canShare())
            return;
          recoveryTools.outcomes = [...recoveryTools.outcomes, { outcome, canShare }].slice(-10);
          recoveryTools.publish?.();
        },
        timing: (event) => {
          // Bounded metadata only. This measures scheduled output, not audibility.
          if (generation.current !== epoch) return;
          console.info("[voice.timing]", provider, event);
          if (event.stage === "accepted_transcription")
            talkerView.speechEnded(performance.now() - event.durationMs);
          else if (event.stage === "first_scheduled_output") talkerView.firstAudio();
        },
        error: (value, fatal, details) => {
          if (generation.current !== epoch) return;
          if (fatal && details?.recoverable) {
            if (details.speechLost) lostSpeech.current = true;
            recoverRealtime(provider, "failed", details.code);
            return;
          }
          if (!fatal && details?.speechLost) {
            setSpeechLostInLiveCall(true);
            return;
          }
          if (fatal) close();
          setError(voiceEngineMessage(value));
        },
        speakerNotice: (value, device) => noteSpeaker(epoch, value, device),
        replyCutOff: () => {
          if (generation.current === epoch) setReplyCutOff(true);
        },
        microphoneNotice: (value, device) => noteMicrophone(epoch, value, device),
      },
      locale.split("-")[0],
      audioLevel,
      saved.speakers[saved.mode === "grok" ? "grok" : "openai"],
      ownerInstructions(),
      languageLock,
      {
        turnEndSilence: saved.turnEndSilence,
        allowBargeIn: saved.allowBargeIn,
        removeFillers: saved.removeFillers,
        manualTurnEnd: saved.manualTurnEnd,
        experimentalSemanticVad:
          provider === "openai" &&
          saved.manualTurnEnd !== true &&
          saved.experimentalSemanticVad === true,
        // The same settings as dictation, so both can use the recognizer at the same time.
        localPreview: dictationRuntimeSettings(saved),
      },
    );
    client.current = voice;
    voice.setOutputMuted(speakerMutedRef.current || saved.replyMode === "silent");
    if (restoreMuted) voice.mute(true);
    let connectionScope: VoiceHistoryScope | undefined;
    const canShare = () =>
      capturedHistory?.current?.() !== false && connectionScope?.current() !== false;
    const disclosureCurrent = () =>
      generation.current === epoch && voiceDisclosureCurrent() && canShare();
    let runtimeRegistrationPending = false;
    // Every await before the socket is bounded, so "connecting" always ends in live or an error.
    const step = <T,>(name: string, work: Promise<T>, ms: number, message: string) =>
      voiceConnectionStep(name, provider, work, ms, message);
    // Best effort: a stalled step degrades to the fallback instead of failing the connection.
    const soft = <T,>(name: string, work: Promise<T>, fallback: T) =>
      step(name, work, VOICE_HOST_STEP_MS, "").catch(() => fallback);
    const contextStalled = t("Voice could not start: the conversation did not respond.");
    try {
      const secret = await step(
        "secret",
        realtimeSecret(provider),
        VOICE_HOST_STEP_MS,
        t("Voice could not start: the voice key was not issued."),
      );
      if (generation.current !== epoch) return;
      const scope = await soft(
        "scope",
        capturedHistory?.scope?.() ?? Promise.resolve(undefined),
        undefined,
      );
      connectionScope = scope;
      if (generation.current !== epoch) return;
      if (capturedHistory?.current && !capturedHistory.current()) {
        stopCapture("ready", true);
        return;
      }
      let seed: import("../../../shared/model/host-contracts/assistant").AssistantMessage[] = [];
      let seededSummary: ReturnType<typeof voiceThreadSummary>;
      try {
        await step(
          "transcript-retry",
          Promise.resolve(transcriptStore.current?.retry()),
          VOICE_HOST_STEP_MS,
          contextStalled,
        );
      } catch {
        if (generation.current === epoch) setHistoryNotice(t("Conversation was not saved. Retry."));
      }
      try {
        const stored = await step(
          "history-open",
          Promise.resolve(capturedHistory?.open()),
          VOICE_HOST_STEP_MS,
          contextStalled,
        );
        if (stored && scope?.current()) {
          const page = await step(
            "history-seed",
            capturedHistory!.request({
              op: "threads.messages",
              threadId: stored.thread.id,
              limit: 6,
            }),
            VOICE_HOST_STEP_MS,
            contextStalled,
          );
          seed =
            page.messages?.filter((message) => voiceHistoryMessageVisible(message, scope)) ?? [];
          if (page.thread?.id === stored.thread.id)
            seededSummary = voiceThreadSummary(page.thread, scope);
        }
      } catch (cause) {
        if (generation.current === epoch) historyLoadFailed(cause);
      }
      if (generation.current !== epoch || capturedHistory?.current?.() === false) return;
      const storedTurns = voiceThreadSeed({ summary: "" }, seed);
      // A resumed call is the same conversation: restore accepted turns the Host has not
      // stored yet, within the current scope, and never present it as a first contact.
      const safeTurns = (
        reconnecting
          ? voiceResumeTurns(
              storedTurns,
              recentTurns.current.filter((turn) => scope && voiceAnswerVisible(turn, scope)),
            )
          : withVoiceSessionBoundary(storedTurns, seed)
      ).map(({ role, text }) => ({ role, text }));
      // Restore only words that passed the conversation's disclosure checks.
      // Send them as the new turn, never also as history.
      const last = safeTurns[safeTurns.length - 1];
      const pending = reconnecting ? unansweredTurn.current : "";
      const heard = recentTurns.current[recentTurns.current.length - 1];
      const resume =
        pending &&
        heard?.role === "user" &&
        heard.text === pending.slice(-4000) &&
        scope &&
        voiceAnswerVisible(heard, scope)
          ? pending
          : "";
      if (resume && last?.role === "user" && (last.text === resume || last.text === heard.text))
        safeTurns.pop();
      const causal = new VoiceCausalGeneration(
        seed.map((message) => message.id),
        !!seededSummary,
        () => generation.current === epoch && voiceDisclosureCurrent(),
        (cause) => {
          if (generation.current === epoch) reportContextFailure(cause);
        },
        undefined,
        seededSummary?.proofId,
      );
      retainCausalGeneration(causal);
      const summary = seededSummary?.text ?? "";
      runtimeRegistrationPending = true;
      await step(
        "runtime-register",
        beginVoiceRuntime(voice, provider === "xai" ? "grok" : "openai"),
        VOICE_HOST_STEP_MS,
        t("Voice could not start: the voice runtime did not register."),
      );
      if (!disclosureCurrent()) {
        closeVoiceRuntimeEvidence(voice, voice.retire());
        return;
      }
      if (!capturedHistory) throw new Error("Voice runtime source unavailable.");
      const [sourceHistory, sourceEnvironment] = await step(
        "runtime-source",
        Promise.all([capturedHistory.open(), capturedHistory.environmentId?.()]),
        VOICE_HOST_STEP_MS,
        contextStalled,
      );
      if (!sourceEnvironment || !disclosureCurrent())
        throw new Error("Voice runtime source unavailable.");
      const { isTauri } = await import("@tauri-apps/api/core");
      if (isTauri())
        await step(
          "control-source",
          waitForAssistantControlSource(
            sourceHistory.thread.id,
            sourceEnvironment,
            disclosureCurrent,
          ),
          VOICE_HOST_STEP_MS,
          contextStalled,
        );
      if (!disclosureCurrent()) throw new Error("Voice runtime source changed.");
      await step(
        "runtime-identity",
        causal.bindRuntimeIdentity(capturedHistory),
        VOICE_HOST_STEP_MS,
        contextStalled,
      );
      if (!disclosureCurrent()) {
        closeVoiceRuntimeEvidence(voice, voice.retire());
        return;
      }
      runtimeRegistrationPending = false;
      // Local and synchronous: the record of started work never waits on a Host snapshot.
      const startedWork = ledger.seed(voiceWorkVisible);
      const voiceWork = [startedWork, talker.recap()].filter(Boolean).join("\n");
      const openWork = await soft(
        "open-work",
        assistantControls.current!.openWork(disclosureCurrent),
        "",
      );
      // Read last: the owner can choose another microphone during the steps above.
      const { microphoneId } = loadVoiceSettings();
      await voice.connect(secret, safeTurns, {
        renewSecret: () => realtimeSecret(provider),
        summary,
        voiceWork,
        openWork,
        disclosureCurrent,
        ...(microphoneId ? { deviceId: microphoneId } : {}),
      });
      if (generation.current === epoch && !disclosureCurrent()) {
        stopCapture("ready", true);
        return;
      }
      if (generation.current === epoch) {
        if (restoreMuted) voice.mute(true);
        setStatus("live");
        recoveryLog.live({
          provider,
          reconnecting,
          seededWork: voiceSeededWorkCount(startedWork),
        });
        const delivered = new WeakSet<VoiceRecoveryOutcome>();
        recoveryTools.publish = () => {
          if (!disclosureCurrent()) return;
          const pending = recoveryTools.outcomes.filter(
            (entry) => !delivered.has(entry) && entry.canShare(),
          );
          if (
            pending.length &&
            voice.addRecoveryContext(() =>
              disclosureCurrent()
                ? voiceDroppedToolsSeed(
                    pending.filter((entry) => entry.canShare()).map((entry) => entry.outcome),
                  )
                : "",
            )
          ) {
            for (const entry of pending) delivered.add(entry);
          }
        };
        if (resume && unansweredTurn.current === resume && disclosureCurrent()) {
          unansweredTurn.current = "";
          voice.resumeTurn(resume);
        }
        recoveryTools.publish();
        if (!disclosureCurrent()) return;
        // A review that outlived the old connection belongs to this session now.
        const review = pendingJobs.current;
        if (reconnecting && review?.shown && !review.review.busy && jobReviewInScope(review.review))
          voice.speak(
            review.attempted
              ? "An existing job review needs attention. Check its results before retrying."
              : voiceJobReviewClosedUpdate("reconnected"),
          );
        if (reconnecting && lostSpeech.current && (resume || recoveryReason === "settings")) {
          const notice = voiceLostSpeechNotice();
          voice.speak(notice, false, { notice: true });
          watchLostSpeechNotice(voice, notice, epoch, 1);
        } else if (reconnecting && lostSpeech.current) {
          // Another provider turn cannot recover words that never reached transcription.
          lostSpeech.current = false;
          setSpeechLostInLiveCall(true);
        }
        // A brief connection must not replenish an endless retry loop.
        stableTimer.current = setTimeout(() => {
          if (generation.current !== epoch) return;
          reconnect.reset();
          recoveryLog.reset();
        }, 60_000);
      }
    } catch (cause) {
      if (generation.current !== epoch) return;
      if (!disclosureCurrent()) {
        stopCapture("ready", true);
        return;
      }
      if (runtimeRegistrationPending) {
        close();
        setError(voiceError(cause, t("Voice runtime registration was not confirmed.")));
      } else if (classifyVoiceFailure(cause).recoverable)
        recoverRealtime(provider, "failed", "connect-failed");
      else {
        close();
        setError(voiceError(cause, t("Voice could not connect.")));
      }
    }
  }
  async function start(wake = false) {
    if (
      client.current ||
      status === "connecting" ||
      (!currentTarget() && !latest.current.workspace)
    )
      return;
    clearTimeout(stableTimer.current);
    reconnect.reset();
    recoveryLog.reset();
    unansweredTurn.current = "";
    lostSpeech.current = false;
    droppedTools.current = { outcomes: [] };
    wokenByPhrase.current = wake;
    talker.begin();
    setMuted(false);
    noticedSpeakers.current.clear();
    dismissDeviceNotices();
    const epoch = ++generation.current;
    const manualAway =
      assistantSnapshot?.presence?.state === "away" || assistantSnapshot?.presence?.state === "dnd";
    checkingTalkPresence.current = wake || manualAway;
    setStatus("connecting");
    setError("");
    setTranscript("");
    setMessage("");
    try {
      // A new owner start captures the current scope before any await. A retired
      // conversation's hidden participants must not cancel this connection.
      historyBindings.current!.clear();
      const selected = currentSpeechTarget(),
        binding = selected.historyBinding!;
      activeHistoryBinding.current = binding;
      if (wake) {
        const actual = await readNativeVoicePresence(settings.idleSleepMinutes);
        if (generation.current !== epoch) return;
        const manual = snapshotRef.current?.presence?.state;
        if ((actual !== "active" && actual !== "idle") || manual === "away" || manual === "dnd") {
          stopCapture("ready", true);
          return;
        }
        // The accepted wake phrase is recent speech even when keyboard/mouse are idle.
        markAdmittedSpeech();
        setOpen(true);
        if (detached) dock();
        void revealVoiceTalkWindow().catch(() =>
          console.warn("[voice] could not reveal the workspace after wake"),
        );
        checkingTalkPresence.current = false;
      } else if (manualAway) {
        const actual = await readNativeVoicePresence(settings.idleSleepMinutes);
        if (generation.current !== epoch) return;
        checkingTalkPresence.current = false;
        if (actual !== "active" || detectedPresence !== "active") {
          stopCapture("sleeping", true);
          setError(
            t(
              "Current computer presence could not be verified. Mark yourself here before talking.",
            ),
          );
          return;
        }
        manualPresenceCapture.current = true;
      }
      // Only the profile gates start; a full snapshot would make the Host prove every
      // project referenced by recent Room history before voice could connect.
      const { profile: currentProfile } = await voiceConnectionStep(
        "profile",
        loadVoiceSettings().mode,
        assistantRequest({ op: "profile.get" }),
        VOICE_HOST_STEP_MS,
        t("Voice could not start: the assistant did not respond."),
      );
      if (generation.current !== epoch) return;
      if (currentProfile && snapshotRef.current)
        snapshotRef.current = { ...snapshotRef.current, profile: currentProfile };
      if (!currentProfile?.setupComplete || !currentProfile.voiceSetupComplete)
        throw new Error("Complete voice setup before starting.");
      setManagementBinding(binding);
      const opening = binding.open();
      turnHistory.current = opening;
      transcriptStore.current?.bindPending(
        async () => (await binding.open()).thread,
        selected.historySessionId,
        binding.request,
      );
      threadSummary.current = "";
      recentTurns.current = [];
      try {
        const stored = await voiceConnectionStep(
          "conversation-open",
          loadVoiceSettings().mode,
          opening,
          VOICE_HOST_STEP_MS,
          t("Voice could not start: the conversation did not respond."),
        );
        if (generation.current !== epoch) return;
        transcriptStore.current?.bind(stored.thread, selected.historySessionId, stored.request);
        setHistoryNotice("");
        threadSummary.current = stored.thread.summary;
        recentTurns.current = stored.messages.map(({ role, text, projectIds }) => ({
          role,
          text,
          projectIds,
        }));
        history.current.set(
          latest.current.workspace
            ? scopeRef.current
              ? "global"
              : selected.projectPath
            : (selected.sessionId ?? "global"),
          voiceThreadSeed(stored.thread, stored.messages),
        );
      } catch (cause) {
        if (generation.current === epoch) historyLoadFailed(cause);
      }
    } catch (cause) {
      if (generation.current === epoch) {
        close();
        setError(voiceError(cause, t("Conversation history is unavailable.")));
      }
      return;
    }
    if (generation.current !== epoch) return;
    const mode = loadVoiceSettings().mode;
    // Cloud modes replace local recognition, the reply provider and local speech.
    if (mode !== "local") return startRealtime(epoch, REALTIME[mode]);
    // Prime native voice enumeration before the first response.
    globalThis.speechSynthesis?.getVoices();
    // The reply provider starts in parallel with the local models.
    const warmTarget = currentTarget() ?? latest.current.assistantSession;
    if (warmTarget) void warmVoiceReply(warmTarget);
    const voice = new LocalVoice(
      {
        start: () => {
          const session = currentTarget();
          const snapshot = captureSpeech();
          talker.release();
          // No-op when already warm; otherwise the provider starts while the user talks.
          if (session) void warmVoiceReply(session);
          return {
            sessionId: session?.id,
            sequence: sequence.current,
            [speechTarget]: snapshot,
          } satisfies CapturedSpeechBinding;
        },
        accept: (binding) => {
          if (generation.current !== epoch || binding.sequence !== sequence.current) return;
          sequence.current++;
          sideRequest.current?.abort();
          sideRequest.current = null;
          setMessage("");
          captureTurn((binding as CapturedSpeechBinding)[speechTarget]);
          return { ...binding, sequence: sequence.current };
        },
        interceptTranscript: (result, binding) => {
          if (generation.current !== epoch || binding.sequence !== sequence.current) return true;
          const taken = interceptSpeech(result.text) || consumeChoice(result.text);
          // A stop ends the turn before it, not words that are already being said after it.
          if (taken) binding.sequence = sequence.current;
          return taken;
        },
        transcript: (result, binding) => {
          if (generation.current === epoch) {
            lastSpokenCode.current =
              voiceLanguageCode(result.language ?? "") ?? lastSpokenCode.current;
            void spokenLanguage.current!.record(result.language).catch(() => {});
          }
          setReplyCutOff(false);
          void onSpeech(result.text, binding, epoch);
        },
        partial: (utterance) => {
          if (!utterance || generation.current === epoch) setPartialSpeech(utterance);
        },
        playback: (active) => {
          if (generation.current !== epoch) return;
          if (active) talkerView.firstAudio();
          setPlayback(active);
        },
        state: (value) => {
          if (generation.current === epoch && !sideRequest.current) setPhase(value);
        },
        error: (value, fatal) => {
          if (generation.current === epoch) {
            if (fatal) close();
            setError(voiceEngineMessage(value));
          }
        },
        speakerNotice: (value, device) => noteSpeaker(epoch, value, device),
        replyCutOff: () => {
          if (generation.current === epoch) setReplyCutOff(true);
        },
        microphoneNotice: (value, device) => noteMicrophone(epoch, value, device),
      },
      voiceLanguageCode(languageLock) ?? locale.split("-")[0],
      voiceRuntimeSettings(loadVoiceSettings()),
      audioLevel,
      {
        turnEndSilence: settings.turnEndSilence,
        allowBargeIn: settings.allowBargeIn,
        removeFillers: settings.removeFillers,
        manualTurnEnd: settings.manualTurnEnd,
        languageLock: voiceLanguageCode(languageLock),
        deviceId: loadVoiceSettings().microphoneId,
      },
    );
    client.current = voice;
    voice.setOutputMuted(speakerMutedRef.current || loadVoiceSettings().replyMode === "silent");
    try {
      await beginVoiceRuntime(voice, "local");
      if (generation.current !== epoch) return;
      await voice.connect();
      if (generation.current === epoch) setStatus("live");
    } catch (cause) {
      if (generation.current !== epoch) return;
      close();
      setError(voiceError(cause, t("Local voice could not start.")));
    }
  }
  const returnCall = useVoiceReturnCall({
    settings,
    snapshot: assistantSnapshot,
    capturePresence,
    status,
    muted,
    speakerMuted: speakerMuted || silentMode,
    available: Boolean(target) || Boolean(props.workspace),
    lastAdmittedSpeechAt,
    briefingDelivering: briefingRetry.delivering,
    start,
    stopToReady: () => stopTo("ready"),
    setPlayback,
  });
  useVoiceTalkEvent({
    status,
    start: (wake) => {
      if (!wake) setOpen(true);
      void start(wake);
    },
  });
  const visualState = voiceVisualState({ status, phase, muted, playback, error });
  const sessionProgress = useVoiceSessionProgress(target);
  const sessionStatusText =
    sessionProgress === "quiet" ? t("No recent session updates") : t("Session working");
  // One shared sampler: the panel re-renders when hearing flips, not for each level value. The
  // detached window mirrors this text, so it keeps sampling while the main window is hidden.
  const hearingInput = useVoiceHearing(audioLevel, status === "live" && !muted, detached);
  function toggleMute() {
    // A muted owner wants quiet, and one who unmutes is about to talk.
    stopLocalLine();
    setLastAdmittedSpeechAt(null);
    client.current?.mute(!muted);
    setMuted(!muted);
  }
  function beginPushToTalk() {
    if (status !== "live" || !mutedRef.current || !client.current?.beginPushToTalk()) return false;
    stopLocalLine();
    pushToTalkHeld.current = true;
    setMuted(false);
    return true;
  }
  function endPushToTalk() {
    if (!pushToTalkHeld.current) return;
    pushToTalkHeld.current = false;
    client.current?.endPushToTalk();
    setMuted(true);
  }
  function cancelPushToTalk() {
    if (!pushToTalkHeld.current) return;
    pushToTalkHeld.current = false;
    if (!client.current) return;
    client.current?.mute(true);
    setMuted(true);
  }
  const pushToTalkBinding = useVoicePushToTalk({
    enabled: open && !detached && status === "live",
    begin: beginPushToTalk,
    end: endPushToTalk,
    cancel: cancelPushToTalk,
  });
  function toggleSpeaker() {
    speakerMutedRef.current = !speakerMutedRef.current;
    if (speakerMutedRef.current) stopLocalLine();
    if (speakerMutedRef.current && briefingAbort.current && !briefingAbort.current.signal.aborted) {
      briefingAbort.current.abort();
      setPlayback(false);
    }
    client.current?.setOutputMuted(
      speakerMutedRef.current || loadVoiceSettings().replyMode === "silent",
    );
    setSpeakerMuted(speakerMutedRef.current);
  }
  function setCompact(value: boolean) {
    saveVoiceSettings({ ...loadVoiceSettings(), compact: value });
  }
  function setManualTurnEnd(manual: boolean) {
    try {
      const next = saveVoiceTurnEndChoice(manual);
      // Synchronous storage + configuration finish before another audio frame.
      client.current?.configureConversation({
        turnEndSilence: next.turnEndSilence,
        allowBargeIn: next.allowBargeIn,
        removeFillers: next.removeFillers,
        manualTurnEnd: manual,
      });
      setError((current) => (current === voiceTurnChoiceFailedText() ? "" : current));
    } catch {
      setError(voiceTurnChoiceFailedText());
    }
  }
  async function popOut(placement: Omit<VoiceOverlayPlacement, "width" | "height">) {
    if (!canDetach) return;
    try {
      // The floating window measures and fits its own content after loading.
      await openVoiceOverlay({
        ...placement,
        width: compact ? VOICE_OVERLAY_COMPACT_SIZE.width : VOICE_OVERLAY_EXPANDED_WIDTH,
        height: compact
          ? VOICE_OVERLAY_COMPACT_SIZE.height
          : Math.max(VOICE_OVERLAY_COMPACT_SIZE.height, panel.current?.offsetHeight ?? 0),
      });
      setDetached(true);
    } catch (cause) {
      setError(voiceError(cause, t("The floating voice window could not open.")));
    }
  }
  function dock() {
    setDetached(false);
    void closeVoiceOverlay().catch(() => undefined);
  }
  function onOverlayCommand(command: VoiceOverlayCommand) {
    if (command === "start") void start();
    else if (command === "finishTurn") {
      if (status === "live") client.current?.finishTurn();
    } else if (command === "manualTurnEnd") setManualTurnEnd(true);
    else if (command === "automaticTurnEnd") setManualTurnEnd(false);
    else if (command === "toggleMute") {
      if (status === "live") toggleMute();
    } else if (command === "toggleSpeaker") {
      toggleSpeaker();
    } else if (command === "beginPushToTalk") beginPushToTalk();
    else if (command === "endPushToTalk") endPushToTalk();
    else if (command === "cancelPushToTalk") cancelPushToTalk();
    else if (command === "silence") stopSpeaking();
    else if (command === "dismissError") setError("");
    else if (command === "dismissSpeechLossNotice") setSpeechLostInLiveCall(false);
    else if (command === "dismissSpeakerNotice") dismissDeviceNotices();
    else if (command === "openVoiceSettings") openSettingsSection("voice");
    else if (command === "openMicrophoneSettings") {
      if (canOpenMicrophoneSettings()) setMicRecoveryOpen(true);
    } else if (command === "disconnect") close();
    else if (command === "dock") dock();
    else if (command === "close") {
      dock();
      dismiss();
    }
  }
  const jobReviewVisible =
    !jobReview ||
    jobReview.jobs.every((row) =>
      assistantJobDraftVisible(row, (id) => {
        const project = jobReview.projects.find((project) => project.id === id);
        return (
          !!project &&
          !isProjectLocked(project.path) &&
          (props.projects ?? [{ path: currentTarget()?.cwd ?? props.projectPath ?? "" }]).some(
            (visible) => pathKey(visible.path) === pathKey(project.path),
          )
        );
      }),
    );
  const historyScopeVisible = activeHistoryBinding.current?.current?.() ?? true;
  const bodyVisible = jobReviewVisible && historyScopeVisible;
  useLayoutEffect(() => {
    if (!bodyVisible) {
      stopLocalLine();
      client.current?.silence();
      if (status === "live" || status === "connecting" || status === "reconnecting")
        stopCapture("ready", true);
    }
  }, [bodyVisible, status]);
  const shownTranscript = bodyVisible ? transcript : "",
    shownMessage = bodyVisible ? message : "",
    shownError = bodyVisible ? error : "";
  const speechLossNotice =
    bodyVisible && status === "live" && speechLostInLiveCall
      ? t("Some of your speech was lost. Please say it again.")
      : "";
  // Only for the devices that are still chosen, and only during the call.
  const shownDeviceNotice =
    status === "live" || status === "reconnecting"
      ? [
          replyCutOff && t("The reply was cut off. Ask again."),
          speakerNotice.device === (settings.speakerOutputId ?? "") && speakerNotice.text,
          microphoneNotice.device === (settings.microphoneId ?? "") && microphoneNotice.text,
        ]
          .filter(Boolean)
          .join(" ")
      : "";
  const chatTurns = useVoiceChatTurns(
    shownTranscript,
    shownMessage,
    bodyVisible,
    transcriptTurn,
    bodyVisible && status === "live" && !muted ? partialSpeech : undefined,
    replyId,
  );
  const scopeTitle =
    props.workspace && globalScope
      ? t("All projects")
      : target?.title ||
        props.projects?.find((project) => project.path === props.projectPath)?.name ||
        props.projectPath?.split(/[\\/]/).pop() ||
        t("Select a session");
  const visibleToolActivities = bodyVisible
    ? toolActivities.filter((entry) =>
        !entry.projectPath
          ? globalScope
          : !isProjectLocked(entry.projectPath) &&
            (props.projects ?? [{ path: target?.cwd ?? props.projectPath ?? "" }]).some(
              (project) => pathKey(project.path) === pathKey(entry.projectPath),
            ),
      )
    : [];
  // The overlay window mirrors the same call and owner-wait status.
  const approvals = useVoiceApprovals(visibleToolActivities);
  const awaitsOwner = () =>
    Boolean(
      pendingChoice.current || pendingJobs.current || preparingChoice.current || approvals.waiting,
    );
  const talkerView = useVoiceTalker({
    turn: () =>
      activeHistoryBinding.current && {
        binding: activeHistoryBinding.current,
        transcript: ownerSpeech.current,
        addressed: turnAddressed.current,
        ...(turnAllowedProjectPaths.current.includes(turnProjectPath.current)
          ? { projectPath: turnProjectPath.current }
          : {}),
        ...(turnHistorySession.current ? { sessionId: turnHistorySession.current } : {}),
      },
    dialogue: async (binding) => {
      const scope = await binding.scope?.();
      return recentTurns.current
        .filter((turn) => turn.text.trim() && scope && voiceAnswerVisible(turn, scope))
        .map(({ role, text }) => ({ role, text }));
    },
    awaitsOwner,
    lastReply: () => lastDeliveredAssistant.current,
    visible: async (answers) => {
      const scope = await activeHistoryBinding.current?.scope?.();
      return (
        voiceDisclosureCurrent() &&
        answers.every((answer) =>
          scope ? voiceAnswerVisible(answer, scope) : answer.projectIds?.length === 0,
        )
      );
    },
    beforeTelling: async () => causalGeneration.current?.invalidate("unverified-tool"),
    window: {
      tools: () =>
        voiceWindowTools([
          ...windowWorkspaceTools(),
          ...(canChangeCompanionView() ? [voiceEndCallTool] : []),
        ]),
      run: async (name, input, call) => {
        const epoch = generation.current;
        if (name === voiceEndCallTool.name) {
          const revision = turnRevision.current;
          const current = () =>
            generation.current === epoch &&
            turnRevision.current === revision &&
            call.active() &&
            canChangeCompanionView() &&
            !awaitsOwner() &&
            !!call.words &&
            call.words === ownerSpeech.current;
          if (!current() || Object.keys(input).length)
            return { output: { status: "cancelled" }, projectPaths: [] };
          return {
            output: { status: "accepted" },
            projectPaths: [],
            afterReply: () => {
              if (current()) stopTo("ready");
            },
          };
        }
        const { words, said, images, attachImage } = call;
        const by = { words, said, images, attachImage };
        const tool = voiceWindowCall(name, input);
        const output =
          tool.name === "screen_guide"
            ? await guideScreen(tool.args, epoch, call.active, call, by)
            : await realtimeTool(tool.name, tool.args, epoch, call.active, call, by);
        const projectPaths = voiceWindowProjectPaths(
          { name, input, output },
          {
            projects: latest.current.projects ?? [],
            sessions: [...latest.current.sessions, ...liveSessions.current],
            ids: controlProjects.current,
            bound: turnProjectPath.current || undefined,
          },
        );
        return { output, projectPaths };
      },
    },
    leftAlone: () => {
      unansweredTurn.current = "";
      // Keep the transcript visible without passing incidental speech to the operator.
      const turns = recentTurns.current;
      const last = turns[turns.length - 1];
      if (last?.role === "user" && last.text === ownerSpeech.current.slice(-4000)) turns.pop();
    },
    ready: () => {
      if (client.current instanceof RealtimeVoice) client.current.workReady();
    },
    local: {
      quiet: !realtime && status === "live" && phase === "listening" && !playback && !choice,
      say: (notice, telling) => {
        const text = noticeText(notice, voiceLanguageCode(languageLock) ?? lastSpokenCode.current);
        if (text) tellLocally(text, undefined, telling);
        else telling.heard();
      },
    },
  });
  const { talker } = talkerView;
  const talkerWork = bodyVisible ? talkerView.work : undefined;
  const statusText = voiceStatusText({
    status,
    muted,
    playback,
    phase,
    hearingInput,
    realtime: !!realtime,
    waitingOwner:
      choice && bodyVisible
        ? "question"
        : (jobReview && jobReviewVisible) || talkerWork?.phase === "waiting_owner"
          ? "review"
          : undefined,
    leftAlone: talkerView.leftAlone,
  });
  const working = Boolean(target?.busy) || !!talkerWork;
  const workingText = talkerWorkText(talkerWork) || sessionStatusText;
  const workEntries = useVoiceWorkEntries(ledger);
  const [roomWorkDirectory, setRoomWorkDirectory] = useState<{
    environmentId: string;
    paths: ReadonlyMap<string, string>;
  }>();
  const roomProjectKey = assistantSnapshot?.jobs?.length
    ? JSON.stringify([...new Set(assistantSnapshot.jobs.flatMap(assistantJobProjectIds))].sort())
    : undefined;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Resolve Room project IDs on the current Host before displaying in-scope work.
  useEffect(() => {
    if (!open || !roomProjectKey || !assistantEnvironmentId) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 500;
    const readProjects = () => {
      void assistantRequest({ op: "projects.list" }, assistantEnvironmentId).then(
        ({ projects }) => {
          if (current && projects)
            setRoomWorkDirectory({
              environmentId: assistantEnvironmentId,
              paths: new Map(projects.map(({ id, path }) => [id, path])),
            });
        },
        (error: unknown) => {
          if (!current) return;
          setRoomWorkDirectory(undefined);
          // An unchanged job set won't trigger this effect again after a Host outage.
          if (!isTransientTransportError(error)) return;
          timer = setTimeout(readProjects, delay);
          delay = Math.min(delay * 2, 30_000);
        },
      );
    };
    readProjects();
    return () => {
      current = false;
      clearTimeout(timer);
      setRoomWorkDirectory(undefined);
    };
  }, [open, roomProjectKey, assistantEnvironmentId]);
  const roomWorkProjects =
    roomWorkDirectory?.environmentId === assistantEnvironmentId
      ? roomWorkDirectory?.paths
      : undefined;
  const visibleRoomJobs =
    bodyVisible && roomWorkProjects
      ? (assistantSnapshot?.jobs ?? []).filter((job) =>
          job.projectId
            ? assistantJobVisible(job, (id) => {
                const path = roomWorkProjects.get(id);
                return Boolean(path && voiceWorkVisible({ projectPath: path }));
              })
            : globalScope && assistantJobVisible(job, () => false),
        )
      : [];
  const roomJobsById = new Map(visibleRoomJobs.map((job) => [job.id, job]));
  const visibleLedger = bodyVisible
    ? workEntries.filter(
        (entry) =>
          voiceWorkVisible(entry) &&
          entry.jobIds.every(
            (id) => !assistantSnapshot?.jobs.some((job) => job.id === id) || roomJobsById.has(id),
          ),
      )
    : [];
  const visibleWork = voiceWorkRows(
    visibleLedger,
    visibleRoomJobs.map((job): VoiceWorkEntry => ({
      id: `room:${job.id}`,
      tool: "give_jobs",
      request: "",
      startedAt: job.createdAt,
      settledAt: job.updatedAt,
      status: "done",
      progress:
        job.status === "done" || job.status === "cancelled"
          ? "finished"
          : job.status === "failed"
            ? "failed"
            : job.status === "waiting" || job.status === "stalled"
              ? job.status
              : "working",
      projectPath: job.projectId ? roomWorkProjects?.get(job.projectId) : undefined,
      sessionIds: job.sessionIds.filter((id) => {
        const session = findSession(id);
        return session && voiceWorkVisible({ projectPath: session.cwd });
      }),
      jobIds: [job.id],
      title: job.title,
    })),
  );
  const activeWork = visibleWork.flatMap((entry) => {
    const [tone, label] = voiceWorkStatus(entry, roomJobsById);
    return tone === "running" || tone === "needs-you" ? [{ entry, tone, label }] : [];
  });
  const leadingWork = activeWork.find(({ tone }) => tone === "needs-you") ?? activeWork[0];
  const leadingProgress =
    leadingWork && leadingWork.entry.jobIds.length === 1
      ? roomJobsById.get(leadingWork.entry.jobIds[0]!)?.progress
      : undefined;
  const compactWorkSummary = leadingWork
    ? [
        leadingWork.label,
        leadingProgress && leadingProgress.total > 0
          ? `${formatNumber(leadingProgress.done)}/${formatNumber(leadingProgress.total)}`
          : undefined,
        leadingWork.entry.title || leadingWork.entry.request,
      ]
        .filter(Boolean)
        .join(", ")
    : undefined;
  function openWorkSession(entry: VoiceWorkEntry) {
    const workspace = latest.current.workspace;
    const sessionId = entry.sessionIds.find((id) => {
      const session = findSession(id);
      return session && voiceWorkVisible({ projectPath: session.cwd });
    });
    const projectPath = findSession(sessionId)?.cwd;
    if (!workspace || !sessionId || !projectPath || !voiceWorkVisible(entry)) {
      setError(t("That session is no longer available."));
      return;
    }
    void workspace
      .execute("workspace.sessions.open", {
        sessionId,
        projectPath,
        requestId: crypto.randomUUID(),
      })
      .then((result) => {
        if (result.status === "accepted" || result.status === "completed")
          applyWorkspaceSurface("project");
        else setError(t("That session is no longer available."));
      })
      .catch((cause) => setError(voiceError(cause, "That session is no longer available.")));
  }
  const reachableTargets = voiceReachableTargets({
    sessions: props.sessions,
    projects: props.projects,
    locked: isProjectLocked,
  });
  /** An empty session in the project becomes the voice target; the workspace opens it too. */
  function createProjectSession(projectPath: string) {
    const workspace = latest.current.workspace;
    if (!workspace) return;
    // Same reach as the picker: a project that is locked, private or no longer listed is refused.
    const { projects } = voiceReachableTargets({
      sessions: [],
      projects: latest.current.projects,
      locked: isProjectLocked,
    });
    if (
      isProjectLocked(projectPath) ||
      (projects && !projects.some((project) => pathKey(project.path) === pathKey(projectPath)))
    ) {
      setError(t("Could not create session."));
      return;
    }
    void workspace
      .execute("workspace.sessions.create", { projectPath, requestId: crypto.randomUUID() })
      .then((result) => {
        if ((result.status === "accepted" || result.status === "completed") && result.sessionId)
          setPinned(result.sessionId);
        else setError(t("Could not create session."));
      })
      .catch((cause) => setError(voiceTitledError(t("Could not create session."), cause)));
  }
  const currentResultTurn =
    fullScreen && status === "live" && bodyVisible ? voiceResultTurn : undefined;
  const acceptedWork =
    currentResultTurn?.revision === voiceSubmittedWork?.revision ? voiceSubmittedWork : undefined;
  const storedResultSession = useSession(acceptedWork?.sessionId);
  const resultSession = acceptedWork
    ? [storedResultSession, ...props.sessions].find(
        (session) =>
          session?.id === acceptedWork.sessionId &&
          pathKey(session.cwd) === pathKey(acceptedWork.cwd),
      )
    : undefined;
  const resultSessionVisible =
    resultSession &&
    !isProjectLocked(resultSession.cwd) &&
    (props.projects ?? [{ path: target?.cwd ?? props.projectPath ?? "" }]).some(
      (project) => pathKey(project.path) === pathKey(resultSession.cwd),
    );
  const resultTurnId = resultSessionVisible
    ? currentExecutionTools(resultSession.blocks).turnId
    : undefined;
  const boundedSession =
    resultSession &&
    acceptedWork &&
    resultTurnId &&
    resultTurnId !== acceptedWork.previousTurnId &&
    resultSession.blocks.find((block) => block.id === resultTurnId)?.text.trim() ===
      acceptedWork.text
      ? resultSession
      : undefined;
  const resultActivities = currentResultTurn
    ? visibleToolActivities.filter((entry) => entry.startedAt >= currentResultTurn.since)
    : [];
  const visiblePresentation =
    currentResultTurn && presentedResult ? presentedResult.result : undefined;
  // A lock change after the read hides the report: its figures were filtered under the old lock.
  const visibleUsage =
    currentResultTurn &&
    usageReport?.revision === currentResultTurn.revision &&
    usageReport.lock === getGroupLockView()
      ? usageReport.report
      : undefined;
  const hasLiveResults = Boolean(
    visiblePresentation ||
    visibleUsage ||
    voiceLiveResults(boundedSession, resultActivities).length,
  );
  const visibleDestination =
    currentResultTurn &&
    workDestination?.revision === currentResultTurn.revision &&
    !isProjectLocked(workDestination.target.projectPath) &&
    !choice &&
    !jobReview
      ? workDestination.target
      : undefined;
  const hasWorkPanel = hasLiveResults || Boolean(visibleDestination);
  const workPanelOpen = hasWorkPanel && hiddenResults !== currentResultTurn?.revision;
  const onWorkspaceOutlet = props.onWorkspaceOutlet;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Publishes the mounted call drawer to the shell's existing pane owners.
  useLayoutEffect(() => {
    if (
      !fullScreen ||
      !onWorkspaceOutlet ||
      !visibleDestination ||
      !workPanelOpen ||
      !workPanel.current
    )
      return;
    onWorkspaceOutlet({
      ...visibleDestination,
      element: workPanel.current,
      overlay: workspaceOverlay,
    });
    return () => onWorkspaceOutlet(undefined);
  }, [fullScreen, onWorkspaceOutlet, visibleDestination, workPanelOpen, workspaceOverlay]);
  function enterFullScreen() {
    if (detached) dock();
    setOpen(true);
    setFullScreen(true);
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Moves DOM focus into the shared overlay after the fullscreen transition.
  useLayoutEffect(() => {
    if (fullScreen) compactToggle.current?.focus();
  }, [fullScreen]);
  useVoiceOverlayHost({
    detached: open && detached,
    level: audioLevel,
    outputLevel,
    state: {
      status,
      visualState,
      statusText,
      title: identity.title,
      name: identity.name || identity.title,
      scope: scopeTitle,
      callVisual: settings.callVisual,
      chatTurns,
      choice: bodyVisible ? choice : null,
      jobReview: jobReviewVisible ? jobReview : null,
      muted,
      speakerMuted,
      working,
      workingStatus: workingText,
      waitingApproval: approvals.waiting,
      activity: visibleToolActivities.map((entry) => ({
        ...entry,
        elapsedMs: entry.elapsedMs ?? elapsedSince(entry.startedAt),
      })),
      canStart: Boolean(target) || Boolean(props.workspace),
      transcript: shownTranscript,
      message: shownMessage,
      error: shownError,
      notice: historyNotice,
      speechLossNotice,
      speakerNotice: shownDeviceNotice,
      manualTurnEnd: settings.manualTurnEnd === true,
    },
    onCommand: onOverlayCommand,
    onReviewApproval: (id) => {
      if (approvals.present(id)) dock();
    },
    onChoice: (id, reply) => {
      if (pendingChoice.current?.choice.id === id) answerChoice(reply);
    },
    onChoiceRetry: (id) => {
      if (pendingChoice.current?.choice.id === id) void retryChoice();
    },
    onJobReview: (id, action, rows) => {
      if (pendingJobs.current?.review.id !== id) return;
      if (action === "change" && rows) changeJobReview(rows);
      else if (action === "start" && rows) void startReviewedJobs(rows);
      else if (action === "cancel") cancelJobReview();
    },
    // Closed natively, or its owner reloaded: bring the controls home.
    onClosed: () => setDetached(false),
    onStopWaiting: (id) => {
      if (visibleToolActivities.some((entry) => entry.id === id))
        toolActivity.current?.stopWaiting(id);
    },
    onError: () => setError(t("Voice window could not connect. Return to the app and retry.")),
  });
  const summary = voiceSummaryLine({
    message: shownMessage,
    transcript: shownTranscript,
    error: shownError || historyNotice,
    speechLossNotice,
    statusText:
      hearingInput && status === "live" && !muted && !playback && phase === "listening"
        ? t("Sound detected")
        : statusText,
  });
  const panelDrag = useVoicePanelDrag({
    panel,
    canDetach,
    onDetaching: setDetaching,
    onPosition: setPosition,
    onPopOut: (placement) => void popOut(placement),
  });
  // Where the closed launcher docks; the open panel follows the same footer or rail (styles .panel[data-dock]).
  const launcherSlot = useVoiceLauncherSlot();
  const dockMode = launcherSlot
    ? launcherSlot.hasAttribute("data-compact")
      ? "rail"
      : "footer"
    : undefined;
  const moveName = t("Move voice window");
  const moveHint = canDetach
    ? t("Drag outside the app to float it. Use arrow keys to reposition.")
    : t("Use arrow keys to reposition.");
  const micRecoveryDialog = micRecoveryOpen ? (
    <PermissionSetupDialog id="microphone" onClose={() => setMicRecoveryOpen(false)} />
  ) : null;
  if (open && detached && !props.wakeControls)
    return (
      <>
        <VoiceReturnButton ref={launcher} onReturn={dock} />
        {micRecoveryDialog}
      </>
    );
  const launcherControl =
    !open || props.wakeControls ? (
      <VoiceLauncher
        ref={launcher}
        visual={settings.visual}
        name={identity.name}
        avatar={assistantSnapshot?.profile.avatar}
        state={visualState}
        returnToWindow={open && detached}
        wakeControls={props.wakeControls}
        onOpen={() => {
          if (open) {
            if (detached) dock();
            else panel.current?.focus();
            return;
          }
          try {
            const saved = JSON.parse(localStorage.getItem("bycoda:voice-position") ?? "null") as {
              x?: unknown;
              y?: unknown;
            } | null;
            if (
              typeof saved?.x === "number" &&
              Number.isFinite(saved.x) &&
              typeof saved.y === "number" &&
              Number.isFinite(saved.y)
            )
              setPosition({ x: saved.x, y: saved.y });
          } catch {
            /* Position storage is optional. */
          }
          setOpen(true);
        }}
      />
    ) : null;
  if (!open || detached)
    return (
      <>
        {launcherControl}
        {micRecoveryDialog}
      </>
    );
  const handle = (
    <Button
      touchTarget="control"
      iconOnly
      shape="pill"
      variant="ghost"
      label={moveName}
      aria-description={moveHint}
      className={styles.drag}
      stretch={compact}
      data-drag-handle=""
      onKeyDown={panelDrag.onHandleKeyDown}
    >
      {compact ? (
        <VoiceVisualizer
          visual={settings.visual}
          state={visualState}
          working={Boolean(target?.busy)}
          level={audioLevel}
          small
        />
      ) : (
        <GripVertical className="icon-sm" />
      )}
    </Button>
  );
  const companionPanel = (
    <Text
      as="section"
      size="caption"
      tone="neutral"
      leading="inherit"
      ref={panel}
      aria-label={t("Voice companion")}
      role={fullScreen ? "dialog" : undefined}
      aria-modal={fullScreen || undefined}
      {...surfaceAttributes(
        {
          variant: fullScreen ? "opaque-canvas" : "floating",
          frame: detaching ? "focus" : shownError ? "danger" : "pane",
          radius: fullScreen ? undefined : compact ? "pill" : "panel",
        },
        styles.panel,
      )}
      data-compact={compact || undefined}
      data-full-screen={fullScreen || undefined}
      data-live-call={(fullScreen && status === "live") || undefined}
      data-work-panel={(fullScreen && workPanelOpen) || undefined}
      data-dock={dockMode}
      data-detaching={detaching || undefined}
      data-voice-state={visualState}
      tabIndex={-1}
      style={
        position && !fullScreen
          ? { left: position.x, top: position.y, right: "auto", bottom: "auto" }
          : undefined
      }
    >
      <VoiceCompanionView
        compact={compact}
        status={status}
        handle={fullScreen ? null : handle}
        headerDrag={fullScreen ? undefined : panelDrag.header}
        resize={fullScreen ? null : <VoicePanelResize panel={panel} onPosition={setPosition} />}
        fullScreen={fullScreen}
        workPanelRef={workPanel}
        workPanelRequest={workPanelRequest}
        workPanelLabel={
          visibleDestination?.kind === "tools"
            ? t("Conversation tools")
            : visibleDestination?.kind === "session"
              ? t("Sessions")
              : undefined
        }
        workPanelToggleRef={workPanelToggle}
        onToggleWorkPanel={
          hasWorkPanel
            ? workPanelOpen
              ? closeWorkPanel
              : () => setHiddenResults(undefined)
            : undefined
        }
        showWorkPanel={fullScreen && workPanelOpen}
        workPanel={
          fullScreen && workPanelOpen && !visibleDestination ? (
            <VoiceLiveWorkspace
              session={boundedSession}
              activities={resultActivities}
              presented={visiblePresentation}
              presentedVersion={presentedResult?.version}
              onPresentedAction={runPresentedAction}
              usageReport={visibleUsage}
            />
          ) : null
        }
        onToggleFullScreen={fullScreen ? exitFullScreen : enterFullScreen}
        panel={panel}
        sideKey={choice?.id ?? jobReview?.id}
        visualState={visualState}
        working={working}
        audioLevel={audioLevel}
        outputLevel={outputLevel}
        callVisual={settings.callVisual}
        title={identity.title}
        name={identity.name}
        scopeTitle={scopeTitle}
        targetTitle={target?.title}
        projectPath={
          (props.workspace && globalScope
            ? // Global routing asks for the project unless only one is reachable; neither a leftover
              // project-scope pin nor the rail's current project is a destination it honours.
              reachableTargets.projects?.length === 1
              ? reachableTargets.projects[0]?.path
              : undefined
            : target?.cwd || props.projectPath) || undefined
        }
        summary={compact && !shownError && compactWorkSummary ? compactWorkSummary : summary}
        muted={muted}
        speakerMuted={speakerMuted}
        manual={settings.manualTurnEnd === true}
        statusText={statusText}
        sessionStatusText={workingText}
        startDisabled={!target && !props.workspace}
        pushHint={
          status === "live" && muted && pushToTalkBinding
            ? t("Hold {p1} to talk", { p1: pushToTalkBinding })
            : ""
        }
        workspace={Boolean(props.workspace)}
        globalScope={globalScope}
        canDetach={canDetach && !fullScreen}
        toolActivities={visibleToolActivities}
        onReviewApproval={
          approvals.waiting ? () => approvals.present(approvals.waiting!) : undefined
        }
        hasWork={visibleWork.length > 0}
        activeWorkCount={activeWork.length}
        liveAgents={
          bodyVisible && (
            <VoiceLiveAgents
              sessions={reachableTargets.sessions}
              elsewhere={props.liveAgents}
              compact={compact}
              visible={(cwd) =>
                !isProjectLocked(cwd) &&
                (!reachableTargets.projects ||
                  reachableTargets.projects.some(
                    (project) => pathKey(project.path) === pathKey(cwd),
                  )) &&
                (globalScope || pathKey(cwd) === pathKey(target?.cwd ?? props.projectPath ?? ""))
              }
              onOpenSession={
                props.onOpenLiveSession
                  ? (id, cwd) => {
                      const current =
                        findSession(id) ??
                        latest.current.liveAgents?.find((agent) => agent.id === id);
                      if (
                        current &&
                        pathKey(current.cwd) === pathKey(cwd) &&
                        voiceWorkVisible({ projectPath: cwd })
                      )
                        latest.current.onOpenLiveSession?.(id);
                      else setError(t("That session is no longer available."));
                    }
                  : undefined
              }
            />
          )
        }
        voiceWork={
          <VoiceWorkList
            entries={visibleWork}
            jobs={roomJobsById}
            onOpenSession={props.workspace ? openWorkSession : undefined}
          />
        }
        chatTurns={chatTurns}
        error={shownError}
        onDismissError={() => setError("")}
        speechLossNotice={speechLossNotice}
        onDismissSpeechLossNotice={() => setSpeechLostInLiveCall(false)}
        speakerNotice={shownDeviceNotice}
        onDismissSpeakerNotice={dismissDeviceNotices}
        liveText={
          compact
            ? [shownError || statusText, working ? workingText : "", compactWorkSummary]
                .filter(Boolean)
                .join(". ")
            : jobReview && !detached && !jobReviewVisible
              ? t("The selected project is no longer visible.")
              : shownMessage
        }
        toggleRef={compactToggle}
        sessionPicker={
          !props.workspace || !globalScope ? (
            <div className={styles.target}>
              <VoiceSessionPicker
                sessions={reachableTargets.sessions}
                projects={props.workspace ? reachableTargets.projects : undefined}
                activeId={props.activeId}
                pinned={pinned}
                onPin={setPinned}
                onNewSession={props.workspace ? createProjectSession : undefined}
              />
            </div>
          ) : null
        }
        choice={
          choice && !detached && bodyVisible ? (
            <VoiceChoiceCard
              choice={choice}
              onRetry={() => void retryChoice()}
              onReply={answerChoice}
            />
          ) : null
        }
        jobReview={
          jobReview && !detached ? (
            jobReviewVisible ? (
              <VoiceJobReview
                key={jobReview.id}
                review={{
                  ...jobReview,
                  projects: jobReview.projects.filter(
                    (project) =>
                      !isProjectLocked(project.path) &&
                      (
                        props.projects ?? [
                          { path: currentTarget()?.cwd ?? props.projectPath ?? "" },
                        ]
                      ).some((visible) => pathKey(visible.path) === pathKey(project.path)),
                  ),
                }}
                onChange={changeJobReview}
                onStart={(rows) => void startReviewedJobs(rows)}
                onCancel={cancelJobReview}
              />
            ) : (
              <div>
                <Text as="p" size="inherit" tone="inherit">
                  {t("The selected project is no longer visible.")}
                </Text>
                <Button disabled={jobReview.busy} onClick={cancelJobReview}>
                  {t("Cancel")}
                </Button>
              </div>
            )
          ) : null
        }
        recovery={
          <VoiceCompanionRecovery
            error={error}
            shownError={shownError}
            historyNotice={historyNotice}
            ruleNotice={ruleNotice}
            returnNotice={returnCall.notice}
            briefing={briefingRetry}
            rulePending={ownerRuleWrites.current.hasPending}
            savingRule={savingRule}
            onSaveConversation={() => {
              transcriptStore.current?.finish();
              void transcriptStore.current
                ?.retry()
                .then(() => {
                  setError("");
                  setHistoryNotice("");
                })
                .catch(() => setError(t("Conversation was not saved. Retry.")));
            }}
            onRetryHistory={retryHistoryLoad}
            onSaveRule={() => void saveOwnerRule()}
            onTalkNow={returnCall.talkNow}
          />
        }
        onScopeChange={(value) => {
          if (scopeRef.current !== value && pendingChoice.current?.projectChoice) releaseChoice();
          scopeRef.current = value;
          setGlobalScope(value);
          clearHistoryLoadNotice();
        }}
        onFloat={() => {
          const rect = panel.current?.getBoundingClientRect();
          void popOut({ fromCursor: false, x: rect?.x ?? 0, y: rect?.y ?? 0 });
        }}
        onStopWaiting={(id) => toolActivity.current?.stopWaiting(id)}
        onStopWork={() => {
          if (talker.running) stopTalkerWork();
          else if (target) props.onStop(target.id);
        }}
        onStart={() => void start()}
        onClose={close}
        onDismiss={dismiss}
        onToggleCompact={() => {
          exitFullScreen();
          setCompact(!compact);
        }}
        onToggleMute={toggleMute}
        onToggleSpeaker={toggleSpeaker}
        onSilence={stopSpeaking}
        onFinish={() => client.current?.finishTurn()}
        onManualChange={setManualTurnEnd}
      />
    </Text>
  );
  return (
    <>
      {launcherControl}
      <OverlayParent.Provider value={workspaceOverlay}>{companionPanel}</OverlayParent.Provider>
      {micRecoveryDialog}
    </>
  );
}
