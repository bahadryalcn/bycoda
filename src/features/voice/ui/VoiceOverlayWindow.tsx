import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Button } from "../../../shared/ui/Button";
import { Heading } from "../../../shared/ui/Heading";
import {
  canOpenMicrophoneSettings,
  isMicrophoneBlocked,
  microphoneBlockedMessage,
} from "../model/microphoneAccess";
import { isVoiceSetupError } from "./MicrophoneRecoveryAction";
import { AppWindow, Maximize2, Minus, TriangleAlert } from "../../../shared/ui/icons";
import { listenWindowAsync } from "../../../platform/tauri/listenWindow";
import { t, useLocale } from "../../../shared/i18n";
import {
  VOICE_OVERLAY_COMMAND_EVENT,
  VOICE_OVERLAY_CHOICE_EVENT,
  VOICE_OVERLAY_JOB_EVENT,
  VOICE_OVERLAY_ACTIVITY_EVENT,
  VOICE_OVERLAY_APPROVAL_EVENT,
  VOICE_OVERLAY_COMPACT_SIZE,
  VOICE_OVERLAY_EXPANDED_WIDTH,
  VOICE_OVERLAY_LEVEL_EVENT,
  VOICE_OVERLAY_STATE_EVENT,
  voiceSummaryLine,
  type VoiceOverlayCommand,
  type VoiceOverlayState,
} from "../model/voiceOverlay";
import { loadVoiceSettings, saveVoiceSettings, useVoiceSettings } from "../model/voiceSettings";
import {
  VOICE_SIDE_PANEL_GAP,
  VOICE_SIDE_PANEL_WIDTH,
  voiceOverlaySide,
  type VoiceOverlaySide,
} from "../model/voiceSidePanel";
import { VoiceOverlayMoreMenu } from "./VoiceOverlayMoreMenu";
import { VoiceVisualizer } from "./VoiceVisualizer";
import { VoicePillCall, VoicePillHeading } from "./companion/VoiceCallPill";

import { VoiceCompanionControls } from "./companion/VoiceCompanionControls";
import { VoiceCompanionStatus } from "./companion/VoiceCompanionStatus";
import { callArtworkState } from "./companion/voiceCallArtwork";
import { VoiceChatTranscript } from "./companion/VoiceChatTranscript";
import styles from "./VoiceOverlayWindow.module.css";
import { VoiceChoiceCard } from "./VoiceChoiceCard";
import { VoiceJobReview } from "./VoiceJobReview";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { LiveText } from "../../../shared/ui/LiveText";
import { VoiceToolActivityPanel } from "./VoiceToolActivityPanel";
import { VoiceErrorDetails, voiceErrorReason, voiceErrorTitle } from "./companion/VoiceErrorNotice";
import { monotonicNow } from "../../../shared/lib/time/timestamps";
import { useVoicePushToTalk } from "./useVoicePushToTalk";

const MOVES: Record<string, [number, number]> = {
  ArrowLeft: [-16, 0],
  ArrowRight: [16, 0],
  ArrowUp: [0, -16],
  ArrowDown: [0, 16],
};

const OWNER_UNREACHABLE = () =>
  t("The app window did not receive that. Return to the app and try again.");

/**
 * Always-on-top mirror of one workspace window's voice companion. It owns no
 * audio: every action is a command the workspace window carries out. Native
 * `title` tooltips are used because in-page tooltips would be clipped by this
 * small window.
 */
