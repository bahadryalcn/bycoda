import { useEffect, useRef, useState, type RefObject } from "react";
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
import { Dictation, type DictationState } from "../model/dictation";
import { reportDictation } from "../model/dictationActivity";
import { dictationLanguage, useVoiceSettings, voiceRuntimeSettings } from "../model/voiceSettings";
import { DictationOptions } from "./DictationOptions";
import styles from "./DictationButton.module.css";

/** The local model stays loaded this long after dictation stops; no setting owns it. */
const IDLE_UNLOAD_MINUTES = 5;

/**
 * Composer microphone: speech is recognized on this computer (the voice
 * companion's local installation) or by the chosen cloud provider. With local
 * recognition the phrase in progress appears where the caret is and is corrected when
 * it ends; cloud phrases appear after each pause. `onText` receives the utterance id, so
 * partial text is replaced only by the text of the same utterance.
 * While it listens off screen (another tab or view), the workspace footer shows it.
 */
export function DictationButton({
  sessionId,
  projectId,
  editorRef,
  disabled = false,
  onText,
  onError,
}: {
  /** Session whose message box receives the text, named by the off-screen indicator. */
  sessionId?: string;
  projectId?: string;
  editorRef?: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
  onText: (text: string, final: boolean, utterance: string) => void;
  onError: (message: string) => void;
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
  const visual = useRef<HTMLSpanElement>(null);
  const latest = useRef({ onText, onError });
  latest.current = { onText, onError };

  const [owner] = useState(() => Symbol("dictation"));
  const [visible, setVisible] = useState(true);
  const active = state !== "idle";

  useEffect(() => () => dictation.current?.cancel(), []);
  // A hidden pane keeps its composer mounted, so dictation can outlive the view.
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
  useEffect(() => {
    if (state === "idle") return reportDictation(owner, undefined);
    reportDictation(owner, {
      sessionId,
      state,
      visible,
      stop: () => dictation.current?.stop(),
    });
  }, [owner, sessionId, state, visible]);
  useEffect(() => () => reportDictation(owner, undefined), [owner]);
  useEffect(() => {
    // The microphone closes at once, and what was already said still becomes text.
    if (disabled || !settings.dictationEnabled) void dictation.current?.stop().catch(() => {});
  }, [disabled, settings.dictationEnabled]);

  const start = () => {
    if (disabled || !settings.dictationEnabled) return;
    if (dictation.current) return;
    setFailed(false);
    setHeard("");
    // The default local path can share the companion's existing recognizer.
    const sharesCompanion =
      settings.enabled &&
      settings.mode === "local" &&
      !settings.dictationLocalModelPath &&
      settings.dictationLanguage === "auto" &&
      settings.dictationSilenceFilter;
    const next = new Dictation(
      {
        utterance: ({ id, text, final }) => {
          latest.current.onText(text, final, id);
          if (!final || !text) return;
          setHeard(text);
          setFailed(false);
        },
        state: (value) => {
          if (dictation.current !== next) return;
          setState(value);
          visual.current?.style.setProperty("--dictation-level", "0");
          if (value === "idle") dictation.current = null;
        },
        error: (message) => {
          setFailed(true);
          latest.current.onError(message);
        },
        level: (value) => {
          if (dictation.current !== next) return;
          // Only the tiny visual updates at capture cadence, never the composer.
          visual.current?.style.setProperty(
            "--dictation-level",
            String(Math.min(1, Math.max(0, value) * 7)),
          );
        },
      },
      dictationLanguage(settings, locale),
      {
        ...voiceRuntimeSettings({ ...settings, natural: sharesCompanion && settings.natural }),
        idleUnloadMinutes: IDLE_UNLOAD_MINUTES,
        ...(!sharesCompanion && {
          dictationLanguage: settings.dictationLanguage,
          dictationSilenceFilter: settings.dictationSilenceFilter,
        }),
        ...(settings.dictationLocalModelPath
          ? { whisperPath: settings.dictationLocalModelPath, whisperExact: true }
          : {}),
      },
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
    void next.start();
  };

  const toggle = () => {
    const current = dictation.current;
    if (!current) start();
    else if (state === "finishing") current.cancel();
    else void current.stop().catch(() => {});
  };

  const keyTarget = useRef({ start, ready: (): boolean => false });
  keyTarget.current = {
    start,
    ready: () =>
      !disabled && settings.dictationEnabled && dictationFieldFocused(editorRef?.current),
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Connect this message box to the dictation key while it is mounted.
  useEffect(
    () =>
      registerDictationKey({
        ready: () => keyTarget.current.ready(),
        start: () => keyTarget.current.start(),
        error: (message) => latest.current.onError(message),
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
