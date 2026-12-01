import { useContext } from "react";
import { VoicePreferenceRow as Row } from "./VoicePreferenceRow";
import { openSettingsSection } from "../../settings/public/settingsLink";
import { useKeybindingShortcut } from "../../settings/public/useKeybindingShortcut";
import { formatNumber, t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Group, RevealedSetting, Select, Toggle } from "../../../shared/ui/settings";
import { DICTATION_LANGUAGES, DICTATION_PROVIDER_NAMES } from "../model/dictationModels";
import { DICTATION_COMMAND } from "../model/dictationShortcut";
import {
  DICTATION_HOLD_TIMES,
  VOICE_SETTINGS_DEFAULTS as DEFAULTS,
  dictationRuntimeSettings,
  type DictationEngine,
  type VoiceSettings as Preferences,
} from "../model/voiceSettings";
import type { VoiceSetup } from "./useVoiceSetup";
import { useLocalPreviewReady } from "./useLocalPreviewReady";
import { LocalDictationModels } from "./LocalDictationModels";
import { CLEANUP_ROW_IDS, DictationCleanupSettings } from "./DictationCleanupSettings";
import { DictationModelSettings } from "./DictationModelSettings";
import { VoiceCloudKey } from "./VoiceCloudKey";
import { DictationDictionarySettings } from "./DictationDictionarySettings";
import { VoiceSetupRow } from "./VoiceSetupRow";

/** Dictation detail rows; a settings search for one of them shows them while dictation is off. */
const DETAIL_ROW_IDS = [
  "dictation-language",
  "dictation-key",
  "dictation-hold-time",
  "dictation-local-models",
  "dictation-dictionary",
  "dictation-cleanup",
  ...CLEANUP_ROW_IDS,
  "dictation-silence-filter",
  "dictation-remove-fillers",
];

