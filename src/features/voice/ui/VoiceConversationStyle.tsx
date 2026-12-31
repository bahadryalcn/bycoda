import { VoicePreferenceRow as Row } from "./VoicePreferenceRow";
import { useRef, useState, type ReactNode } from "react";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { t, useFormat } from "../../../shared/i18n";
import {
  DEFAULT_VOICE_AUTO_SPEECH,
  isDefaultVoiceAutoSpeech,
  normalizeVoiceAutoSpeech,
  type VoiceUpdateEvent,
} from "../model/voiceReplyPolicy";
import { saveVoiceTurnEndChoice, voiceTurnChoiceFailedText } from "../model/voiceTurnPolicy";
import { Group, Segmented, Select, SettingsFeedback, Toggle } from "../../../shared/ui/settings";
import { VoiceMemoryRow } from "./VoiceCompanionSettings";
import { VOICE_SETTINGS_DEFAULTS, type VoiceSettings as Preferences } from "../model/voiceSettings";

const MANUAL_TURN_END = "manual";
const DEFAULT_TURN_END_SILENCE = 1.2;

/** How a spoken conversation takes turns, what it remembers, and when it sleeps, wakes or calls back. */
export function VoiceConversationStyle({
  settings,
  openAIAvailable = settings.mode === "openai",
  change,
  assistantMemoryCount,
  children,
}: {
  openAIAvailable?: boolean;
  settings: Preferences;
  change: (patch: Partial<Preferences>) => void;
  assistantMemoryCount?: number;
  /** Activation rows (wake and sleep phrases) that close the group. */
  children?: ReactNode;
}) {
  const [turnChoiceError, setTurnChoiceError] = useState(false);
  const { formatNumber } = useFormat();
  const pause = settings.turnEndSilence ?? DEFAULT_TURN_END_SILENCE;
  const manual = settings.manualTurnEnd === true;
  const replyMode = settings.replyMode ?? "auto";
  const autoSpeech = normalizeVoiceAutoSpeech(settings.replyAutoSpeech);
  const autoSpeechOptions: readonly { event: VoiceUpdateEvent; label: string }[] = [
    { event: "started", label: t("Started") },
    { event: "progress", label: t("Progress") },
    { event: "completed", label: t("Completed") },
    { event: "attention", label: t("Needs attention") },
  ];
  const idleChoices = [5, 10, 15, 30, 60];
  const lastIdleMinutes = useRef(VOICE_SETTINGS_DEFAULTS.idleSleepMinutes);
  // One choice covers both ways a turn ends; leaving manual mode goes through the acknowledged opt-in save.
  const chooseTurnEnd = (value: string) => {
    try {
      if (value === MANUAL_TURN_END) {
        if (!manual) saveVoiceTurnEndChoice(true);
      } else {
        if (manual) saveVoiceTurnEndChoice(false);
        change({ turnEndSilence: Number(value) });
      }
      setTurnChoiceError(false);
    } catch {
      setTurnChoiceError(true);
    }
  };
  return (
    <>
      <Group title={t("Conversation")} layout="full">
        <Row
          id="voice-reply-mode"
          label={t("Voice reply")}
          modified={replyMode !== "auto"}
          onReset={() => change({ replyMode: "auto" })}
        >
          <Segmented
            label={t("Voice reply")}
            value={replyMode}
            options={[
              { value: "auto", label: t("Automatic") },
              { value: "silent", label: t("Never") },
              { value: "always", label: t("Always") },
            ]}
            onChange={(value) =>
              change({ replyMode: value === "silent" || value === "always" ? value : "auto" })
            }
          />
        </Row>
        {replyMode === "auto" ? (
          <Row
            id="voice-reply-auto-speech"
            label={t("Spoken notices")}
            description={t("Choose which notices are spoken aloud in Automatic mode.")}
            dependsOn
            density="compact"
            controlWidth="fill"
            modified={!isDefaultVoiceAutoSpeech(autoSpeech)}
            onReset={() => change({ replyAutoSpeech: { ...DEFAULT_VOICE_AUTO_SPEECH } })}
          >
            <FieldGroup legend={t("Spoken notices")} hideLegend layout="row" gap="md">
              {autoSpeechOptions.map((option) => (
                <Checkbox
                  key={option.event}
                  label={option.label}
                  checked={autoSpeech[option.event]}
                  onChange={(event) =>
                    change({
                      replyAutoSpeech: {
                        ...autoSpeech,
                        [option.event]: event.target.checked,
                      },
                    })
                  }
                />
              ))}
            </FieldGroup>
          </Row>
        ) : null}
        {replyMode !== "silent" ? (
          <Row
            id="voice-hold-announcements"
            label={t("Hold background updates")}
            description={t("Only speak work updates and briefings when I ask.")}
            descriptionVisible
            modified={settings.holdAnnouncements === true}
            onReset={() => change({ holdAnnouncements: false })}
          >
            <Toggle
              label={t("Hold background updates")}
              on={settings.holdAnnouncements === true}
              onChange={(holdAnnouncements) => change({ holdAnnouncements })}
            />
          </Row>
        ) : null}
        <Row
          id="voice-turn-silence"
          label={t("Wait before replying")}
          modified={manual || pause !== DEFAULT_TURN_END_SILENCE}
          onReset={() => chooseTurnEnd(String(DEFAULT_TURN_END_SILENCE))}
          description={
            manual
              ? t(
                  "Long pauses keep listening. Choose Finish turn to send your speech. You can switch back to automatic replies here.",
                )
              : undefined
          }
          descriptionVisible={manual}
          feedback={
            turnChoiceError ? (
              <SettingsFeedback state="error">{voiceTurnChoiceFailedText()}</SettingsFeedback>
            ) : undefined
          }
        >
          <Select
            hideLabel
            label={t("Wait before replying")}
            value={manual ? MANUAL_TURN_END : String(pause)}
            options={[
              { value: "1.2", label: t("Natural pause") },
              { value: "2.5", label: t("Longer pause") },
              { value: "4", label: t("Extra time") },
              ...(![1.2, 2.5, 4].includes(pause)
                ? [{ value: String(pause), label: t("{p0} seconds", { p0: formatNumber(pause) }) }]
                : []),
              { value: MANUAL_TURN_END, label: t("I end my turn") },
            ]}
            onChange={chooseTurnEnd}
          />
        </Row>
        <VoiceMemoryRow assistantMemoryCount={assistantMemoryCount} />
        <Row
          id="voice-barge-in"
          label={t("Interrupt replies by speaking")}
          modified={settings.allowBargeIn === false}
          onReset={() => change({ allowBargeIn: true })}
        >
          <Toggle
            label={t("Interrupt replies by speaking")}
            on={settings.allowBargeIn !== false}
            onChange={(allowBargeIn) => change({ allowBargeIn })}
          />
        </Row>
        <Row
          id="voice-remove-fillers"
          label={t("Remove filler words")}
          modified={settings.removeFillers === true}
          onReset={() => change({ removeFillers: false })}
        >
          <Toggle
            label={t("Remove filler words")}
            on={settings.removeFillers === true}
            onChange={(removeFillers) => change({ removeFillers })}
          />
        </Row>
        {openAIAvailable && (
          <Row
            id="voice-semantic-vad"
            label={t("Experimental OpenAI turn detection")}
            modified={settings.experimentalSemanticVad === true}
            onReset={() => change({ experimentalSemanticVad: false })}
            dependsOn={!manual}
            disabledReason={t("Available with automatic turn detection.")}
            description={t(
              "Sends live microphone audio to OpenAI continuously while listening. Automatic mode only. A change during a call reconnects voice. Push to talk is unavailable in this mode.",
            )}
            descriptionVisible
          >
            <Toggle
              label={t("Experimental OpenAI turn detection")}
              on={settings.experimentalSemanticVad === true}
              onChange={(experimentalSemanticVad) => change({ experimentalSemanticVad })}
            />
          </Row>
        )}
      </Group>
      <Group title={t("Voice activation")} layout="full">
        <Row
          id="voice-idle-sleep"
          label={t("Turn voice off when idle")}
          modified={settings.idleSleepMinutes !== VOICE_SETTINGS_DEFAULTS.idleSleepMinutes}
          onReset={() => change({ idleSleepMinutes: VOICE_SETTINGS_DEFAULTS.idleSleepMinutes })}
          description={t(
            "Ends the conversation when idle. If enabled, wake phrase listening continues locally while the computer is unlocked.",
          )}
        >
          {settings.idleSleepMinutes > 0 ? (
            <Select
              hideLabel
              label={t("Idle after")}
              value={String(settings.idleSleepMinutes)}
              options={[...idleChoices, settings.idleSleepMinutes]
                .filter((minutes, index, all) => all.indexOf(minutes) === index)
                .map((minutes) => ({
                  value: String(minutes),
                  label: t("{p0} min", { p0: minutes }),
                }))}
              onChange={(value) => change({ idleSleepMinutes: Number(value) })}
            />
          ) : null}
          <Toggle
            label={t("Turn voice off when idle")}
            on={settings.idleSleepMinutes > 0}
            onChange={(on) => {
              // Turning it on again brings back the time chosen before.
              if (!on) lastIdleMinutes.current = settings.idleSleepMinutes;
              change({ idleSleepMinutes: on ? lastIdleMinutes.current : 0 });
            }}
          />
        </Row>
        <Row
          id="voice-return-call"
          label={t("Greet me when I return")}
          modified={settings.returnCall === true}
          onReset={() => change({ returnCall: false })}
          description={t(
            "When you come back, the assistant speaks first and the microphone opens briefly. If you don't answer, it closes and you are notified.",
          )}
        >
          <Toggle
            label={t("Greet me when I return")}
            on={settings.returnCall === true}
            onChange={(returnCall) => change({ returnCall })}
          />
        </Row>
        {children}
      </Group>
    </>
  );
}
