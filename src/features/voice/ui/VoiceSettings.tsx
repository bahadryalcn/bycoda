import { VoicePreferenceRow as Row } from "./VoicePreferenceRow";
import { Button } from "../../../shared/ui/Button";
import { ChevronRight } from "../../../shared/ui/icons";
import { TextField } from "../../../shared/ui/TextField";
import { t } from "../../../shared/i18n";
import { useAssistantSnapshot } from "../../assistant/model/assistantClient";
import { Group, Select, Toggle } from "../../../shared/ui/settings";
import { ProcessingRow } from "./VoiceProcessingRow";
import { MicrophoneInputSettings } from "./MicrophoneInputSettings";
import { audioDeviceChoices, useAudioDevices } from "./useAudioDevices";
import { VoiceCloudKey } from "./VoiceCloudKey";
import { VoiceSetupRow } from "./VoiceSetupRow";
import { VoiceConversationStyle } from "./VoiceConversationStyle";
import {
  openAssistantRoom,
  VoiceCallVisualRow,
  VoiceVisualStyleRow,
} from "./VoiceCompanionSettings";
import { VoiceWakeRows } from "./VoiceWakeSettings";
import { useVoiceSetup, type VoiceSetup } from "./useVoiceSetup";
import { useLocalPreviewReady } from "./useLocalPreviewReady";
import { speakerEngine, speakerOptions } from "../model/voiceSpeakers";
import { useVoiceProviders } from "../model/voiceProviders";
import {
  VOICE_SETTINGS_DEFAULTS as DEFAULTS,
  dictationRuntimeSettings,
  useVoiceSettings,
  type VoiceMode,
  type VoiceSettings as Preferences,
} from "../model/voiceSettings";

import { saveVoiceSettingsPatch } from "../model/voiceSettingsSave";

type Change = (patch: Partial<Preferences>) => void;

/** Spoken conversations, playback, appearance and activation. */
export function VoiceSettings({ onComputerUse }: { onComputerUse: () => void }) {
  const { snapshot: assistant } = useAssistantSnapshot();
  const settings = useVoiceSettings();
  const change: Change = saveVoiceSettingsPatch;
  const setup = useVoiceSetup(settings, change);
  const companion = settings.enabled;
  const providers = useVoiceProviders(settings.mode, companion);
  return (
    <div className="settings-topics">
      <VoiceAssistantGroup
        providers={providers}
        settings={settings}
        change={change}
        setup={setup}
        companion={companion}
        onComputerUse={onComputerUse}
      />
      {companion ? (
        <Group title={t("Audio devices")}>
          <MicrophoneInputSettings />
          <AudioOutputSettings />
        </Group>
      ) : null}
      {companion ? (
        <VoiceConversationStyle
          openAIAvailable={providers.selected?.value === "openai"}
          settings={settings}
          change={change}
          assistantMemoryCount={assistant?.memory.length}
        >
          <VoiceWakeRows settings={settings} change={change} profile={assistant?.profile} />
        </VoiceConversationStyle>
      ) : null}
      {companion ? (
        <Group title={t("Appearance")}>
          <VoiceVisualStyleRow settings={settings} change={change} />
          <VoiceCallVisualRow settings={settings} change={change} />
        </Group>
      ) : null}
    </div>
  );
}