/** Dictation on/off, its engine and model, and every detail row while dictation is on. */
export function DictationSettings({
  settings,
  change,
  setup,
}: {
  settings: Preferences;
  change: (patch: Partial<Preferences>) => void;
  setup: VoiceSetup;
}) {
  const { speechEnabled } = setup;
  const key = useKeybindingShortcut(DICTATION_COMMAND);
  const revealed = useContext(RevealedSetting);
  const cloud = settings.dictationEngine !== "local";
  const livePreview = useLocalPreviewReady(
    dictationRuntimeSettings(settings),
    settings.dictationEnabled && cloud,
  );
  // A settings search for a dictation detail shows it even while dictation is off.
  const detailRevealed =
    !!revealed && revealed !== "dictation-enabled" && DETAIL_ROW_IDS.includes(revealed);
  const showDetails = settings.dictationEnabled || detailRevealed;
  return (
    <>
      <Group title={t("Dictation")}>
        <Row
          id="dictation-enabled"
          label={t("Dictation")}
          modified={settings.dictationEnabled !== DEFAULTS.dictationEnabled}
          onReset={() => change({ dictationEnabled: DEFAULTS.dictationEnabled })}
        >
          <Toggle
            label={t("Dictation")}
            on={settings.dictationEnabled}
            onChange={(dictationEnabled) => change({ dictationEnabled })}
          />
        </Row>
        {settings.dictationEnabled && (
          <>
            <Row
              id="dictation-engine"
              label={t("Recognition")}
              modified={settings.dictationEngine !== DEFAULTS.dictationEngine}
              onReset={() => change({ dictationEngine: DEFAULTS.dictationEngine })}
              description={
                settings.dictationEngine === "local"
                  ? t("Text appears while you speak, about once a second.")
                  : `${t("Dictation audio is sent to {p1}.", {
                      p1: DICTATION_PROVIDER_NAMES[settings.dictationEngine],
                    })} ${
                      livePreview === undefined
                        ? ""
                        : livePreview
                          ? t(
                              "While you speak, this computer shows faded text about once a second. {p1} replaces it after each pause.",
                              { p1: DICTATION_PROVIDER_NAMES[settings.dictationEngine] },
                            )
                          : t(
                              "Text appears after each pause. To see it while you speak, set up recognition under This computer.",
                            )
                    }`.trim()
              }
              descriptionVisible
            >
              <Select
                hideLabel
                label={t("Recognition")}
                value={settings.dictationEngine}
                options={[
                  { value: "local", label: t("This computer") },
                  // OpenAI and Grok use the Codex / Grok Build sign-in, like voice.
                  { value: "openai", label: DICTATION_PROVIDER_NAMES.openai },
                  { value: "xai", label: DICTATION_PROVIDER_NAMES.xai },
                  {
                    value: "openrouter",
                    label: DICTATION_PROVIDER_NAMES.openrouter,
                  },
                ]}
                onChange={(value) => change({ dictationEngine: value as DictationEngine })}
              />
            </Row>
            {speechEnabled &&
            !settings.enabled &&
            !/(?:^|[/\\])gguf-/i.test(settings.dictationLocalModelPath) ? (
              <VoiceSetupRow setup={setup} settings={settings} change={change} />
            ) : null}
            <DictationModelSettings settings={settings} change={change} />
            {settings.dictationEngine === "openrouter" ? (
              <VoiceCloudKey provider="openrouter" />
            ) : null}
          </>
        )}
        {showDetails ? (
          <>
            {settings.dictationEngine === "local" || revealed === "dictation-local-models" ? (
              <LocalDictationModels settings={settings} change={change} />
            ) : null}
            <Row
              id="dictation-language"
              label={t("Language")}
              modified={settings.dictationLanguage !== DEFAULTS.dictationLanguage}
              onReset={() => change({ dictationLanguage: DEFAULTS.dictationLanguage })}
            >
              <Select
                hideLabel
                label={t("Language")}
                value={settings.dictationLanguage}
                options={[
                  { value: "auto", label: t("Automatic") },
                  ...DICTATION_LANGUAGES.map(([value, label]) => ({
                    value,
                    label,
                  })),
                ]}
                onChange={(value) =>
                  change({
                    dictationLanguage: value as Preferences["dictationLanguage"],
                  })
                }
              />
            </Row>
            <Row
              id="dictation-key"
              label={t("Dictation key")}
              description={t(
                "Hold it in a message box to start. Dictation stays on after you let go. Press it again to stop.",
              )}
              descriptionVisible
            >
              <Button
                variant="secondary"
                size="sm"
                aria-label={t("Change {p0} shortcut", { p0: t("Dictation key") })}
                onClick={() => openSettingsSection("keybindings")}
              >
                {key ?? t("Disabled")}
              </Button>
            </Row>
            <Row
              id="dictation-hold-time"
              label={t("Hold time")}
              modified={settings.dictationHoldMs !== DEFAULTS.dictationHoldMs}
              onReset={() => change({ dictationHoldMs: DEFAULTS.dictationHoldMs })}
            >
              <Select
                hideLabel
                label={t("Hold time")}
                value={String(settings.dictationHoldMs)}
                options={DICTATION_HOLD_TIMES.map((ms) => ({
                  value: String(ms),
                  label: t("{p0} seconds", { p0: formatNumber(ms / 1000) }),
                }))}
                onChange={(value) => change({ dictationHoldMs: Number(value) })}
              />
            </Row>
            <Row
              id="dictation-silence-filter"
              label={t("Filter silence and noise")}
              modified={settings.dictationSilenceFilter !== DEFAULTS.dictationSilenceFilter}
              onReset={() =>
                change({
                  dictationSilenceFilter: DEFAULTS.dictationSilenceFilter,
                })
              }
            >
              <Toggle
                label={t("Filter silence and noise")}
                on={settings.dictationSilenceFilter}
                onChange={(dictationSilenceFilter) => change({ dictationSilenceFilter })}
              />
            </Row>
            <Row
              id="dictation-remove-fillers"
              label={t("Remove filler words")}
              modified={settings.dictationRemoveFillers !== DEFAULTS.dictationRemoveFillers}
              onReset={() =>
                change({
                  dictationRemoveFillers: DEFAULTS.dictationRemoveFillers,
                })
              }
            >
              <Toggle
                label={t("Remove filler words")}
                on={settings.dictationRemoveFillers}
                onChange={(dictationRemoveFillers) => change({ dictationRemoveFillers })}
              />
            </Row>
          </>
        ) : null}
      </Group>
      {showDetails ? (
        <>
          <DictationCleanupSettings settings={settings} change={change} />
          <DictationDictionarySettings settings={settings} change={change} />
        </>
      ) : null}
    </>
  );
}
