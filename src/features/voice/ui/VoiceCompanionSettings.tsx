import { VoicePreferenceRow as Row } from "./VoicePreferenceRow";
import { Button } from "../../../shared/ui/Button";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { t } from "../../../shared/i18n";
import { Select, Toggle } from "../../../shared/ui/settings";
import { saveVoicePreference } from "../model/voiceSettingsSave";
import { VoiceVisualizer } from "./VoiceVisualizer";
import { loadVoiceMemory, saveVoiceMemory, useVoiceMemory } from "../model/voiceMemory";
import {
  VOICE_SETTINGS_DEFAULTS,
  type VoiceSettings as Preferences,
  type VoiceCallVisual,
  type VoiceVisual,
} from "../model/voiceSettings";

/** Opens the Assistant Room on its settings or memory tab; the Room owns identity and memory notes. */
export function openAssistantRoom(tab: "settings" | "memory") {
  window.dispatchEvent(new CustomEvent("bycoda:open-assistant", { detail: { tab } }));
}

/** Whether the companion keeps notes between conversations, with a link to manage them. */
export function VoiceMemoryRow({ assistantMemoryCount }: { assistantMemoryCount?: number }) {
  const memory = useVoiceMemory();
  const noteCount = assistantMemoryCount ?? memory.notes.length;
  return (
    <Row id="voice-memory" label={t("Memory")}>
      {/* The note count opens the Room's memory tab; it sits beside the switch so the row stays one line. */}
      <div className="flex items-center gap-3">
        <Button variant="link" size="sm" onClick={() => openAssistantRoom("memory")}>
          {noteCount === 1 ? t("1 note") : t("{p0} notes", { p0: noteCount })}
        </Button>
        <Toggle
          label={t("Memory")}
          on={memory.enabled}
          onChange={(enabled) =>
            saveVoicePreference(
              "voice-memory",
              () => saveVoiceMemory({ ...loadVoiceMemory(), enabled }),
              () => loadVoiceMemory().enabled === enabled,
            )
          }
        />
      </div>
    </Row>
  );
}

/** What the call screen shows, in every size but the pill. */
export function VoiceCallVisualRow({
  settings,
  change,
}: {
  settings: Preferences;
  change: (patch: Partial<Preferences>) => void;
}) {
  return (
    <Row
      id="voice-call-visual"
      label={t("Call screen")}
      description={t("Shown when you expand the call.")}
      descriptionVisible
      modified={settings.callVisual !== undefined && settings.callVisual !== "wave"}
      onReset={() => change({ callVisual: "wave" })}
    >
      <Select
        hideLabel
        label={t("Call screen")}
        value={settings.callVisual ?? "wave"}
        id="voice-call-visual-choice"
        options={[
          { value: "wave", label: t("Wave") },
          { value: "orb", label: t("Orb") },
          { value: "face", label: t("Face") },
          { value: "silhouette", label: t("ASCII silhouette") },
        ]}
        onChange={(value) => change({ callVisual: value as VoiceCallVisual })}
      />
    </Row>
  );
}

/** How the companion looks while it listens and speaks. */
export function VoiceVisualStyleRow({
  settings,
  change,
}: {
  settings: Preferences;
  change: (patch: Partial<Preferences>) => void;
}) {
  return (
    // A deliberate full-width chooser: four previews need more room than the control column.
    <Row
      id="voice-visual-style"
      label={t("Compact indicator")}
      description={t("Shown in the voice pill while listening and speaking.")}
      descriptionVisible
      stacked
      modified={settings.visual !== VOICE_SETTINGS_DEFAULTS.visual}
      onReset={() => change({ visual: VOICE_SETTINGS_DEFAULTS.visual })}
    >
      <SegmentedControl
        label={t("Compact indicator")}
        value={settings.visual}
        optionIdPrefix="voice-visual"
        options={[
          {
            value: "mark",
            label: t("bycoda mark"),
            accessory: <VoiceVisualizer visual="mark" state="listening" small preview />,
          },
          {
            value: "wave",
            label: t("Wave"),
            accessory: <VoiceVisualizer visual="wave" state="listening" small preview />,
          },
          {
            value: "dots",
            label: t("Dots"),
            accessory: <VoiceVisualizer visual="dots" state="listening" small preview />,
          },
          {
            value: "orb",
            label: t("Orb"),
            accessory: <VoiceVisualizer visual="orb" state="listening" small preview />,
          },
        ]}
        onValueChange={(visual) => change({ visual: visual as VoiceVisual })}
      />
    </Row>
  );
}