function VoiceAssistantGroup({
  providers,
  settings,
  change,
  setup,
  companion,
  onComputerUse,
}: {
  onComputerUse: () => void;
  providers: ReturnType<typeof useVoiceProviders>;
  settings: Preferences;
  change: Change;
  setup: VoiceSetup;
  companion: boolean;
}) {
  const { installing } = setup;
  const local = settings.mode === "local";
  const semantic =
    settings.mode === "openai" &&
    settings.manualTurnEnd !== true &&
    settings.experimentalSemanticVad === true;
  const livePreview = useLocalPreviewReady(
    dictationRuntimeSettings(settings),
    settings.enabled && !!providers.selected && !local && !semantic,
  );
  const engine = providers.selected && speakerEngine(settings);
  const elevenLabs = local && settings.natural && settings.engine === "elevenlabs";
  return (
    <Group
      title={t("Assistant")}
      layout="full"
      action={
        companion ? (
          <Button size="sm" variant="secondary" onClick={() => openAssistantRoom("settings")}>
            {t("Assistant settings")}
          </Button>
        ) : undefined
      }
    >
      <Row
        id="voice-companion"
        label={t("Voice assistant")}
        description={t("Talk with your assistant and hear spoken replies.")}
        modified={!installing && settings.enabled !== DEFAULTS.enabled}
        onReset={() => change({ enabled: DEFAULTS.enabled })}
      >
        <Toggle
          label={t("Voice assistant")}
          on={settings.enabled}
          disabled={installing}
          onChange={(enabled) => change({ enabled })}
        />
      </Row>
      {companion ? (
        <Row
          id="voice-mode"
          label={t("Voice provider")}
          // Only a cloud provider changes where audio goes, and the owner must see that.
          description={
            !providers.selected
              ? undefined
              : local
                ? t("Your words appear while you speak, about once a second.")
                : `${t("Voice runs on {p1}. Audio is sent to the provider while voice is on.", {
                    p1: providers.selected.label,
                  })} ${
                    livePreview
                      ? t(
                          "While you speak, this computer shows faded words about once a second. {p1} replaces them after you finish.",
                          { p1: providers.selected.label },
                        )
                      : livePreview === undefined && !semantic
                        ? ""
                        : `${
                            settings.mode === "openai"
                              ? t("Your words usually appear after you finish speaking.")
                              : t("Your words appear once they are final.")
                          } ${t("To see them while you speak, choose Local.")}`
                  }`.trim()
          }
          descriptionVisible={!local}
          disabled={installing}
          modified={!installing && settings.mode !== DEFAULTS.mode}
          onReset={() => change({ mode: DEFAULTS.mode })}
        >
          <Select
            hideLabel
            label={t("Voice provider")}
            {...providers.select}
            onChange={(mode) => change({ mode: mode as VoiceMode })}
          />
        </Row>
      ) : null}
      {companion && local ? (
        <Row
          id="voice-engine"
          label={t("Reply voice")}
          description={
            !settings.natural
              ? t("An installed voice of this computer.")
              : settings.engine === "voxcpm2"
                ? t("High quality sounds richer but needs an NVIDIA GPU.")
                : settings.engine === "elevenlabs"
                  ? t("Natural cloud voice. Only the reply text leaves this computer.")
                  : t("Fast and private: runs on this computer's processor.")
          }
          disabled={installing}
          modified={
            !installing &&
            (settings.natural !== DEFAULTS.natural || settings.engine !== DEFAULTS.engine)
          }
          onReset={() => {
            setup.resetJob();
            change({ natural: DEFAULTS.natural, engine: DEFAULTS.engine });
          }}
        >
          <Select
            hideLabel
            label={t("Reply voice")}
            value={!settings.natural ? "system" : settings.engine}
            options={[
              { value: "supertonic", label: t("Natural (Supertonic)") },
              { value: "voxcpm2", label: t("High quality (VoxCPM2)") },
              { value: "elevenlabs", label: "ElevenLabs" },
              { value: "system", label: t("System voice") },
            ]}
            onChange={(value) => {
              setup.resetJob();
              change(
                value === "system"
                  ? { natural: false }
                  : { natural: true, engine: value as Preferences["engine"] },
              );
            }}
          />
        </Row>
      ) : null}
      {companion && elevenLabs ? (
        <VoiceCloudKey provider="elevenlabs" onSaved={() => setup.check()} />
      ) : null}
      {companion ? (
        <>
          {engine ? (
            <Row
              id="voice-speaker"
              label={t("Speaker")}
              // The speaker is part of the installing configuration, like the rows above.
              disabled={installing}
              modified={!installing && settings.speakers[engine] !== DEFAULTS.speakers[engine]}
              onReset={() =>
                change({
                  speakers: {
                    ...settings.speakers,
                    [engine]: DEFAULTS.speakers[engine],
                  },
                })
              }
            >
              <Select
                hideLabel
                label={t("Speaker")}
                value={settings.speakers[engine]}
                options={speakerOptions(engine)}
                onChange={(value) =>
                  change({ speakers: { ...settings.speakers, [engine]: value } })
                }
              />
            </Row>
          ) : null}
          {elevenLabs ? (
            <Row
              id="voice-elevenlabs-voice"
              label={t("ElevenLabs voice ID")}
              description={t("Optional. Leave empty for a multilingual default voice.")}
              disabled={installing}
            >
              <TextField
                label={t("ElevenLabs voice ID")}
                hideLabel
                value={settings.elevenVoice}
                placeholder="JBFqnCBsd6RMkjVDRZzb"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  const value = event.target.value.trim();
                  if (/^[A-Za-z0-9]{0,64}$/.test(value)) change({ elevenVoice: value });
                }}
              />
            </Row>
          ) : null}
          {local ? (
            <>
              <ProcessingRow setup={setup} value={settings.device} change={change} />
              <VoiceSetupRow setup={setup} settings={settings} change={change} />
            </>
          ) : null}
          <Row
            label={t("Computer use")}
            description={t("Manage desktop access for the assistant and sessions.")}
            descriptionVisible
          >
            <Button
              variant="ghost"
              size="sm"
              endIcon={<ChevronRight className="icon-sm" />}
              onClick={onComputerUse}
            >
              {t("Open settings")}
            </Button>
          </Row>
        </>
      ) : null}
    </Group>
  );
}

/** Where spoken replies play; the companion's speaker button offers the same choice on right-click. */
function AudioOutputSettings() {
  const settings = useVoiceSettings();
  const { devices, unidentified } = useAudioDevices("audiooutput");
  return (
    <Row id="voice-speaker-output" label={t("Audio output")}>
      <Select
        hideLabel
        label={t("Audio output")}
        value={settings.speakerOutputId ?? ""}
        options={audioDeviceChoices("audiooutput", devices, unidentified, settings.speakerOutputId)}
        onChange={(speakerOutputId) => saveVoiceSettingsPatch({ speakerOutputId })}
      />
    </Row>
  );
}
