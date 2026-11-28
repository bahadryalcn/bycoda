import { useEffect, useRef, useState, type RefObject } from "react";
import { IS_MAC } from "../../../platform/tauri/platform";
import { keybindingPressed } from "../../settings/public/settings";
import { useKeybindingShortcut } from "../../settings/public/useKeybindingShortcut";
import { bindDictationShortcut, DICTATION_COMMAND } from "../model/dictationShortcut";
import { Button } from "../../../shared/ui/Button";
import { ButtonGroup } from "../../../shared/ui/ButtonGroup";
import { motionAttributes } from "../../../shared/ui/Motion";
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
 * companion's local installation) or by the chosen cloud provider. The phrase in
 * progress appears live where the caret is and is corrected when it ends.
 * `onText` receives the dictation run so a preview is replaced only by its own run.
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
  onText: (text: string, final: boolean, run: object) => void;
  onError: (message: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const settings = useVoiceSettings();
  const shortcut = useKeybindingShortcut(DICTATION_COMMAND);
  const [state, setState] = useState<DictationState>("idle");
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
      stop: () => void dictation.current?.stop().catch(() => {}),
    });
  }, [owner, sessionId, state, visible]);
  useEffect(() => () => reportDictation(owner, undefined), [owner]);
  useEffect(() => {
    if (disabled || !settings.dictationEnabled) dictation.current?.cancel();
  }, [disabled, settings.dictationEnabled]);

  const toggle = () => {
    if (disabled || !settings.dictationEnabled) return;
    const current = dictation.current;
    if (state === "finishing") {
      current?.cancel();
      return;
    }
    if (current) {
      void current.stop().catch(() => {});
      return;
    }
    // The default local path can share the companion's existing recognizer.
    const sharesCompanion =
      settings.enabled &&
      settings.mode === "local" &&
      !settings.dictationLocalModelPath &&
      settings.dictationLanguage === "auto" &&
      settings.dictationSilenceFilter;
    const next = new Dictation(
      {
        text: (text, final) => latest.current.onText(text, final, next),
        state: (value) => {
          if (dictation.current !== next) return;
          setState(value);
          visual.current?.style.setProperty("--dictation-level", "0");
          if (value === "idle") dictation.current = null;
        },
        error: (message) => latest.current.onError(message),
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

  const shortcutState = useRef({ toggle, settings, disabled, editorRef });
  shortcutState.current = { toggle, settings, disabled, editorRef };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Attach focused-composer shortcut listeners for this mounted composer and release held capture with those listeners.
  useEffect(
    () =>
      bindDictationShortcut(window, {
        mode: () => shortcutState.current.settings.dictationShortcutMode,
        focused: () => {
          const current = shortcutState.current;
          return (
            !current.disabled &&
            current.settings.dictationEnabled &&
            !!current.editorRef?.current &&
            document.activeElement === current.editorRef.current
          );
        },
        matches: (event) =>
          keybindingPressed(
            DICTATION_COMMAND,
            event,
            (IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
              event.shiftKey &&
              !event.altKey &&
              event.key.toLowerCase() === "m",
          ),
        active: () => !!dictation.current,
        start: () => shortcutState.current.toggle(),
        stop: () => {
          void dictation.current?.stop().catch(() => {});
        },
        cancel: () => dictation.current?.cancel(),
      }),
    [],
  );

  if (!settings.dictationEnabled) return null;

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
  );
}
