import { invoke } from "@tauri-apps/api/core";
import { getLocale, t } from "../../../shared/i18n/core";
import { Dictation, type DictationState } from "./dictation";
import { reportDictation, type ActiveDictation } from "./dictationActivity";
import { reportIslandLevel } from "./dictationIsland";
import { dictationLanguage, dictationRuntimeSettings, type VoiceSettings } from "./voiceSettings";

export type ExternalResult = { text: string; error?: string; inserted?: boolean };

export function externalDictation(settings: VoiceSettings, done: (result: ExternalResult) => void) {
  const owner = Symbol("external-dictation");
  const id = crypto.randomUUID();
  const phrases = new Map<string, string>();
  let error: string | undefined;
  let target = "copy";
  let ended = false;
  let recording: Dictation | undefined;

  const finish = async (commit: boolean) => {
    if (ended) return;
    ended = true;
    const text = Array.from(phrases.values()).join(" ").trim();
    // Only a deliberate finish may deliver text. Never insert after sleep or mic loss.
    let inserted = false;
    if (commit && target === "editable" && !error && text) {
      inserted = await invoke<boolean>("dictation_insert_text", { id, text }).catch(() => false);
    }
    reportDictation(owner, undefined);
    done({ text, error, inserted });
  };

  let manual = false;
  const stop = async () => {
    if (!recording) return finish(false);
    await recording.stop();
  };
  const cancel = () => {
    if (ended) return;
    phrases.clear();
    const current = recording;
    void finish(false).catch(() => {});
    current?.cancel();
  };
  const finishFromKey = () => {
    manual = true;
    return stop();
  };
  const state = (value: DictationState) => {
    if (ended) return;
    if (value === "idle") {
      void finish(manual).catch(() => {});
      return;
    }
    const activity: ActiveDictation = {
      state: value,
      visible: false,
      title: target === "editable" ? t("Insert") : t("Dictation"),
      stop,
      finishFromKey,
      cancel,
    };
    reportDictation(owner, activity);
  };
  const start = async () => {
    state("starting");
    target = await invoke<string>("dictation_insert_target", { id }).catch(() => "copy");
    if (ended) return;
    if (target === "private") {
      error = t("Private");
      return finish(false);
    }
    if (settings.dictationDestination !== "insert") target = "copy";
    recording = new Dictation(
      {
        state,
        level: reportIslandLevel,
        utterance: ({ id, text, final }) => {
          if (!ended && final) phrases.set(id, text);
        },
        error: (message) => {
          error = message;
        },
      },
      dictationLanguage(settings, getLocale()),
      dictationRuntimeSettings(settings),
      settings.microphoneId,
      settings.dictationEngine,
      settings.dictationEngine === "local"
        ? undefined
        : settings.dictationModels[settings.dictationEngine],
      {
        dictionary: settings.dictationDictionary.filter((item) => !item.projectId),
        removeFillers: settings.dictationRemoveFillers,
        language: settings.dictationLanguage === "auto" ? undefined : settings.dictationLanguage,
        correctionCue: settings.dictationCleanup.correctionCue,
        cleanup: settings.dictationCleanup,
        silenceFilter: settings.dictationSilenceFilter,
      },
    );
    await recording.start();
  };

  return { start, cancel };
}