export function VoiceOverlayWindow({ owner }: { owner: string }) {
  useLocale();
  const settings = useVoiceSettings();
  const [state, setState] = useState<VoiceOverlayState | null>(null);
  const [menuNotice, setMenuNotice] = useState("");
  const [chatShown, setChatShown] = useState(false);
  const compact =
    settings.compact &&
    !state?.choice &&
    !state?.jobReview &&
    !state?.waitingApproval &&
    !menuNotice;
  function menuFailed() {
    setMenuNotice(t("The menu could not be opened. Try again."));
  }
  function changeTurnMode(manual: boolean) {
    setMenuNotice("");
    send(manual ? "manualTurnEnd" : "automaticTurnEnd");
  }
  const level = useRef(0);
  const outputLevel = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const sideScroller = useRef<HTMLElement>(null);
  const openKey = state?.choice?.id ?? state?.jobReview?.id ?? "";
  // Which way the window grows for the open question, decided once per question.
  const [sideFor, setSideFor] = useState<{ key: string; side: VoiceOverlaySide }>();
  const side = openKey && sideFor?.key === openKey ? sideFor.side : undefined;
  const beside = side === "left" || side === "right" ? side : undefined;
  useEffect(() => {
    if (!openKey) return;
    let current = true;
    invoke<{ left: number; right: number }>("voice_overlay_room")
      .then((room) => voiceOverlaySide(room))
      .catch((): VoiceOverlaySide => "inline")
      .then((next) => {
        if (current) setSideFor({ key: openKey, side: next });
      });
    return () => {
      current = false;
    };
  }, [openKey]);
  useEffect(() => {
    if (!beside) return;
    // After the card focuses its first option, bring the answer actions into view.
    const frame = requestAnimationFrame(() => {
      const node = sideScroller.current;
      if (node) node.scrollTop = node.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [openKey, beside]);
  const grownLeft = useRef(false);

  useEffect(() => {
    let disposed = false;
    const stops: (() => void)[] = [];
    const keep = (stop: () => void) => {
      if (disposed) stop();
      else stops.push(stop);
    };
    const subscriptions = Promise.all([
      listenWindowAsync<VoiceOverlayState>(VOICE_OVERLAY_STATE_EVENT, ({ payload }) =>
        setState({
          ...payload,
          activity: payload.activity?.map((entry) => ({
            ...entry,
            startedAt: monotonicNow() - (entry.elapsedMs ?? 0),
            elapsedMs:
              entry.state === "running" || entry.state === "waiting-owner"
                ? undefined
                : entry.elapsedMs,
          })),
        }),
      ).then(keep),
      listenWindowAsync<{ input: number; output: number }>(
        VOICE_OVERLAY_LEVEL_EVENT,
        ({ payload }) => {
          level.current = Number.isFinite(payload?.input) ? payload.input : 0;
          outputLevel.current = Number.isFinite(payload?.output) ? payload.output : 0;
        },
      ).then(keep),
    ]);
    // Ask for the current state once both listeners exist.
    void subscriptions
      .then(() => {
        if (!disposed) send("sync");
      })
      .catch(() => {
        if (!disposed)
          setMenuNotice(t("Voice window could not connect. Return to the app and retry."));
      });
    return () => {
      disposed = true;
      stops.forEach((stop) => stop());
    };
  }, []);

  // The native window follows the content, so expanding never clips the conversation.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    let last = "";
    // Opening on the left moves the window's left edge out, and back when it closes, so the
    // companion itself stays where it was.
    const extra = VOICE_SIDE_PANEL_WIDTH + VOICE_SIDE_PANEL_GAP;
    const left = beside === "left" && !compact;
    let shift = (grownLeft.current ? extra : 0) - (left ? extra : 0);
    grownLeft.current = left;
    const fit = () => {
      const width =
        (compact ? VOICE_OVERLAY_COMPACT_SIZE.width : VOICE_OVERLAY_EXPANDED_WIDTH) +
        (beside && !compact ? extra : 0);
      const height = compact
        ? VOICE_OVERLAY_COMPACT_SIZE.height
        : Math.ceil(element.getBoundingClientRect().height);
      const key = `${width}x${height}`;
      if (key === last && !shift) return;
      last = key;
      const shiftX = shift;
      shift = 0;
      void invoke("voice_overlay_fit", { width, height, ...(shiftX ? { shiftX } : {}) }).catch(
        () => undefined,
      );
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [compact, beside]);

  /** Every overlay action is an event to the owner window; a closed or reloaded owner rejects it. */
  function emitOwner(event: string, payload: unknown, onFailure?: () => void) {
    void emitTo(owner, event, payload).catch(() => {
      onFailure?.();
      setMenuNotice(OWNER_UNREACHABLE());
    });
  }
  function send(command: VoiceOverlayCommand) {
    emitOwner(VOICE_OVERLAY_COMMAND_EVENT, command);
  }
  /** Marks the open question as not sent, so the card keeps the typed answer and allows sending again. */
  function choiceNotSent(id: string) {
    setState((current) =>
      current?.choice?.id === id
        ? {
            ...current,
            choice: {
              ...current.choice,
              prompt: { ...current.choice.prompt, delivery: "failed" },
            },
          }
        : current,
    );
  }
  function showApp(onShown: () => void) {
    void invoke("voice_overlay_show_owner")
      .then(onShown)
      .catch(() => setMenuNotice(OWNER_UNREACHABLE()));
  }
  function setCompact(value: boolean) {
    saveVoiceSettings({ ...loadVoiceSettings(), compact: value });
  }
  function onHandleKey(event: KeyboardEvent) {
    const move = MOVES[event.key];
    if (!move) return;
    event.preventDefault();
    void invoke("voice_overlay_nudge", { dx: move[0], dy: move[1] }).catch(() => undefined);
  }

  const status = state?.status ?? "connecting";
  const muted = state?.muted ?? false;
  useVoicePushToTalk({
    enabled: status === "live",
    begin: () => {
      if (!state?.muted) return false;
      send("beginPushToTalk");
      return true;
    },
    end: () => send("endPushToTalk"),
    cancel: () => send("cancelPushToTalk"),
  });
  const speakerMuted = state?.speakerMuted ?? false;
  const statusText = state?.statusText ?? t("Connecting voice…");
  const summary = state ? voiceSummaryLine(state) : statusText;
  const artwork = callArtworkState(status, state?.visualState ?? "connecting");
  const turns = state?.chatTurns ?? [
    ...(state?.transcript ? [{ id: 0, role: "owner" as const, text: state.transcript }] : []),
    ...(state?.message ? [{ id: 1, role: "assistant" as const, text: state.message }] : []),
  ];
  const lastTurn = turns[turns.length - 1];
  const moveName = t("Move voice window");
  const moveHint = t("Use arrow keys to reposition.");
  const startDisabledReason = state
    ? t("Select a workspace or session to start voice.")
    : t("Connecting voice…");
  const title = state?.title || t("Voice companion");
  // One close: the floating window returns to the app and voice keeps running,
  // matching the native close. Disconnect stays an explicit body action.
  const backLabel = t("Return voice companion to the app");
  function returnToApp() {
    showApp(() => send("dock"));
  }
  function reviewApproval(id: string) {
    showApp(() => emitOwner(VOICE_OVERLAY_APPROVAL_EVENT, id));
  }
  const sizeLabel = t("Compact voice companion");
  const errorRecoveryAction = !state?.error
    ? undefined
    : isVoiceSetupError(state.error)
      ? {
          label: t("Voice settings"),
          onClick: () => showApp(() => send("openVoiceSettings")),
        }
      : canOpenMicrophoneSettings() && isMicrophoneBlocked(state.error)
        ? {
            label: t("Review access"),
            onClick: () => showApp(() => send("openMicrophoneSettings")),
          }
        : undefined;

  // Questions and job review open in a panel beside the companion when the screen has room.
  const questions = (
    <>
      {state?.choice ? (
        <VoiceChoiceCard
          choice={state.choice}
          onRetry={() => {
            emitOwner(VOICE_OVERLAY_CHOICE_EVENT, { id: state.choice!.id, action: "retry" });
          }}
          onReply={(reply) => {
            const id = state.choice!.id;
            emitOwner(VOICE_OVERLAY_CHOICE_EVENT, { id, reply }, () => choiceNotSent(id));
          }}
        />
      ) : null}
      {state?.jobReview ? (
        <VoiceJobReview
          key={state.jobReview.id}
          review={state.jobReview}
          onChange={(rows) => {
            emitOwner(VOICE_OVERLAY_JOB_EVENT, { id: state.jobReview!.id, action: "change", rows });
          }}
          onStart={(rows) => {
            emitOwner(VOICE_OVERLAY_JOB_EVENT, { id: state.jobReview!.id, action: "start", rows });
          }}
          onCancel={() => {
            emitOwner(VOICE_OVERLAY_JOB_EVENT, { id: state.jobReview!.id, action: "cancel" });
          }}
        />
      ) : null}
    </>
  );

  const handle = (
    <Button
      iconOnly
      shape="pill"
      variant="ghost"
      label={moveName}
      aria-description={moveHint}
      className={styles.handle}
      onPointerDown={(event) => {
        if (event.button !== 0 || event.detail > 1) return;
        void getCurrentWebviewWindow()
          .startDragging()
          .catch(() => undefined);
      }}
      onKeyDown={onHandleKey}
    >
      <VoiceVisualizer
        visual={settings.visual}
        state={state?.visualState ?? "connecting"}
        working={Boolean(state?.working)}
        level={level}
        small="icon"
      />
    </Button>
  );

  return (
    <div ref={root} className={styles.window} data-side={compact ? undefined : beside}>
      <Text
        as="main"
        size="caption"
        tone="neutral"
        leading="inherit"
        {...surfaceAttributes(
          {
            variant: "floating",
            frame: state?.error ? "danger" : "pane",
            radius: compact ? "pill" : "panel",
          },
          styles.panel,
        )}
        aria-label={t("Voice companion")}
        data-compact={compact || undefined}
        data-voice-state={state?.visualState}
        // Empty surface drags too; controls keep their own pointer behavior.
        onPointerDown={(event) => {
          if (event.button !== 0 || event.target !== event.currentTarget) return;
          void getCurrentWebviewWindow()
            .startDragging()
            .catch(() => undefined);
        }}
      >
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Native title bar supports dragging and arrow-key movement; nested buttons retain their own actions. */}
        <header
          className={styles.header}
          tabIndex={compact ? undefined : 0}
          aria-label={compact ? undefined : moveName}
          aria-description={compact ? undefined : moveHint}
          onKeyDown={(event) => {
            if (!compact && event.target === event.currentTarget) onHandleKey(event);
          }}
          onPointerDown={(event) => {
            if (compact || event.button !== 0 || (event.target as Element).closest("button"))
              return;
            void getCurrentWebviewWindow()
              .startDragging()
              .catch(() => undefined);
          }}
        >
          {compact && handle}
          {/* Popovers are clipped by this small window, so the mark expands it to the message. */}
          {state?.error && compact && (
            <Button
              iconOnly
              shape="pill"
              variant="ghost"
              tone="danger"
              data-voice-error=""
              label={voiceErrorTitle(state.error)}
              onClick={() => setCompact(false)}
            >
              <TriangleAlert className="icon-sm" />
            </Button>
          )}
          {compact ? (
            <VoicePillHeading
              level={1}
              name={state?.name || title}
              scope={state?.scope}
              summary={summary}
            />
          ) : (
            <Text as="div" size="inherit" tone="inherit" leading="snug" className={styles.heading}>
              <OverflowTooltip label={title}>
                <Heading size="caption" leading="snug" level={1} truncate>
                  {title}
                </Heading>
              </OverflowTooltip>
              {state?.scope ? (
                <OverflowTooltip label={state.scope}>
                  <Text size="caption" tone="secondary" leading="snug" truncate>
                    {state.scope}
                  </Text>
                </OverflowTooltip>
              ) : null}
            </Text>
          )}
          {compact && (
            <VoicePillCall
              status={status}
              muted={muted}
              startDisabled={!state?.canStart}
              startDisabledReason={startDisabledReason}
              onStart={() => send("start")}
              onToggleMute={() => send("toggleMute")}
              onClose={() => send("disconnect")}
            />
          )}
          {!compact && (
            <VoiceToolActivityPanel
              entries={state?.activity ?? []}
              onStopWaiting={(id) => {
                emitOwner(VOICE_OVERLAY_ACTIVITY_EVENT, id);
              }}
            />
          )}
          {compact ? (
            <>
              <VoiceOverlayMoreMenu
                live={status === "live"}
                manual={state?.manualTurnEnd === true}
                muted={muted}
                speakerMuted={speakerMuted}
                disabled={!state}
                onFinish={() => send("finishTurn")}
                onToggleSpeaker={() => send("toggleSpeaker")}
                onReturn={returnToApp}
                onError={menuFailed}
              />
              <Button
                iconOnly
                shape="pill"
                variant="ghost"
                label={t("Expand voice companion")}
                aria-expanded={false}
                onClick={() => setCompact(false)}
              >
                <Maximize2 className="icon-sm" />
              </Button>
            </>
          ) : (
            <>
              <Button
                iconOnly
                shape="pill"
                variant="ghost"
                label={sizeLabel}
                aria-expanded
                onClick={() => setCompact(true)}
              >
                <Minus className="icon-sm" />
              </Button>
              <Button iconOnly shape="pill" variant="ghost" label={backLabel} onClick={returnToApp}>
                <AppWindow className="icon-sm" />
              </Button>
            </>
          )}
        </header>
        <LiveText
          {...surfaceAttributes({ frame: "none" }, "sr-only")}
          size="secondary"
          weight="medium"
          leading="normal"
          text={[
            compact && (state?.error ? voiceErrorTitle(state.error) : statusText),
            compact && state?.working && (state.workingStatus || t("Session working")),
            compact && state?.speechLossNotice,
            compact && state?.speakerNotice,
          ]
            .filter(Boolean)
            .join(". ")}
        />
        {!compact && (
          <>
            <div
              className={styles.body}
              data-call-stage=""
              data-call-live={status === "live" || undefined}
            >
              <VoiceCompanionStatus
                artwork={artwork}
                working={Boolean(state?.working)}
                audioLevel={level}
                outputLevel={outputLevel}
                visual={state?.callVisual}
                statusText={state?.error ? voiceErrorTitle(state.error) : statusText}
                statusError={Boolean(state?.error)}
                sessionStatusText={state?.workingStatus || t("Session working")}
                yielding={status !== "live" && Boolean(state?.error)}
                caption={chatShown ? "" : (lastTurn?.text ?? "")}
                captionPartial={Boolean(lastTurn?.utterance)}
              />
              {state?.waitingApproval ? (
                <InlineMessage
                  tone="warning"
                  live="assertive"
                  className={styles.feedback}
                  action={{
                    label: t("Review"),
                    onClick: () => reviewApproval(state.waitingApproval!),
                  }}
                >
                  {t("An action is waiting for you")}
                </InlineMessage>
              ) : null}
              {menuNotice && (
                <InlineError
                  className={styles.feedback}
                  text={{ size: "caption", tone: "secondary", leading: "inherit" }}
                  action={{ label: t("Dismiss"), onClick: () => setMenuNotice("") }}
                >
                  {menuNotice}
                </InlineError>
              )}
              {side === "inline" ? questions : null}
              {chatShown ? <VoiceChatTranscript turns={turns} /> : null}
              {/* Always mounted so each reply is announced when it arrives. */}
              <LiveText
                className="sr-only"
                text={state?.message ? `${t("Reply")}: ${state.message}` : ""}
              />
              {state?.error && (
                <>
                  <InlineError
                    className={styles.caption}
                    text={{ size: "caption", tone: "secondary", leading: "snug" }}
                    action={
                      errorRecoveryAction ?? {
                        label: t("Dismiss"),
                        onClick: () => send("dismissError"),
                      }
                    }
                    secondaryAction={
                      errorRecoveryAction
                        ? { label: t("Dismiss"), onClick: () => send("dismissError") }
                        : undefined
                    }
                  >
                    {[voiceErrorTitle(state.error), voiceErrorReason(state.error)]
                      .filter(Boolean)
                      .join(": ")}
                  </InlineError>
                  {voiceErrorTitle(state.error) !== state.error && (
                    <div className={styles.feedback}>
                      {isMicrophoneBlocked(state.error) ? (
                        <Text as="p" size="inherit" tone="secondary" leading="normal">
                          {microphoneBlockedMessage()}
                        </Text>
                      ) : (
                        <VoiceErrorDetails error={state.error} />
                      )}
                    </div>
                  )}
                </>
              )}
              {state?.speechLossNotice ? (
                <InlineMessage
                  tone="warning"
                  className={styles.feedback}
                  action={{ label: t("Dismiss"), onClick: () => send("dismissSpeechLossNotice") }}
                >
                  {state.speechLossNotice}
                </InlineMessage>
              ) : null}
              {state?.speakerNotice ? (
                <InlineMessage
                  className={styles.feedback}
                  action={{ label: t("Dismiss"), onClick: () => send("dismissSpeakerNotice") }}
                >
                  {state.speakerNotice}
                </InlineMessage>
              ) : null}
              <LiveText
                size="caption"
                tone="secondary"
                leading="snug"
                className={styles.caption}
                text={state?.notice ?? ""}
              />
            </div>
            <div {...surfaceAttributes({ frame: "none" }, styles.actions)} data-call-dock="">
              <VoiceCompanionControls
                status={status}
                startDisabled={!state?.canStart}
                muted={muted}
                speakerMuted={speakerMuted}
                manual={state?.manualTurnEnd === true}
                chatShown={chatShown}
                onToggleChat={() => setChatShown(!chatShown)}
                menuSurface="native"
                onMenuError={menuFailed}
                onStart={() => send("start")}
                onClose={() => send("disconnect")}
                onToggleMute={() => send("toggleMute")}
                onToggleSpeaker={() => send("toggleSpeaker")}
                onSilence={() => send("silence")}
                onFinish={() => send("finishTurn")}
                onManualChange={changeTurnMode}
              />
            </div>
          </>
        )}
      </Text>
      {beside && !compact ? (
        <Text
          as="aside"
          size="inherit"
          tone="neutral"
          ref={sideScroller}
          aria-label={state?.choice ? t("Question") : t("Review jobs before starting")}
          {...surfaceAttributes(
            { frame: "card", edge: "all", radius: "panel", variant: "floating" },
            styles.side,
          )}
        >
          {questions}
        </Text>
      ) : null}
    </div>
  );
}
