import { useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from "react";
import { useKeybindingShortcut } from "../../settings/public/useKeybindingShortcut";
import {
  DICTATION_COMMAND,
  dictationFieldFocused,
  registerDictationKey,
} from "../model/dictationShortcut";
import { Button } from "../../../shared/ui/Button";
import { ButtonGroup } from "../../../shared/ui/ButtonGroup";
import { LiveText } from "../../../shared/ui/LiveText";
import { motionAttributes } from "../../../shared/ui/Motion";
import { shouldHandleGlobalEscape } from "../../../shared/ui/overlay";
import { Spinner } from "../../../shared/ui/Spinner";
import { Mic } from "../../../shared/ui/icons";
import { useLocale, useT } from "../../../shared/i18n";
import { Dictation, type DictationResult, type DictationState } from "../model/dictation";
import { reportDictation } from "../model/dictationActivity";
import { reportIslandError, reportIslandLevel } from "../model/dictationIsland";
import {
  dictationLanguage,
  dictationRuntimeSettings,
  useVoiceSettings,
} from "../model/voiceSettings";
import { DictationOptions } from "./DictationOptions";
import styles from "./DictationButton.module.css";

export type DictationHandle = {
  /** Stops for a message that waits for the last words; undefined when dictation is off. */
  finish: () => Promise<DictationResult> | undefined;
};

/** What one run saw, to decide whether its push-to-talk release may send. */
type ReleaseRun = {
  secondPress?: { shortcut: string; mode: "hold" | "tap" };
  sessionId?: string;
  /** Started with the focus in this box; otherwise in the selected session's background. */
  focused: boolean;
  /** The owner allowed a send on release when the run started. */
  sendable: boolean;
  /** The owner typed, pasted or undid in the box while the microphone was on. */
  edited: boolean;
  failed: boolean;
  /** Final words with text arrived. */
  heard: boolean;
};

/**
 * Composer microphone: speech is recognized on this computer (the voice
 * companion's local installation) or by the chosen cloud provider. The local recognizer,
 * when installed, shows the phrase in progress where the caret is, and the chosen engine's
 * text replaces it when the phrase ends. `onText` receives the utterance id, so partial text
 * is replaced only by the text of the same utterance, and the final text as it was recognized.
 * While it listens off screen (another tab or view), the workspace footer shows it.
 */
export function DictationButton({
  ref,
  sessionId,
  title,
  projectId,
  editorRef,
  disabled = false,
  selected = false,
  onText,
  onError,
  sendOnReleaseReady,
  onSendOnRelease,
}: {
  ref?: Ref<DictationHandle>;
  /** Session whose message box receives the text, named by the off-screen indicator. */
  sessionId?: string;
  /** That session's title, named by the floating indicator. */
  title?: string;
  projectId?: string;
  editorRef?: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
  /** The box belongs to the selected session, so the app-wide key may start it unfocused. */
  selected?: boolean;
  onText: (text: string, final: boolean, utterance: string, raw?: string) => void;
  onError: (message: string) => void;
  /**
   * Whether a push-to-talk release may send this draft; asked when the run starts.
   * `background`: the box did not have the focus then.
   */
  sendOnReleaseReady?: (background: boolean) => boolean;
  /** Sends the draft through the box's normal Send, which then waits for `finish`. */
  onSendOnRelease?: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const settings = useVoiceSettings();
  const shortcut = useKeybindingShortcut(DICTATION_COMMAND);
  const [state, setState] = useState<DictationState>("idle");
  // Dictation ended because of a problem; the message box shows the reason.
  const [failed, setFailed] = useState(false);
  // The latest finished words, for screen readers only. Partial text is never announced.
  const [heard, setHeard] = useState("");
  const dictation = useRef<Dictation | null>(null);
  /** What the current run saw, for a send on release. */
  const run = useRef<ReleaseRun | null>(null);
  /** The run whose release asked Send to wait for it. */
  const releaseSend = useRef<ReleaseRun | null>(null);
  const visual = useRef<HTMLSpanElement>(null);
  const latest = useRef({ onText, onError, sendOnReleaseReady, onSendOnRelease });
  latest.current = { onText, onError, sendOnReleaseReady, onSendOnRelease };

  const [owner] = useState(() => Symbol("dictation"));
  const [visible, setVisible] = useState(true);
  const active = state !== "idle";

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Close microphone capture and reset the floating indicator on unmount.
  useEffect(
    () => () => {
      dictation.current?.cancel();
      reportIslandLevel(0);
    },
    [],
  );
  useImperativeHandle(
    ref,
    () => ({
      finish: () => {
        const current = dictation.current;
        if (!current) return undefined;
        const releasing = releaseSend.current;
        releaseSend.current = null;
        const finished = current.finishForSend();
        if (!releasing) return finished;
        // A send on release needs new words; Send checks edits, timeouts and the chat.
        return finished.then((result) =>
          result.problem || !result.complete || releasing.heard
            ? result
            : { complete: true, problem: t("Nothing was dictated.") },
        );
      },
    }),
    [t],
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- While the microphone is on, listens for typing in the box, which rules out a send on release.
  useEffect(() => {
    const box = editorRef?.current;
    const area = box?.parentElement ?? box;
    if (!active || !area) return;
    const onEdit = () => {
      if (run.current) run.current.edited = true;
    };
    area.addEventListener("beforeinput", onEdit, true);
    return () => area.removeEventListener("beforeinput", onEdit, true);
  }, [active, editorRef]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Observe whether the live microphone is visible in the selected pane.
  useEffect(() => {
    const element = visual.current;
    if (!active || !element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) =>
      setVisible(entries[entries.length - 1]?.isIntersecting ?? true),
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      setVisible(true);
    };
  }, [active]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Stop microphone capture when the owner disables dictation.
  useEffect(() => {
    // The microphone closes at once, and what was already said still becomes text.
    if (disabled || !settings.dictationEnabled) void dictation.current?.stop().catch(() => {});
  }, [disabled, settings.dictationEnabled]);

  /** `background`: started by the key while the box did not have the focus. */
  const start = (gesture?: { background: boolean }) => {
    if (disabled || !settings.dictationEnabled) return;
    if (dictation.current) return;
    setFailed(false);
    setHeard("");
    const background = gesture?.background ?? false;
    const context: ReleaseRun = {
      secondPress:
        gesture &&
        shortcut &&
        settings.dictationMode !== "pushToTalk" &&
        settings.dictationSendOnSecondPress
          ? { shortcut, mode: settings.dictationMode }
          : undefined,
      sessionId,
      focused: !background,
      sendable: latest.current.sendOnReleaseReady?.(background) ?? false,
      edited: false,
      failed: false,
      heard: false,
    };
    const next = new Dictation(
      {
        utterance: ({ id, text, final, raw }) => {
          latest.current.onText(text, final, id, raw);
          if (!final || !text.trim()) return;
          context.heard = true;
          setHeard(text);
          setFailed(false);
        },
        state: (value) => {
          if (dictation.current !== next) return;
          setState(value);
          visual.current?.style.setProperty("--dictation-level", "0");
          reportIslandLevel(0);
          if (value !== "idle") return;
          dictation.current = null;
          if (run.current === context) run.current = null;
        },
        error: (message) => {
          context.failed = true;
          reportIslandError(message);
          setFailed(true);
          latest.current.onError(message);
        },
        level: (value) => {
          if (dictation.current !== next) return;
          const level = Math.max(0, value);
          // Only the tiny visual updates at capture cadence, never the composer.
          visual.current?.style.setProperty("--dictation-level", String(Math.min(1, level * 7)));
          // The floating indicator scales the raw level the same way.
          reportIslandLevel(level);
        },
      },
      dictationLanguage(settings, locale),
      dictationRuntimeSettings(settings),
      settings.microphoneId,
      settings.dictationEngine,
      settings.dictationEngine === "local"
        ? undefined
        : settings.dictationModels[settings.dictationEngine],
      {
        dictionary: settings.dictationDictionary,
        projectId,
        removeFillers: settings.dictationRemoveFillers,
        language: settings.dictationLanguage === "auto" ? undefined : settings.dictationLanguage,
        correctionCue: settings.dictationCleanup.correctionCue,
        cleanup: settings.dictationCleanup,
        silenceFilter: settings.dictationSilenceFilter,
      },
    );
    dictation.current = next;
    run.current = context;
    void next.start();
  };

  /**
   * Shortcut stop. Sends only when asked, the draft allowed it at the start, the run
   * is still listening in this box without a failure or typing, and the box still has the
   * place it had: the focus, or the selected session when it started in the background.
   * Send then waits for the last words and refuses empty, edited or late results.
   */
  const release = (send: boolean) => {
    const current = dictation.current;
    const context = run.current;
    if (!current || !context) return;
    const inPlace = context.focused
      ? document.hasFocus() && dictationFieldFocused(editorRef?.current)
      : selected;
    const onSend = latest.current.onSendOnRelease;
    const sending =
      send &&
      !!onSend &&
      context.sendable &&
      context.sessionId === sessionId &&
      !context.failed &&
      !context.edited &&
      (state === "starting" || state === "listening") &&
      !disabled &&
      inPlace;
    if (sending) {
      releaseSend.current = context;
      onSend();
      // Send could not start, so it never asked for the last words; just stop.
      if (releaseSend.current !== context) return;
      releaseSend.current = null;
    }
    void current.stop().catch(() => {});
  };

  const toggle = () => {
    const current = dictation.current;
    if (!current) start();
    else if (state === "finishing") current.cancel();
    else void current.stop().catch(() => {});
  };

  const usable = !disabled && settings.dictationEnabled;
  const keyTarget = useRef({
    start,
    release,
    stopFromShortcut: () => release(false),
    ready: (): boolean => false,
    selected: (): boolean => false,
  });
  keyTarget.current = {
    start,
    release,
    stopFromShortcut: () => {
      const consent = run.current?.secondPress;
      release(
        !!consent &&
          settings.dictationEnabled &&
          settings.dictationSendOnSecondPress &&
          consent.mode === settings.dictationMode &&
          consent.shortcut === shortcut &&
          (document.hasFocus() || settings.dictationGlobal),
      );
    },
    ready: () => usable && dictationFieldFocused(editorRef?.current),
    selected: () => usable && selected,
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Publish microphone state and controls to the window's active dictations.
  useEffect(() => {
    if (state === "idle") return reportDictation(owner, undefined);
    reportDictation(owner, {
      sessionId,
      title,
      state,
      visible,
      stop: () => dictation.current?.stop(),
      stopFromShortcut: () => keyTarget.current.stopFromShortcut(),
      cancel: () => dictation.current?.cancel(),
    });
  }, [owner, sessionId, title, state, visible]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Remove this microphone from the active registry on unmount.
  useEffect(() => () => reportDictation(owner, undefined), [owner]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Connect this message box to the dictation key while it is mounted.
  useEffect(
    () =>
      registerDictationKey({
        ready: () => keyTarget.current.ready(),
        selected: () => keyTarget.current.selected(),
        start: (gesture) => keyTarget.current.start(gesture),
        release: (send) => keyTarget.current.release(send),
        error: (message) => {
          if (!document.hasFocus()) reportIslandError(message);
          latest.current.onError(message);
        },
      }),
    [],
  );

  const capturing = state === "starting" || state === "listening";
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- While the microphone is on, Escape in the message box ends dictation before the box can stop the running turn. Open menus keep their own Escape.
  useEffect(() => {
    if (!capturing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldHandleGlobalEscape(event) || !dictationFieldFocused(editorRef?.current)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void dictation.current?.stop().catch(() => {});
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [capturing, editorRef]);

  if (!settings.dictationEnabled) return null;

  const status = {
    starting: t("Getting ready…"),
    listening: t("Listening"),
    finishing: t("Finishing…"),
    idle: failed ? t("Dictation stopped") : "",
  }[state];
  const listening = state === "listening";
  const label =
    state === "starting"
      ? t("Preparing dictation…")
      : state === "finishing"
        ? t("Stop transcription")
        : listening
          ? t("Stop dictation")
          : t("Dictate");
  return (
    <>
      {/* In a narrow message box only screen readers get the words; the icon stays. */}
      <LiveText
        text={status}
        size="caption"
        tone="secondary"
        truncate
        className="@max-[560px]/composer-controls:sr-only"
      />
      <LiveText text={heard} className="sr-only" />
      <ButtonGroup aria-label={t("Dictation")} surface="transparent">
        <Button
          variant="ghost"
          motion="none"
          iconOnly
          stretch
          touchTarget="control"
          label={label}
          shortcut={shortcut ?? undefined}
          data-dictation-state={state}
          aria-busy={state === "starting" || state === "finishing" || undefined}
          pressed={listening || state === "starting"}
          tone={listening ? "danger" : undefined}
          // Preparing can take a while; the button stays clickable so it can be cancelled.
          disabled={disabled}
          disabledReason={t("Dictation is unavailable right now.")}
          // Keep the caret in the message box while the microphone toggles.
          onMouseDown={(event) => event.preventDefault()}
          onClick={toggle}
        >
          <span ref={visual} className={styles.visual} data-state={state} aria-hidden="true">
            {state === "idle" ? (
              <Mic className="icon-sm" />
            ) : state === "listening" ? (
              <span className={styles.wave}>
                {[0, 1, 2, 3, 4].map((index) => (
                  <i key={index} {...motionAttributes({ duration: "instant" })} />
                ))}
              </span>
            ) : (
              <Spinner size="sm" />
            )}
          </span>
        </Button>
        {/* Options apply to the next run, so they wait until this one ends. */}
        <DictationOptions settings={settings} disabled={disabled || state !== "idle"} />
      </ButtonGroup>
    </>
  );
}
