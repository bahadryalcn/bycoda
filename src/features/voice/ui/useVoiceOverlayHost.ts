import { useEffect, useLayoutEffect, useRef } from "react";
import {
  VOICE_OVERLAY_CLOSED_EVENT,
  VOICE_OVERLAY_COMMAND_EVENT,
  VOICE_OVERLAY_CHOICE_EVENT,
  VOICE_OVERLAY_JOB_EVENT,
  VOICE_OVERLAY_ACTIVITY_EVENT,
  VOICE_OVERLAY_APPROVAL_EVENT,
  VOICE_OVERLAY_LEVEL_EVENT,
  VOICE_OVERLAY_STATE_EVENT,
  closeVoiceOverlay,
  isVoiceOverlayCommand,
  voiceOverlayLabel,
  type VoiceOverlayCommand,
  type VoiceOverlayState,
} from "../model/voiceOverlay";
import type { UserQuestionReply } from "../../sessions/model/userQuestion";
import type { VoiceJobDraft } from "../model/voiceJobs";
import { listenWindowAsync } from "../../../platform/tauri/listenWindow";

/** About 12 frames a second is enough for the small orb and keeps IPC light. */
const LEVEL_INTERVAL_MS = 80;

/**
 * Workspace side of the floating voice window: mirrors state out, takes
 * commands in. Audio never leaves this window.
 */
export function useVoiceOverlayHost(options: {
  detached: boolean;
  state: VoiceOverlayState;
  level: { readonly current: number };
  outputLevel?: { readonly current: number };
  onCommand: (command: VoiceOverlayCommand) => void;
  onChoice?: (id: string, reply: UserQuestionReply) => void;
  onChoiceRetry?: (id: string) => void;
  onJobReview?: (id: string, action: "change" | "start" | "cancel", rows?: VoiceJobDraft[]) => void;
  onClosed: () => void;
  onError?: (cause: unknown) => void;
  onStopWaiting?: (id: string) => void;
  onReviewApproval?: (id: string) => void;
}) {
  const { detached, state, level, outputLevel } = options;
  const handlers = useRef(options);
  useLayoutEffect(() => {
    handlers.current = options;
  });
  // The transcript-sized state is serialized only while an overlay window exists to receive it.
  const snapshot = detached ? JSON.stringify(state) : "";
  const latestSnapshot = useRef(snapshot);
  latestSnapshot.current = snapshot;
  const label = useRef<string | null>(null);
  const pendingClose = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    clearTimeout(pendingClose.current);
    if (!detached) return;
    let disposed = false;
    const unlisten: (() => void)[] = [];
    const keep = (stop: () => void) => {
      if (disposed) stop();
      else unlisten.push(stop);
    };
    let timer: ReturnType<typeof setInterval> | undefined;
    void (async () => {
      const [{ getCurrentWebviewWindow }, { emitTo }] = await Promise.all([
        import("@tauri-apps/api/webviewWindow"),
        import("@tauri-apps/api/event"),
      ]);
      if (disposed) return;
      const current = getCurrentWebviewWindow();
      const target = voiceOverlayLabel(current.label);
      label.current = target;
      const send = () =>
        void emitTo(target, VOICE_OVERLAY_STATE_EVENT, JSON.parse(latestSnapshot.current)).catch(
          () => undefined,
        );
      // Scoped to this window: a global listener would also receive other
      // workspace windows' overlay traffic.
      await Promise.all([
        listenWindowAsync<unknown>(VOICE_OVERLAY_APPROVAL_EVENT, ({ payload }) => {
          if (typeof payload === "string" && payload.length <= 200)
            handlers.current.onReviewApproval?.(payload);
        }).then(keep),
        listenWindowAsync<string>(VOICE_OVERLAY_ACTIVITY_EVENT, ({ payload }) => {
          if (typeof payload === "string" && payload.length <= 200)
            handlers.current.onStopWaiting?.(payload);
        }).then(keep),
        listenWindowAsync<{
          id: string;
          action: "change" | "start" | "cancel";
          rows?: VoiceJobDraft[];
        }>(VOICE_OVERLAY_JOB_EVENT, ({ payload }) => {
          if (
            payload &&
            typeof payload.id === "string" &&
            ["change", "start", "cancel"].includes(payload.action) &&
            (payload.rows === undefined || Array.isArray(payload.rows))
          )
            handlers.current.onJobReview?.(payload.id, payload.action, payload.rows);
        }).then(keep),
        listenWindowAsync<{ id: string; reply?: UserQuestionReply; action?: "retry" }>(
          VOICE_OVERLAY_CHOICE_EVENT,
          ({ payload }) => {
            if (payload && typeof payload.id === "string") {
              if (payload.action === "retry" && payload.reply === undefined)
                handlers.current.onChoiceRetry?.(payload.id);
              else if (payload.action === undefined && payload.reply)
                handlers.current.onChoice?.(payload.id, payload.reply);
            }
          },
        ).then(keep),
        listenWindowAsync<unknown>(VOICE_OVERLAY_COMMAND_EVENT, ({ payload }) => {
          if (!isVoiceOverlayCommand(payload)) return;
          if (payload === "sync") send();
          else handlers.current.onCommand(payload);
        }).then(keep),
        listenWindowAsync(VOICE_OVERLAY_CLOSED_EVENT, () => handlers.current.onClosed()).then(keep),
      ]);
      if (disposed) return;
      send();
      let lastInput = -1;
      let lastOutput = -1;
      timer = setInterval(() => {
        const input = Math.round(Math.max(0, Math.min(1, level.current || 0)) * 100) / 100;
        const output = Math.round(Math.max(0, Math.min(1, outputLevel?.current || 0)) * 100) / 100;
        if (input === lastInput && output === lastOutput) return;
        lastInput = input;
        lastOutput = output;
        void emitTo(target, VOICE_OVERLAY_LEVEL_EVENT, { input, output }).catch(() => undefined);
      }, LEVEL_INTERVAL_MS);
    })().catch((cause) => {
      for (const stop of unlisten.splice(0)) stop();
      if (!disposed) handlers.current.onError?.(cause);
      disposed = true;
    });
    return () => {
      disposed = true;
      clearInterval(timer);
      for (const stop of unlisten) stop();
      label.current = null;
      // Docking, closing or unmounting the companion: the mirror has nothing left to show.
      // React StrictMode immediately replays setup. Only a real retirement closes.
      pendingClose.current = setTimeout(() => {
        void closeVoiceOverlay().catch((cause) => handlers.current.onError?.(cause));
      }, 0);
    };
  }, [detached, level, outputLevel]);

  useEffect(() => {
    const target = label.current;
    if (!detached || !target) return;
    void import("@tauri-apps/api/event")
      .then(({ emitTo }) => emitTo(target, VOICE_OVERLAY_STATE_EVENT, JSON.parse(snapshot)))
      .catch(() => undefined);
  }, [detached, snapshot]);
}
